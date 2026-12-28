import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { PiperTTS, VOICES } from "#services/tts.js";
import { Convert } from "#services/converter.js";
import { GpuEncoder } from "#services/gpu-encoder.js";
import func from "#core/utilities.js";
import { uploadToImgbb } from "#services/uploader/index.js";
import { waToHtml, b, i, code, quote, esc, link, replyImage, convertWithFfmpeg, textFromQuotedOrArgs } from "#tg/utils.js";

const TTS_VOICES = {
  v1: { speed: 1.3, id: VOICES.US_MALE_RYAN },
  v2: { speed: 1.1, id: VOICES.US_FEMALE_LESSAC },
  v3: { speed: 1.2, id: VOICES.US_FEMALE_LJSPEECH },
  v4: { speed: 1.1, id: VOICES.US_MALE_NORMAN },
  v5: { speed: 1.6, id: VOICES.UK_FEMALE_CORI },
  v6: { speed: 1.0, id: VOICES.UK_MALE_ALAN },
  v7: { speed: 1.1, id: VOICES.UK_FEMALE_ALBA },
  v8: { speed: 1.1, id: VOICES.UK_FEMALE_JENNY },
  v9: { speed: 1.0, id: VOICES.UK_MALE_NORTHERN },
  v10: { speed: 1.0, id: VOICES.HI_MALE_PRATHAM },
  v11: { speed: 1.0, id: VOICES.HI_FEMALE_PRIYAMVADA },
  v12: { speed: 1.0, id: VOICES.HI_MALE_ROHAN },
  v13: { speed: 1.0, id: VOICES.AR_MALE_KAREEM },
};

const TTS_GUIDE = (prefix, command) =>
  `${b("‼️ Send/tag some text to proceed.")}\n\n${i(`e.g.: ${prefix + command} --v2 Say hello world!`)}\n\n${b("OPTIONS :")}\n` +
  [
    ["--V1", "engUS • male • ryan (default)"],
    ["--V2", "engUS • female • lessac"],
    ["--V3", "engUS • female • ljspeech"],
    ["--V4", "engUS • male • norman"],
    ["--V5", "engGB • female • cori"],
    ["--V6", "engGB • male • alan"],
    ["--V7", "engGB • female • alba"],
    ["--V8", "engGB • female • jenny"],
    ["--V9", "engGB • male • northern"],
    ["--V10", "hindi • male • pratham"],
    ["--V11", "hindi • female • priyamvada"],
    ["--V12", "hindi • male • rohan"],
    ["--V13", "arabic • male • kareem"],
  ].map(([flag, desc]) => `\n${code(flag)}\n${quote(desc)}`).join("");

/** Turns any Telegram sticker (webp / tgs / webm) into something the shared converter understands. */
async function normalizeSticker(target, buffer) {
  if (target.isTgs) return Convert.convertLottie(buffer, "webp", { fps: 24, quality: 1 });
  return buffer;
}

