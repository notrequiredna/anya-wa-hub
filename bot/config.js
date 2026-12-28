import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { ASSETS_DIR } from "#core/paths.js";

const json = JSON.parse(fs.readFileSync("./package.json", "utf8"));

export default {
  BOT_NAME: process.env.BOT_NAME || "🍁 ANYEN 🍁",
  /**
   * Returns the configured footer text, falling back to BOT_NAME when the env var is not set.
   * @returns {string} The footer display text.
   */
  get FOOTER() { return (process.env.FOOTER || "") || this.BOT_NAME; },
  /**
   * Returns the configured bot command prefix character(s).
   * @returns {string} The command prefix string.
   */
  get BOT_PREFIX() { return process.env.BOT_PREFIX || "/"; },
  OWNER_NAME: process.env.OWNER_NAME || "Pika~Kun",
  OWNER_NUMBER: process.env.OWNER_NUMBER || "918811074852",
  /**
   * Returns the sticker pack name, falling back to BOT_NAME when not configured.
   * @returns {string} The sticker pack display name.
   */
  get STICKER_PACK_NAME() { return (process.env.STICKER_PACK_NAME || "🍁 ANYEN 🍁") || this.BOT_NAME; },
  /**
   * Returns the sticker author/publisher name, falling back to OWNER_NAME when not configured.
   * @returns {string} The sticker author display name.
   */
  get STICKER_AUTHOR_NAME() { return (process.env.STICKER_AUTHOR_NAME || "🍁 ANYEN 🍁") || this.OWNER_NAME; },
  COOLDOWN_TIMER: Number(process.env.COOLDOWN_TIMER) || 5,
  WA_THEME_EMOJI: process.env.WA_THEME_EMOJI || "🍁",
  TG_THEME_EMOJI: process.env.TG_THEME_EMOJI || "🗿",
  SESSION_ID: process.env.SESSION_ID || "",
  DATABASE_URL: process.env.DATABASE_URL || "",
  PORT: Number(process.env.PORT) || 8080,
  VERSION: json.version || "3.1.0",
  MAX_WARNS: Number(process.env.MAX_WARNS) || 3,
  PREMIUM_RESET_TIME: Number(process.env.PREMIUM_RESET_TIME) || 12, 
  DEFAULT_PREMIUM_CREDITS: Number(process.env.DEFAULT_PREMIUM_CREDITS) || 10,
  LOGO: fs.readFileSync(path.join(ASSETS_DIR, "LOGO.jpg")),
  THUMBNAIL: fs.readFileSync(path.join(ASSETS_DIR, "THUMBNAIL.jpg")),
  ALIVE_BANNER: fs.existsSync(path.join(ASSETS_DIR, "ALIVE_BANNER.jpg"))
    ? fs.readFileSync(path.join(ASSETS_DIR, "ALIVE_BANNER.jpg"))
    : fs.readFileSync(path.join(ASSETS_DIR, "THUMBNAIL.jpg")),
  PRO_MODE: process.env.PRO_MODE === 'true' || false,
  get BOT_MODE_LABEL() { return this.PRO_MODE ? "(pro⚡)" : "(eco💧)"; },
  PIKABOTZ_API_URL: process.env.PIKABOTZ_API_URL || "https://pikabotzapi.vercel.app",
  PIKABOTZ_API_KEY: process.env.PIKABOTZ_API_KEY || "anya-md",
  OMDB_API_KEY: process.env.OMDB_API_KEY || "d05b607e",
  
  RESPONSE: {
    nsfwDisabled: "😋 Naughty user~! NSFW content is disabled in this group chat!",
    wait: "✨ Ara ara senpai~...\nPlease wait, this might take a moment.",
    success: "Azarath Metrion Zinthos 🪄",
    error: "Oh! An unexpected error occurred!",
    banned: "You're banned from using this bot.",
    gcBanned: "This group is banned from using this bot!",
    bannedCmd_user: "Sorry, this command is banned for you.",
    bannedCmd_group: "Nope! This command is banned in this group chat!",
    bannedPremium_user: "You're banned from using premium commands!",
    blockedCmd: "This command is blocked for all users.",
    isMod: "You're not an owner to use this command!",
    isAdmin: "This command is only for admins!",
    isBotAdmin: "Bot should be an admin to use this command!",
    group: "Group is required to use this command.",
    private: "This command is only usable in private chats!",
    channel: "Not a channel.",
    cmdDisabledSecBot: "This feature is currently unavailable due to SECBOT mode.",
    expired_premium: "No credits! Try again after @resettime",
    required_premium: "❗ Uh... Enable the premium system before using this command!",
    pro_mode_disabled: "⚡ Pro Mode is disabled!\n\nEnable it using @prefixpromode to unlock this command."
  }
};
