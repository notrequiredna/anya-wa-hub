import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { geminiAI, mistralAI } from "#services/ai/index.js";
import { i, code, waToHtml } from "#tg/utils.js";

const ownerId = () => String(process.env.TELEGRAM_OWNER_ID || "");

export default [
  // Passive chatbot: answers plain (non-command) text in private chats.
  cmd({ on: "text", platform: "TG" }, async (_bot, msg, { bot, isCommand }) => {
    if (!bot?.chatbot || isCommand || bot.worktype === "secbot") return;
    if (!msg.isPrivate || !msg.text || msg.raw?.from?.is_bot) return;
    if (msg.text.startsWith("/")) return;
    const privileged = String(msg.sender) === ownerId() || bot.modlist?.some((m) => String(m.id) === String(msg.sender));
    if (bot.worktype === "private" && !privileged) return;

    const engine = bot.chatbot.engine || "mistralanya";
    const type = bot.chatbot.type || "text";
    const uid = `tg_${msg.sender}`;
    const prompt = msg.text;

    try {
      await msg.telegram.sendChatAction(msg.chat, "typing").catch(() => {});
      let result;
      if (engine === "gemini" || engine === "geminianya") {
        const keys = (await global.db.get({ category: "APIKEYS", id: "single_instance" })) || {};
        if (!keys.gemini) return msg.html(`⚠️ ${i("Gemini API key is missing. Please avoid sending messages to me.")}`);
        result = await geminiAI(prompt, uid, keys.gemini, { model: "gemini-flash-latest", isAnya: engine === "geminianya" });
      } else if (engine === "mistral") {
        result = await mistralAI(prompt, uid, { model: "pixtral-12b-latest", isAnya: false });
      } else {
        result = await mistralAI(prompt, uid, { isAnya: true });
      }
      if (!result?.status) return msg.html(code(result?.error || "Something went wrong."));
      const reply = result.message;
      if (!reply) return;

      if (type !== "text") {
        try {
          await msg.telegram.sendChatAction(msg.chat, "record_voice").catch(() => {});
          const res = await fetch(
            `${Cg.PIKABOTZ_API_URL}/tools/multilingual_tts/get_tts?apikey=${Cg.PIKABOTZ_API_KEY}&language=english&speaker=${type === "voicef" ? "Ana" : "Guy"}&query=${encodeURIComponent(reply)}`,
          ).then((r) => r.json());
          if (res?.status && res.audio?.dl_url) return await msg.reply({ voice: res.audio.dl_url });
        } catch (error) {
          global.logIt?.warn("[TG chatbot] voice reply failed, using text:", error?.message || error);
        }
      }
      return msg.reply(waToHtml(reply).slice(0, 4000), { parse_mode: "HTML" });
    } catch (error) {
      global.logIt?.error("[TG chatbot]", error?.message || error);
    }
  }),
];
