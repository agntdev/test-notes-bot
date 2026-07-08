// Durable domain storage for NoteNotifier.
//
// Uses the toolkit's persistent store (Redis-backed in production via REDIS_URL,
// in-memory in dev/test). All domain data — User records, Entry records, admin
// chat ID — lives here, never in in-memory Maps or module-level variables.
//
// Clock seam: all date/time decisions route through `now()`, which is injectable
// via setClock() for deterministic testing.

import { createRequire } from "node:module";

// ── Clock seam ────────────────────────────────────────────────────────────────

export type Clock = () => Date;

let _clock: Clock = () => new Date();

/** Override the clock for tests (e.g. `setClock(() => new Date("2025-06-01"))`). */
export function setClock(fn: Clock): void {
  _clock = fn;
}

/** Reset to real clock. */
export function resetClock(): void {
  _clock = () => new Date();
}

export function now(): Date {
  return _clock();
}

// ── Data entities ─────────────────────────────────────────────────────────────

export interface UserRecord {
  telegram_id: number;
  display_name: string;
  created_at: string;
}

export interface EntryRecord {
  id: string;
  telegram_id: number;
  text: string;
  timestamp: string;
}

// ── Key prefixes ──────────────────────────────────────────────────────────────

const PREFIX_USER = "note:user:";
const PREFIX_USER_INDEX = "note:user:exists"; // array of telegram_ids
const PREFIX_ENTRY = "note:entry:";
const PREFIX_ENTRIES_INDEX = "note:entries:"; // telegram_id → ordered entry ids
const PREFIX_ADMIN = "note:admin";

function userKey(tid: number): string {
  return PREFIX_USER + tid;
}

function entryKey(tid: number, eid: string): string {
  return PREFIX_ENTRY + tid + ":" + eid;
}

function entriesIndexKey(tid: number): string {
  return PREFIX_ENTRIES_INDEX + tid;
}

// ── KV interface ──────────────────────────────────────────────────────────────

export interface KVStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
}

// ── Store interface (domain operations) ───────────────────────────────────────

export interface Store {
  /** Ensure a User record exists; updates display_name on change. Returns the record. */
  ensureUser(telegram_id: number, display_name: string): Promise<UserRecord>;

  /** Look up a user, or null. */
  getUser(telegram_id: number): Promise<UserRecord | null>;

  /** Create a new entry (auto-purges oldest when >100 per user). Returns the entry. */
  createEntry(telegram_id: number, text: string): Promise<EntryRecord>;

  /** Get the N most recent entries for a user (newest first). */
  getRecentEntries(telegram_id: number, limit: number): Promise<EntryRecord[]>;

  /** Get configured admin chat ID, or null. */
  getAdminChatId(): Promise<number | null>;

