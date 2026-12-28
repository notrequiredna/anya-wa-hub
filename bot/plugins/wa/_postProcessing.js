import fs from "node:fs/promises";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import stylish_font from "#core/stylish-fonts.js";
import { WARN } from "#core/warn.js"; 

import { isNSFWCore } from "#services/image-processing/index.js";
import { geminiAI, mistralAI } from "#services/ai/index.js";
import path from "node:path";
import { ASSETS_DIR } from "#core/paths.js";
import { resolveProMode } from "#core/premium.js";

let isNSFWinitiated = false;

export default [

  cmd(
    { on: ["text", "image", "sticker", "video", "audio", "document"] },
    async (AnyaBotV3, msg, { bot, group, botLid }) => {
      if (bot?.worktype === "secbot") return;
      let chatbotType = "text";
      let activeEngine = "gemini"; 

      if (msg.isPrivate) {
        if (!bot.chatbot) return;
        chatbotType = bot.chatbot.type || "text";
        activeEngine = bot.chatbot.engine || "gemini";
      } else if (msg.isGroup) {
        if (!group.chatbot || (!msg.mentions?.includes(botLid) && msg.quoted?.sender !== botLid)) return;
        chatbotType = group.chatbot.type || "text";
        activeEngine = group.chatbot.engine || bot.chatbot?.engine || "gemini"; 

        if (msg.body?.includes("@" + botLid.split("@")[0])) {
          msg.body = msg.body.replace("@" + botLid.split("@")[0], "").trim();
          if (!msg.body) msg.body = "Listen!"; 
        }
      } else return;

      const sendVn = async (text, female) => {
        try {
          const res = await fetch(
            `${Cg.PIKABOTZ_API_URL}/tools/multilingual_tts/get_tts?apikey=${Cg.PIKABOTZ_API_KEY}&language=english&speaker=${female ? "Ana" : "Guy"}&query=${encodeURIComponent(text)}`
          ).then((res) => res.json());

          if (!res.status) return msg.reply(res.message || "TTS failed");
          await msg.reply({
            audio: { url: res.audio.dl_url },
            mimetype: "audio/mp4",
            ptt: true,
          });
        } catch (err) {
          logIt.error("TTS Error:", err);
        }
      };

      const prompt = [];
      if (msg.body) prompt.push(msg.body);

      const targetMsg = msg.quoted ? msg.quoted : msg;
      const mime = targetMsg.mimetype || targetMsg.type || "";
      const isMedia = /image|sticker|video|audio|document/i.test(mime);

      const engineMediaRules = {
        gemini: /image|sticker|video|audio|document/i,
        geminianya: /image|sticker|video|audio|document/i,
        mistral: /image|sticker/i,
        mistralanya: /image|sticker/i
      };

      if (isMedia) {
        const allowedMediaRegex = engineMediaRules[activeEngine];
        
        if (allowedMediaRegex && !allowedMediaRegex.test(mime)) {
          return msg.reply(`⚠️ The ${activeEngine.includes('mistral') ? 'Mistral' : 'Gemini'} AI engine is not configured to support this specific media type.`, { style: "italic" });
        }

        try {
          const buffer = await targetMsg.download();
          if (buffer) prompt.push(buffer);
        } catch (err) {
          logIt.error("Chatbot media download failed:", err);
        }
      }

      if (prompt.length === 1 && Buffer.isBuffer(prompt[0])) {
        prompt.unshift("What is in this media?");
      }

      if (prompt.length === 0) return; 

      let finalResponseText = "";

      switch (activeEngine) {
        case "gemini": {
          const apiKey = await global.db.get({ category: "APIKEYS.WA", id: "single_instance" }) || {};
          if (!apiKey.gemini) return msg.reply("⚠️ Gemini API key is missing. Please avoid sending messages to me.", { style: "italic" });

          const result = await geminiAI(
            prompt,
            msg.senderLidNum,
            apiKey.gemini,
            { model: "gemini-flash-latest", isAnya: false } 
          );

          if (!result.status) return msg.reply(`\`\`\`${result.error}\`\`\`` || Cg.RESPONSE.error);
          finalResponseText = result.message;
          break;
        }

        case "geminianya": {
          const apiKey = await global.db.get({ category: "APIKEYS.WA", id: "single_instance" }) || {};
          if (!apiKey.gemini) return msg.reply("⚠️ Gemini API key is missing. Please avoid sending messages to me.", { style: "italic" });

          const result = await geminiAI(
            prompt,
            msg.senderLidNum,
            apiKey.gemini,
            { model: "gemini-flash-latest", isAnya: true } 
          );

          if (!result.status) return msg.reply(`\`\`\`${result.error}\`\`\`` || Cg.RESPONSE.error);
          finalResponseText = result.message;
          break;
        }

        case "mistral": {
          const result = await mistralAI(
            prompt,
            msg.senderLidNum,
            { model: "pixtral-12b-latest", isAnya: false }
          );

          if (!result.status) return msg.reply(`\`\`\`${result.error}\`\`\`` || Cg.RESPONSE.error);
          finalResponseText = result.message;
          break;
        }

        case "mistralanya": {
          const result = await mistralAI(
            prompt,
            msg.senderLidNum,
            { isAnya: true }
          );

          if (!result.status) return msg.reply(`\`\`\`${result.error}\`\`\`` || Cg.RESPONSE.error);
          finalResponseText = result.message;
          break;
        }

        default: {
          return msg.reply(`⚠️ Unknown chatbot engine configured: ${activeEngine}`, { style: "italic" });
        }
      }

      if (!finalResponseText) return;

      if (chatbotType === "text") {
        msg.reply(finalResponseText);
      } else if (/voice/.test(chatbotType)) {
        await sendVn(finalResponseText, chatbotType === "voicef");
      }
    }
  ),
  
  cmd(
    {
      on: ["image", "video", "sticker"]
    },
    async (AnyaBotV3, msg, options) => {

      if (!msg.isGroup || !options.group.antiNsfw || options.bot?.worktype === "secbot") return;

      if (!resolveProMode(options.bot)) {
        await global.db.delete({
          id: msg.chatNum,
          key: "antiNsfw",
          category: "GROUP.WA",
        });
        msg.reply("‼️Turned *off* ```Anti NSFW``` system because bot no longer has *pro mode* enabled.");
        return;
      }

      if (!options.botAdmin) {
        await global.db.delete({
          id: msg.chatNum,
          key: "antiNsfw",
          category: "GROUP.WA",
        });

        const message = await AnyaBotV3.sendMessage(msg.chat, {
          text: `\`\`\`✅ Auto Turned Off AntiNsfw!\`\`\`\n\n_Because bot is no longer an admin._`,
        });

        const sticker = await fs.readFile(path.join(ASSETS_DIR, "life is not waku waku.webp"));
        await msg.reply({ sticker, quoted: message });
        return;
      }

      try {
        const buffer = await msg.download();
        if (!buffer) return;

        if (!isNSFWinitiated) {
          await isNSFWCore.init(); 
          isNSFWinitiated = true;    
        }

        const isNsfwScanner = new isNSFWCore();
        const response = await isNsfwScanner.process(buffer, msg.mime || undefined, { threshold: 0.5 });

        if (response.isNsfw) {
            if (options.group.antiNsfw === "warn") {
                const warn = await WARN.addWarn({
                    id: msg.senderLidNum,
                    reason: `sent NSFW media to the group.`,
                    by: global.botLid.split("@")[0],
                });

                await msg.delete(msg.key);
                await msg.reply({
                    text: `\`\`\`⌈🍌 NSFW DETECTED ⌋

╭───────────────┄┈
│STATUS : ${warn.isMaxReached ? "KICKED" : "WARNED"}
│NAME : @${msg.senderLidNum}
│WARNS : ${"▰".repeat(warn.current)}${"▱".repeat(warn.remaining)} | ${warn.current}/${warn.max}
╰───────────────┄┈\`\`\`

> _reason : sent nsfw media while antiNsfw was enabled in a group._

> ⚠️ Detection may inaccurate.`,
                    mentions: [msg.sender],
                });

                if (warn.isMaxReached) {
                    await func.delay(2000);
                    await AnyaBotV3.groupParticipantsUpdate(msg.chat, [msg.sender], "remove");
                }

            } else if (options.group.antiNsfw === "kick") {
                await msg.delete(msg.key);
                await msg.reply({
                    text: `\`\`\`⌈🍌 NSFW DETECTED ⌋

✅ KICKED @${msg.senderLidNum}\`\`\`

> ⚠️ Detection may inaccurate.`,
                    mentions: [msg.sender],
                });
                await func.delay(2000);
                await AnyaBotV3.groupParticipantsUpdate(msg.chat, [msg.sender], "remove");

            } else if (options.group.antiNsfw === "delete") {
                await msg.delete(msg.key);
                await msg.reply({
                    text: `\`\`\`⌈🍌 NSFW DETECTED ⌋

Dear @${msg.senderLidNum}, please avoid sending NSFW medias here!\`\`\`

> ⚠️ Detection may inaccurate.`,
                    mentions: [msg.sender],
                });

            } else {
                logIt.warn(`Unknown antiNsfw option : ${options.group.antiNsfw}`);
            }
        }

      } catch (e) {
        logIt.error("Error in Anti-NSFW:", e);
      }
    }
  )
];

