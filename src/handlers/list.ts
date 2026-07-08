import { Composer } from "grammy";
import type { Ctx } from "../bot.js";
import { registerMainMenuItem, mainMenuKeyboard, inlineButton, inlineKeyboard } from "../toolkit/index.js";
import { resolveStore, type Store } from "../storage.js";

// ── Main menu registration ────────────────────────────────────────────────────
registerMainMenuItem({ label: "📋 My notes", data: "note:list" });

const composer = new Composer<Ctx>();

// ── Helper: get store ─────────────────────────────────────────────────────────

let _storeFn: () => Store = () => resolveStore();

export function _setStoreFn(fn: () => Store): void {
  _storeFn = fn;
}

function getStore(): Store {
  return _storeFn();
}

// ── Note listing ──────────────────────────────────────────────────────────────

/**
 * Display the user's 10 most recent notes with timestamps.
 * Handles the empty state and provides a back-to-menu button.
 */
composer.callbackQuery("note:list", async (ctx) => {
  await ctx.answerCallbackQuery();

  const tid = ctx.from!.id;
  const store = getStore();
  const entries = await store.getRecentEntries(tid, 10);

  if (entries.length === 0) {
    await ctx.editMessageText(
      "You don't have any notes yet — tap 📝 New note to create your first one.",
      { reply_markup: inlineKeyboard([[inlineButton("⬅️ Back to menu", "menu:main")]]) },
    );
    return;
  }

  // Format the list
  const lines = entries.map((e, i) => {
    const dateStr = e.timestamp.slice(0, 10); // "2026-07-08"
    const preview = e.text.length > 80 ? e.text.slice(0, 80) + "…" : e.text;
    // Escape Markdown special characters in user content so it never breaks formatting
    const safe = escapeMarkdown(preview);
    return `*${i + 1}.* ${safe}\n_${dateStr}_`;
  });

  const text = `📋 Your recent notes\n\n${lines.join("\n\n")}`;

  await ctx.editMessageText(text, {
    parse_mode: "Markdown",
    reply_markup: inlineKeyboard([[inlineButton("⬅️ Back to menu", "menu:main")]]),
  });
});

/**
 * Escape text for Markdown so user content doesn't break formatting.
 * Escapes *, _, `, [, ], (, ), #, +, -, ., ! and >.
 */
function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-!.])/g, "\\$1");
}

export default composer;