import { cmd } from "#core/plugins.js";
import { geminiAI } from "#services/ai/index.js";
import { b, i, code, quote, esc, replyLong } from "#tg/utils.js";

export const GEMINI_GUIDE =
  `┌─⌈ <b>MISSING KEY</b> ⌋\n│\n├ <b>An api key is needed</b>\n├ <b>to use gemini AI features.</b>\n└────────────┄┈\n\n` +
  `<blockquote>Follow this link to get the full guide: https://github.com/PikaBotz/AnyaBotV3/wiki/Connecting-Anya-to-the-Gemini-API-(2026-Guide)</blockquote>`;

export default [
  cmd(
    {
      name: "gemini",
      alias: ["ai", "chat"],
      react: "✨",
      category: "ai",
      platform: "TG",
      exp: 10,
      desc: "Use Gemini Flash for lightning-fast day-to-day chats.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0] && !msg.quoted) {
        return { executed: false, metadata: await msg.html(i("❗Enter some texts or quote a media file!")) };
      }

      const prompt = [];
      if (args[0]) prompt.push(args.join(" "));
      else if (msg.quoted?.text) prompt.push(msg.quoted.text);

      const apiKey = (await global.db.get({ category: "APIKEYS", id: "single_instance" })) || {};
      if (!apiKey.gemini) return { executed: false, metadata: await msg.html(GEMINI_GUIDE) };

      const target = msg.quoted?.fileId ? msg.quoted : msg;
      if (target.fileId && /image|video|audio|document|sticker/i.test(target.type)) {
        try {
          if (target.isTgs) throw new Error("Animated (TGS) stickers are not supported.");
          const buffer = await target.download();
          if (buffer) prompt.push(buffer);
        } catch (err) {
          global.logIt.error("Media download failed:", err);
          return { executed: false, metadata: await msg.html(i("⚠️Failed to download the media file.")) };
        }
      }

      if (prompt.length === 1 && Buffer.isBuffer(prompt[0])) prompt.unshift("What is in this media?");

      await msg.telegram.sendChatAction(msg.chat, "typing").catch(() => {});
      const response = await geminiAI(prompt, `tg_${msg.sender}`, apiKey.gemini, {
        model: "gemini-flash-latest",
        isAnya: false,
      });

      if (!response.status) return { executed: false, metadata: await msg.html(code(response.error)) };

      return { executed: true, metadata: await replyLong(msg, `${response.message}\n\n— Gᴇᴍɪɴɪ AI`) };
    },
  ),
];
