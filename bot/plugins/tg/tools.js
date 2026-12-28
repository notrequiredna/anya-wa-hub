import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { RMBG, compressMedia } from "#services/image-processing/index.js";
import { replyTelegramRembg } from "#services/image-processing/rmbg-core.js";
import { waToHtml, b, i, esc, link, optionsHelp } from "#tg/utils.js";

async function processTelegramRembgWithPhoto(msg, photo) {
  let statusMessage;
  let lastStatusText;
  let statusUpdate = Promise.resolve();

  const updateStatus = (text) => {
    statusUpdate = statusUpdate.then(async () => {
      if (text === lastStatusText) return;
      if (!statusMessage) statusMessage = await msg.reply(text);
      else await msg.edit(text, { message_id: statusMessage.message_id });
      lastStatusText = text;
    });
    return statusUpdate;
  };

  try {
    if (!photo?.file_id) {
      return { executed: false, metadata: await msg.reply("❗ No image was found to remove the background from.") };
    }

    const fileLink = await msg.telegram.getFileLink(photo.file_id);
    const fileUrl = fileLink?.href || (typeof fileLink === "string" ? fileLink : null);
    if (!fileUrl) throw new Error("Telegram did not return a downloadable file URL");

    const response = await fetch(fileUrl);
    if (!response.ok) throw new Error(`Download failed (${response.status})`);

    const buffer = Buffer.from(await response.arrayBuffer());
    const rmbg = await RMBG.init({
      model: "rmbg-1.4",
      onStatus: ({ status, position }) => {
        if (status === "DOWNLOADING") return updateStatus("🚀 Downloading model...");
        if (status === "QUEUED") return updateStatus(`⏳ System busy...\nQueue position: #${position}`);
        if (status === "INITIATING" || status === "PROCESSING") return updateStatus("🖼️ Removing background...");
      },
    });
    const processed = await rmbg.process(buffer);
    await statusUpdate;
    if (statusMessage) {
      await msg.edit(Cg.RESPONSE.success, { message_id: statusMessage.message_id }).catch(() => {});
    }
    const metadata = await replyTelegramRembg(msg, processed, { quoted: msg });
    return { executed: true, metadata };
  } catch (error) {
    await statusUpdate.catch(() => {});
    if (statusMessage) await msg.delete(statusMessage).catch(() => {});
    global.logIt.error("Telegram RMBG failed:", error);
    return {
      executed: false,
      metadata: await msg.reply(`❌ Failed to remove background: ${error?.message || String(error)}`),
    };
  }
}

