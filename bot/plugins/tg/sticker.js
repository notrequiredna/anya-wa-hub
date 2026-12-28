import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { makeStickerV2 } from "#services/sticker.js";
import { generateATTP } from "#services/canvas/index.js";
import { toTelegramVideoSticker, b, i, code, quote, esc, optionsHelp } from "#tg/utils.js";

const sendWebp = (msg, buffer) => msg.reply({ sticker: buffer, filename: "sticker.webp" });
const sendWebm = (msg, buffer) => msg.reply({ sticker: buffer, filename: "sticker.webm" });

export default [
  cmd(
    {
      name: "sticker",
      alias: ["s", "stick", "webp", "take", "steal"],
      react: "✨",
      category: "sticker",
      platform: "TG",
      exp: 30,
      desc: "Convert images/videos/GIFs into stickers or steal existing ones.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const target = msg.quoted?.fileId ? msg.quoted : msg;

      if (!["image", "video", "sticker"].includes(target.kind)) {
        return {
          executed: false,
          metadata: await msg.html(
            `➤ ${b("Send or tag an image, video, GIF, or sticker to proceed.")}\n\n` +
              optionsHelp([
                ["--crop", "Standard 1:1 square."],
                ["--circle", "Circular cutout."],
                ["--rounded", "Smooth rounded corners."],
                ["--full", "Keep the whole picture. (default)"],
              ]) +
              `\n\n${i("Static images become regular stickers, videos/GIFs become video stickers (max 3s).")}`,
          ),
        };
      }

      // "take"/"steal": a sticker that is already a sticker is simply re-sent.
      if (target.kind === "sticker") {
        return { executed: true, metadata: await msg.reply({ sticker: target.fileId }) };
      }

      if (target.seconds > 9) {
        return {
          executed: false,
          metadata: await msg.html("❌ Video is too long! <b>Max allowed duration is 9 seconds</b> <i>(it will be trimmed to 3s)</i>."),
        };
      }

      const flags = args.join(" ").toLowerCase();
      const resize = flags.includes("--crop") ? "crop"
        : flags.includes("--circle") ? "circle"
        : flags.includes("--rounded") ? "rounded"
        : "full";

      try {
        const media = await target.download();
        if (target.kind === "video") {
          return { executed: true, metadata: await sendWebm(msg, await toTelegramVideoSticker(media)) };
        }
        const webp = await makeStickerV2(media, { pack: Cg.STICKER_PACK_NAME, author: Cg.STICKER_AUTHOR_NAME, resize });
        return { executed: true, metadata: await sendWebp(msg, webp) };
      } catch (error) {
        global.logIt.error("Sticker Command Error:", error);
        return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error + "\n\n" + String(error.message || error).replace(/[*_`~]/g, "")) };
      }
    },
  ),

  cmd(
    {
      name: "attp",
      alias: ["attps"],
      react: "🌈",
      category: "sticker",
      platform: "TG",
      exp: 30,
      desc: "Convert texts into colourfull text stickers.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        return {
          executed: false,
          metadata: await msg.html(
            `➤ ${b("Enter some texts to proceed.")}\n\n` +
              optionsHelp([
                ["--S=100", "Control sticker speed in ms, min is 10, max is 500."],
                ["--F=font1 ... font7", "Choose a font from font1 to font7."],
                ["--FC=COLOR_NAME", "Provide a colour name or hex colour code for the font displayed."],
                ["--bg=COLOR_NAME", "Provide a colour name or hex colour code for the background."],
              ]),
          ),
        };
      }

      const flags = args.join(" ").toLowerCase();
      const speedMatch = flags.match(/--s=(\d+)/);
      const speed = speedMatch ? Math.max(10, Math.min(500, Number(speedMatch[1]))) : 100;
      const font = flags.match(/--f=([^\s]+)/)?.[1] || "font1";
      const fontColor = flags.match(/--fc=([^\s]+)/)?.[1];
      const background = flags.match(/--bg=([^\s]+)/)?.[1] || "transparent";
      const text = args.filter((arg) => !/^--(s|f|fc|bg)(=.*)?$/i.test(arg)).join(" ").trim();

      if (!text) return { executed: false, metadata: await msg.html(code("Enter some texts also!")) };

      try {
        // GIF frames → Telegram video sticker (animated WebP is not accepted by Telegram).
        const { buffer, type } = await generateATTP({ text, speed, background, font, fontColor, output: "gif" });
        if (!buffer) return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error) };

        if (type === "image/png") {
          const webp = await makeStickerV2(buffer, { pack: Cg.STICKER_PACK_NAME, author: Cg.STICKER_AUTHOR_NAME, resize: "full" });
          return { executed: true, metadata: await sendWebp(msg, webp) };
        }
        return { executed: true, metadata: await sendWebm(msg, await toTelegramVideoSticker(buffer)) };
      } catch (error) {
        return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error + "\n\n" + String(error.message || error).replace(/[*_`~]/g, "")) };
      }
    },
  ),

  cmd(
    {
      name: "ttp",
      alias: ["ttps"],
      react: "✨",
      category: "sticker",
      platform: "TG",
      exp: 30,
      desc: "Convert texts into single colour text stickers.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        return {
          executed: false,
          metadata: await msg.html(
            `➤ ${b("Enter some texts to proceed.")}\n\n` +
              optionsHelp([
                ["--F=font1 ... font7", "Choose a font from font1 to font7."],
                ["--FC=COLOR_NAME", "Provide a colour name or hex colour code for the font displayed."],
                ["--bg=COLOR_NAME", "Provide a colour name or hex colour code for the background."],
              ]),
          ),
        };
      }

      const colors = ["red", "blue", "green", "yellow", "orange", "pink", "black", "white", "cyan", "magenta", "lime", "violet", "gold"];
      const flags = args.join(" ").toLowerCase();
      const font = flags.match(/--f=([^\s]+)/)?.[1] || "font1";
      const fontColor = flags.match(/--fc=([^\s]+)/)?.[1] || func.pickRandom(colors);
      const background = flags.match(/--bg=([^\s]+)/)?.[1] || "transparent";
      const text = args.filter((arg) => !/^--(f|fc|bg)(=.*)?$/i.test(arg)).join(" ").trim();

      if (!text) return { executed: false, metadata: await msg.html(code("Enter some texts also!")) };

      try {
        const { buffer, type } = await generateATTP({ text, background, font, fontColor });
        if (!buffer || type !== "image/png") return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error) };

        const webp = await makeStickerV2(buffer, { pack: Cg.STICKER_PACK_NAME, author: Cg.STICKER_AUTHOR_NAME, resize: "full" });
        return { executed: true, metadata: await sendWebp(msg, webp) };
      } catch (error) {
        return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error + "\n\n" + String(error.message || error).replace(/[*_`~]/g, "")) };
      }
    },
  ),
];
