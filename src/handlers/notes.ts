import { Composer } from "grammy";
import type { Ctx } from "../bot.js";
import { registerMainMenuItem, mainMenuKeyboard } from "../toolkit/index.js";
import { resolveStore, now, type Store } from "../storage.js";

// ── Main menu registration (runs at module load) ──────────────────────────────
registerMainMenuItem({ label: "📝 New note", data: "note:create" });

const composer = new Composer<Ctx>();

// ── Helper: get store (injectable for testing) ───────────────────────────────

/** Overridable store accessor so tests can inject a clean store per spec. */
let _storeFn: () => Store = () => resolveStore();

export function _setStoreFn(fn: () => Store): void {
  _storeFn = fn;
}

function getStore(): Store {
  return _storeFn();
}

// ── Note creation flow ────────────────────────────────────────────────────────

/**
 * Start the note creation flow. Called from the main menu button "note:create".
 * Sets session step, clears any pending note text, and prompts the user.
 */
composer.callbackQuery("note:create", async (ctx) => {
  await ctx.answerCallbackQuery();
  ctx.session.step = "awaiting_note";
  ctx.session.expiresAt = now().getTime() + 5 * 60 * 1000; // 5 min timeout
  await ctx.editMessageText(
    "✏️ What's your note? Send it as a text message.\n\n" +
    "_(up to 1000 characters, or send /cancel to stop)_",
    { reply_markup: { inline_keyboard: [[{ text: "Cancel", callback_data: "note:cancel" }]] } },
  );
});

/**
 * Cancel the note creation flow from the inline button.
 */
composer.callbackQuery("note:cancel", async (ctx) => {
  await ctx.answerCallbackQuery();
  ctx.session.step = "idle";
  ctx.session.expiresAt = undefined;
  await ctx.editMessageText("Cancelled. Nothing was saved.", {
    reply_markup: mainMenuKeyboard(),
  });
});

/**
 * Handle text input during the await_note step. Captures the note text,
 * validates length, stores it, notifies the admin, and returns to the main menu.
 */
composer.on("message:text", async (ctx, next) => {
  if (ctx.session.step !== "awaiting_note") return next();

  const text = ctx.message.text.trim();
  if (!text) {
    await ctx.reply("Your note was empty — try sending it again with some text.");
    return;
  }

  if (text.length > 1000) {
    await ctx.reply(
      `That note is ${text.length} characters — it can only be up to 1000. Send a shorter version or /cancel to stop.`,
    );
    return;
  }

  // Capture user info
  const from = ctx.from!;
  const tid = from.id;
  const name = from.first_name + (from.last_name ? ` ${from.last_name}` : "");

  // Persist to durable storage
  const store = getStore();
  await store.ensureUser(tid, name);
  const entry = await store.createEntry(tid, text);

  // Reset session
  ctx.session.step = "idle";
  ctx.session.expiresAt = undefined;

  // Send confirmation to user
  await ctx.reply("✅ Note saved!", { reply_markup: mainMenuKeyboard() });

  // Send admin notification (best-effort — tolerate 403 from blocked/non-started)
  await notifyAdmin(ctx, store, name, text);
});

/**
 * Handle non-text input during note creation (photos, stickers, etc.).
 */
composer.on("message", async (ctx, next) => {
  if (ctx.session.step !== "awaiting_note") return next();
  await ctx.reply("Please send your note as a text message. Tap Cancel if you'd rather not.");
});

// ── Admin notification ────────────────────────────────────────────────────────

/**
 * Escape text for Markdown so user content doesn't break formatting.
 */
function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-!.])/g, "\\$1");
}

async function notifyAdmin(ctx: Ctx, store: Store, userDisplayName: string, noteText: string): Promise<void> {
  try {
    const adminChatId = await store.getAdminChatId();
    if (adminChatId === null) return; // admin not configured — skip silently

    const preview = noteText.length > 200 ? noteText.slice(0, 200) + "…" : noteText;
    const message =
      `📝 New note from ${escapeMarkdown(userDisplayName)}\n\n` +
      `> ${escapeMarkdown(preview)}\n\n` +
      `_Received at ${now().toISOString()}_`;

    await ctx.api.sendMessage(adminChatId, message, { parse_mode: "Markdown" });
  } catch (err) {
    // 403 = user hasn't started / has blocked the bot — no action needed
    // Other errors are non-fatal; just log and continue
    console.error("[admin notification failed]", (err as Error)?.message ?? err);
  }
}

export default composer;