export default [
  cmd(
    {
      name: "rembg",
      alias: ["rmbg", "removebg", "bgremove", "bgrem"],
      category: "tools",
      platform: "TG",
      react: "🧹",
      usage: "image",
      pro: true,
      premium: true,
      exp: 40,
      desc: "Remove the background from an image.",
    },
    async (_bot, msg) => {
      const raw = msg.raw || {};
      const replyPhoto = raw.reply_to_message?.photo?.[raw.reply_to_message.photo.length - 1];
      const sentPhoto = raw.photo?.[raw.photo.length - 1];
      const targetPhoto = replyPhoto || sentPhoto;

      if (!targetPhoto) {
        return {
          executed: false,
          metadata: await msg.html(`❗ Reply to or send an ${b("image")} with this command to remove its background.`),
        };
      }

      return processTelegramRembgWithPhoto(msg, targetPhoto);
    },
  ),

  cmd(
    {
      name: "compress",
      alias: ["comp", "compressor", "compres", "compresor", "compreser", "compresser"],
      react: "🤏🏻",
      category: "tools",
      platform: "TG",
      premium: true,
      exp: 40,
      usage: "media",
      desc: "Process lossy or small size image and video compression.",
    },
    async (_bot, msg, { args }) => {
      const target = msg.quoted?.fileId ? msg.quoted : msg;
      const supported = ["image", "video", "sticker"].includes(target.kind) && !target.isTgs && !target.isWebm;

      if (!supported) {
        return {
          executed: false,
          metadata: await msg.html(
            `❗Tag a ${b("Sticker/Image/Video!")} to compress!\n\n` +
              optionsHelp([
                ["--q", "Reduce media size while preserving high quality. (default)"],
                ["--s", "Maximize size reduction. (default for videos)"],
              ]) +
              `\n\n${i("ℹ️ Send images/videos as documents for better accuracy and results.")}`,
          ),
        };
      }

      const wantsSize = args.some((arg) => /^-{0,2}s(ize)?$/i.test(arg));
      const wantsQuality = args.some((arg) => /^-{0,2}q(uality)?$/i.test(arg));
      const mode = wantsSize ? "size" : wantsQuality ? "quality" : target.kind === "video" ? "size" : "quality";

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const inputBuf = await target.download();
      const compress = await compressMedia(inputBuf, { mode });

      const lines = [
        `❒ <b>Original Size:</b> <code>${esc(compress.originalSize)}</code>`,
        `❒ <b>New Size:</b> <code>${esc(compress.size)}</code>`,
        `❒ <b>Compressed:</b> <i>${esc(compress.saved)} (${esc(compress.compression)})</i>`,
        `❒ <b>Mode:</b> <i>${esc(compress.mode)}</i>`,
      ];
      if (compress.message) lines.unshift(`⚠️ <i>${esc(compress.message)}</i>`);
      const caption = lines.join("\n");

      let metadata;
      if (target.isDocument || msg.isDocument) {
        metadata = await msg.reply({
          document: { source: compress.buffer, filename: `Anya_comp-${func.getRandom(4)}.${compress.format}` },
          caption,
          parse_mode: "HTML",
        });
      } else if (compress.category === "video") {
        metadata = await msg.reply({ video: compress.buffer, filename: `anya.${compress.format || "mp4"}`, caption, parse_mode: "HTML" });
      } else if (compress.category === "gif") {
        metadata = await msg.reply({ animation: compress.buffer, filename: `anya.${compress.format || "mp4"}`, caption, parse_mode: "HTML" });
      } else if (compress.category === "sticker") {
        metadata = await msg.reply({ sticker: compress.buffer, filename: "sticker.webp" });
        await msg.html(caption, { quoted: metadata });
      } else {
        metadata = await msg.reply({ photo: compress.buffer, caption, parse_mode: "HTML" });
      }

      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "shorturl",
      alias: ["shortu", "urlshort", "ushort", "tinyurl", "tinyu", "urltiny"],
      react: "🤏🏻",
      category: "tools",
      platform: "TG",
      premium: true,
      exp: 40,
      usage: "urls",
      desc: "Shorten or hide original https URLs.",
    },
    async (_bot, msg, { args }) => {
      if (!args.length) {
        return { executed: false, metadata: await msg.html(i("Provide a valid url to proceed.")) };
      }

      const rawUrl = args[0];
      if (!/^https?:\/\//i.test(rawUrl)) {
        return { executed: false, metadata: await msg.html(b("Invalid Url provided!")) };
      }

      const response = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(rawUrl)}`);
      if (!response.ok) return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error) };

      const shortUrl = (await response.text()).trim();
      if (shortUrl.includes("Error") || !shortUrl.startsWith("http")) {
        return { executed: false, metadata: await msg.wa(Cg.RESPONSE.error) };
      }

      return {
        executed: true,
        metadata: await msg.reply(
          `${waToHtml(Cg.RESPONSE.success)}\n\n<b>🔗 Shortened URL :</b> ${link(shortUrl, shortUrl)}`,
          {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_markup: {
              inline_keyboard: [
                [
                  { text: "📋 Copy URL", copy_text: { text: shortUrl } },
                  { text: "🔗 Open", url: shortUrl },
                ],
              ],
            },
          },
        ),
        usePremiumCredit: 1,
      };
    },
  ),
];
