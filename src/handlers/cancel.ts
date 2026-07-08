import { Composer } from "grammy";
import type { Ctx } from "../bot.js";
import { mainMenuKeyboard } from "../toolkit/index.js";

// Global cancel handler — aborts any multi-step flow and returns to main menu.
const composer = new Composer<Ctx>();

composer.command("cancel", async (ctx) => {
  ctx.session.step = "idle";
  await ctx.reply("Cancelled. Tap a button below to get started.", {
    reply_markup: mainMenuKeyboard(),
  });
});

export default composer;