  /** Persist admin chat ID. */
  setAdminChatId(chatId: number): Promise<void>;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createStore(kv: KVStore): Store {
  return {
    async ensureUser(telegram_id, display_name) {
      const key = userKey(telegram_id);
      const raw = await kv.get(key);
      if (raw) {
        const existing = JSON.parse(raw) as UserRecord;
        if (existing.display_name !== display_name) {
          const updated: UserRecord = { ...existing, display_name };
          await kv.set(key, JSON.stringify(updated));
          return updated;
        }
        return existing;
      }
      const record: UserRecord = {
        telegram_id,
        display_name,
        created_at: now().toISOString(),
      };
      await kv.set(key, JSON.stringify(record));
      // Add to user index
      const idxRaw = await kv.get(PREFIX_USER_INDEX);
      const idx: number[] = idxRaw ? JSON.parse(idxRaw) : [];
      if (!idx.includes(telegram_id)) {
        idx.push(telegram_id);
        await kv.set(PREFIX_USER_INDEX, JSON.stringify(idx));
      }
      return record;
    },

    async getUser(telegram_id) {
      const raw = await kv.get(userKey(telegram_id));
      return raw ? (JSON.parse(raw) as UserRecord) : null;
    },

    async createEntry(telegram_id, text) {
      const id = String(Date.now()) + String(Math.floor(Math.random() * 1000));
      const entry: EntryRecord = {
        id,
        telegram_id,
        text,
        timestamp: now().toISOString(),
      };
      await kv.set(entryKey(telegram_id, id), JSON.stringify(entry));

      // Update entries index — newest first, cap at 100
      const idxKey = entriesIndexKey(telegram_id);
      const idxRaw = await kv.get(idxKey);
      const idx: string[] = idxRaw ? JSON.parse(idxRaw) : [];
      idx.unshift(id);
      const removed = idx.length > 100 ? idx.splice(100) : [];
      for (const oldId of removed) {
        await kv.del(entryKey(telegram_id, oldId));
      }
      await kv.set(idxKey, JSON.stringify(idx));
      return entry;
    },

    async getRecentEntries(telegram_id, limit) {
      const idxKey = entriesIndexKey(telegram_id);
      const idxRaw = await kv.get(idxKey);
      if (!idxRaw) return [];
      const idx: string[] = JSON.parse(idxRaw).slice(0, limit);
      const entries: EntryRecord[] = [];
      for (const eid of idx) {
        const raw = await kv.get(entryKey(telegram_id, eid));
        if (raw) entries.push(JSON.parse(raw) as EntryRecord);
      }
      return entries;
    },

    async getAdminChatId() {
      // First check env var (owner-configured at deploy time)
      if (process.env.ADMIN_CHAT_ID) {
        const parsed = Number(process.env.ADMIN_CHAT_ID);
        if (!Number.isNaN(parsed)) return parsed;
      }
      // Fall back to persistent store (for runtime configuration)
      const raw = await kv.get(PREFIX_ADMIN);
      return raw ? Number(raw) : null;
    },

    async setAdminChatId(chatId) {
      await kv.set(PREFIX_ADMIN, String(chatId));
    },
  };
}

// ── In-memory KV (dev/test) ──────────────────────────────────────────────────

export class MemoryKV implements KVStore {
  private store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  /** Test-only: clear all data. */
  _reset(): void {
    this.store.clear();
  }
}

// ── Redis-backed KV (production) ──────────────────────────────────────────────

/**
 * Minimal ioredis surface we need. Same shape as the toolkit's RedisLike but
 * used here for domain data (not session state).
 */
export interface RedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export class RedisKV implements KVStore {
  constructor(private client: RedisClient) {}

  async get(key: string): Promise<string | null> {
    const raw = await this.client.get(key);
    return raw ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.client.set(key, value);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }
}

/** Build a Redis client from REDIS_URL (lazy-loads ioredis). */
export function createRedisClient(url: string): RedisClient {
  const require = createRequire(import.meta.url);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ioredis: any = require("ioredis");
  const Redis = ioredis.default ?? ioredis.Redis ?? ioredis;
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false }) as RedisClient;
}

// ── Singleton resolution ──────────────────────────────────────────────────────

let _store: Store | null = null;
let _kv: KVStore | null = null;

/**
 * Resolve the store singleton from environment. Call once at startup.
 * - REDIS_URL set → Redis-backed persistence (production)
 * - else → in-memory (dev/test harness)
 */
export function resolveStore(
  env: { REDIS_URL?: string } = process.env,
): Store {
  if (_store) return _store;
  if (env.REDIS_URL) {
    const client = createRedisClient(env.REDIS_URL);
    _kv = new RedisKV(client);
  } else {
    _kv = new MemoryKV();
  }
  _store = createStore(_kv);
  return _store;
}

/** Exposed for test harness: reset the singleton so next resolveStore() creates fresh. */
export function _resetStore(): void {
  if (_kv instanceof MemoryKV) _kv._reset();
  _store = null;
  _kv = null;
}