export default [
  cmd(
    {
      name: "tts",
      alias: ["say", "texttospeech"],
      react: "🗣️",
      category: "convert",
      platform: "TG",
      premium: true,
      pro: true,
      exp: 30,
      desc: "Convert Text To Speech using fine models.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const text = textFromQuotedOrArgs(msg, args);
      if (!text) return { executed: false, metadata: await msg.html(TTS_GUIDE(prefix, command)) };

      const cleanup = text.replace(/--v\d+/gi, "").replace(/[\r\n]+/g, " ").trim();
      if (!cleanup) return { executed: false, metadata: await msg.reply("❗ Text not detected to convert to speech!") };

      const flagMatch = text.match(/--(v\d+)/i) || args.join(" ").match(/--(v\d+)/i);
      const picked = TTS_VOICES[flagMatch ? flagMatch[1].toLowerCase() : "v1"] || TTS_VOICES.v1;

      let status;
      const setStatus = async (value) => {
        try {
          if (!status) status = await msg.reply(value, { parse_mode: "HTML" });
          else await msg.edit(value, { message_id: status.message_id, parse_mode: "HTML" });
        } catch {
          /* status is cosmetic */
        }
      };

      const tts = await PiperTTS.init({
        voice: picked.id,
        onStatus: async ({ status: state, position }) => {
          if (state === "DOWNLOADING") await setStatus("🚀 Downloading Model...");
          if (state === "QUEUED") await setStatus(`<b>⏳ System Busy...</b>\n\n<b>#️⃣ Queue Position:</b> #${position}\n\nPlease wait...`);
          if (state === "INITIATING") await setStatus(`${waToHtml(Cg.RESPONSE.wait)}\n\n${i("Powered by PiperTTS.")}`);
        },
      });

      await msg.telegram.sendChatAction(msg.chat, "record_voice").catch(() => {});
      const audio = await tts.speak(cleanup, { asMp3: true, speed: picked.speed });
      const metadata = await msg.reply({ audio, filename: "anya-tts.mp3", caption: quote("Powered by PiperTTS"), parse_mode: "HTML" });
      if (status) await msg.delete(status).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "toimg",
      alias: ["toimage", "topic", "topicture"],
      react: "🖼️",
      category: "convert",
      platform: "TG",
      exp: 30,
      usage: "sticker",
      desc: "Convert stickers to pictures.",
    },
    async (_bot, msg) => {
      const target = msg.quoted || msg;
      if (target.kind !== "sticker") {
        return { executed: false, metadata: await msg.html(`❗Tag a ${b("Sticker!")}`) };
      }

      const media = await target.download();
      let image;
      if (target.isWebm) {
        image = await convertWithFfmpeg(media, { inExt: "webm", outExt: "png", options: ["-frames:v 1"] });
        return { executed: true, metadata: await replyImage(msg, image, quote(Cg.FOOTER)) };
      }
      const response = await Convert.convertFromSticker({ buffer: await normalizeSticker(target, media), output: "image" });
      return {
        executed: true,
        metadata: await replyImage(msg, response.buffer, `${b("SIZE")} : ${esc(response.formattedSize)}\n\n${quote(Cg.FOOTER)}`),
      };
    },
  ),

  cmd(
    {
      name: "tovid",
      alias: ["tovideo", "tomp4"],
      react: "📸",
      category: "convert",
      platform: "TG",
      exp: 30,
      usage: "sticker",
      desc: "Convert stickers to videos.",
    },
    async (_bot, msg, { args }) => {
      const target = msg.quoted || msg;
      if (target.kind !== "sticker") {
        return {
          executed: false,
          metadata: await msg.html(`❗Tag a ${b("Sticker!")}\n\n${b("Options :")}\n${code("--GIF")}\n${quote("convert stickers to GIFs format.")}`),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const media = await target.download();
      const wantsGif = /gif/i.test(args.join(" "));
      let buffer;
      let formattedSize;
      let duration = 5;

      if (target.isWebm) {
        buffer = await GpuEncoder.runWithCpuFallback(
          (pipeline) => {
            const outOpts = [...pipeline.outputOptions];
            if (pipeline.videoFilter) outOpts.push("-vf", pipeline.videoFilter);
            outOpts.push("-an", "-movflags", "+faststart");
            return convertWithFfmpeg(media, {
              inExt: "webm",
              outExt: "mp4",
              inputOptions: pipeline.inputOptions,
              options: outOpts,
            });
          },
          { format: "h264", quality: "fast", label: "[TG CONVERT]" },
        );
        formattedSize = func.sizeFormatter(buffer.length).human;
        duration = target.seconds || 3;
      } else {
        const response = await Convert.convertFromSticker({ buffer: await normalizeSticker(target, media), output: "video", duration: 5 });
        buffer = response.buffer;
        formattedSize = response.formattedSize;
        duration = response.duration || 5;
      }

      const isTooLong = duration >= 9;
      let caption = `${b("SIZE")} : ${esc(formattedSize)}\n\n`;
      if (wantsGif && isTooLong) caption += `${quote("⚠️ Can't send as GIF format : Duration is too long")}\n`;
      caption += quote(Cg.FOOTER);

      const metadata = wantsGif && !isTooLong
        ? await msg.reply({ animation: buffer, filename: "anya.mp4", caption, parse_mode: "HTML" })
        : await msg.reply({ video: buffer, filename: "anya.mp4", caption, parse_mode: "HTML" });
      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "toaud",
      alias: ["toaudio", "tomp3"],
      react: "🔊",
      category: "convert",
      platform: "TG",
      exp: 30,
      usage: "vn|video",
      desc: "Convert voicenotes/videos to audios.",
    },
    async (_bot, msg) => {
      const target = msg.quoted || msg;
      if (!["audio", "video"].includes(target.kind)) {
        return { executed: false, metadata: await msg.html(`❗Tag a ${b("VoiceNote/Video!")}`) };
      }
      if (/mpeg/.test(target.mime) && !target.isVoice) {
        return { executed: false, metadata: await msg.html(`☑️ ${b("Blind-ass")} tagged message is already an audio.`) };
      }

      const loading = target.seconds > 30 ? await msg.wa(Cg.RESPONSE.wait) : null;
      const buffer = await target.download();
      const response = await Convert.convertToAudio({ buffer });
      const metadata = await msg.reply({ audio: response.buffer, filename: "anya-audio.mp3" });
      if (loading) await msg.delete(loading).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "tourl",
      alias: ["tolink", "tempurl", "templink"],
      react: "🔗",
      category: "convert",
      platform: "TG",
      exp: 50,
      premium: true,
      usage: "image|sticker",
      desc: "Convert images/stickers to temporary urls.",
    },
    async (_bot, msg) => {
      const target = msg.quoted || msg;
      if (!(target.kind === "image" || (target.kind === "sticker" && !target.isTgs))) {
        return { executed: false, metadata: await msg.html(`❗Tag an ${b("Image or Sticker!")}`) };
      }

      const MAX_SIZE = 15 * 1024 * 1024;
      if (target.size >= MAX_SIZE) {
        return { executed: false, metadata: await msg.html(`${waToHtml(Cg.RESPONSE.error)}\n\nMax file size should be under ${b("15MB")}`) };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const buffer = await target.download();
      const response = await uploadToImgbb(buffer, {
        expiration: 7 * 24 * 60 * 60,
        name: func.getRandom(5) + "@tempurl-anya",
      });
      const emoji = Cg.TG_THEME_EMOJI;
      const filename = response.image?.filename || response.thumb?.filename || response.title;
      const text =
        `<code>❖⌈ TEMP URL ⌋❖</code>\n\n` +
        `🔗 ${link(response.url, response.url)}\n\n` +
        `<b>${emoji} Filename :</b> <i>${esc(filename)}</i>\n` +
        `<b>${emoji} Size :</b> <i>${esc(func.sizeFormatter(response.size).human)}</i>\n` +
        `<b>${emoji} Validity :</b> <i>${esc(func.secondsToDHMS(response.expiration))}</i>`;
      const metadata = await msg.edit(text, {
        message_id: waiting.message_id,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📋 Copy URL", copy_text: { text: response.url } },
              { text: "🔗 Open", url: response.url },
            ],
          ],
        },
      });
      return { executed: true, metadata, usePremiumCredit: 1 };
    },
  ),
];
