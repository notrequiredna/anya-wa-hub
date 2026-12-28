import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { mediafireDl } from "#services/downloader/index.js";
import { downloadVerifiedImage, fetchWattpadStoryPdf } from "#services/search/index.js";
import { waToHtml, b, code, quote, esc, link, textFromQuotedOrArgs } from "#tg/utils.js";

const MAX_BOT_UPLOAD = 50 * 1024 * 1024; // Bot API upload limit

export default [
  cmd(
    {
      name: "mediafire",
      alias: ["mfire", "mfiredl", "mediafiredl"],
      react: "📩",
      category: "downloader",
      platform: "TG",
      exp: 50,
      usage: "url",
      premium: true,
      desc: "Download files from mediafire.com.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        return { executed: false, metadata: await msg.reply("❗ Where's the mediafire file url?") };
      }

      const mfRegex = /https?:\/\/(www\.)?mediafire\.com\/file\/[a-zA-Z0-9_-]+/i;
      if (!mfRegex.test(args[0])) {
        return { executed: false, metadata: await msg.reply("❌ Invalid mediafire url! Please provide a valid file link.") };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await mediafireDl(args[0]);

      if (!res.status) {
        const errorMessage =
          res.message.includes("HTTP Error: 404") || res.message.includes("Could not find")
            ? "❌ No file found or link is dead!"
            : `${Cg.RESPONSE.error}\n\n${String(res.message).replace(/[*_`~]/g, "")}`;
        return { executed: false, metadata: await msg.edit(waToHtml(errorMessage), { message_id: waiting.message_id, parse_mode: "HTML" }) };
      }

      const caption =
        `${b(res.filename)}\n` +
        `<blockquote>📦 ${esc(res.fileType || "FILE")} • ${esc(res.size || "unknown size")}\n${esc(Cg.FOOTER)}</blockquote>`;
      const common = { caption, parse_mode: "HTML" };
      let metadata;

      try {
        // 1) Let Telegram fetch it directly (works up to ~20MB).
        metadata = await msg.reply({ document: res.directLink, ...common });
      } catch {
        try {
          // 2) Download here and upload (up to 50MB).
          const response = await fetch(res.directLink);
          const length = Number(response.headers.get("content-length") || 0);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          if (length > MAX_BOT_UPLOAD) throw new Error("too large");
          const buffer = Buffer.from(await response.arrayBuffer());
          if (buffer.length > MAX_BOT_UPLOAD) throw new Error("too large");
          metadata = await msg.reply({ document: { source: buffer, filename: res.filename }, ...common });
        } catch {
          // 3) Too big for bots – hand over the direct download link.
          metadata = await msg.reply(
            `${caption}\n\n⚠️ This file is larger than Telegram allows bots to send:\n${link("⬇️ Direct Download Link", res.directLink)}`,
            {
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: "📋 Copy Link", copy_text: { text: res.directLink } },
                    { text: "⬇️ Open", url: res.directLink },
                  ],
                ],
              },
            },
          );
        }
      }

      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata, usePremiumCredit: 1 };
    },
  ),

  /* ───────────────────────────── wattpaddl ───────────────────────────── */
  cmd(
    {
      name: "wattpaddl",
      alias: ["wpdl", "wattpadpdf"],
      react: "📖",
      category: "downloader",
      platform: "TG",
      usage: "<wattpad story url | id>",
      exp: 40,
      desc: "Download a Wattpad story as a PDF (if within safe size limits) or return its direct read URL.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const input = textFromQuotedOrArgs(msg, args);
      if (!input) {
        return {
          executed: false,
          metadata: await msg.html(
            `📖 ${b("Provide a Wattpad story URL or ID!")}\n\n${quote(`Example: ${prefix + command} https://www.wattpad.com/story/123456`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await fetchWattpadStoryPdf(input);
      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${res.error || "Could not load Wattpad story."}`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const s = res.story;
      const readMarkup = {
        inline_keyboard: [[{ text: "📖 Read on Wattpad", url: s.url }]],
      };

      if (res.mode === "pdf" && res.pdfBuffer) {
        const caption = [
          `📚 ${b(s.title)}`,
          `• ${b("Author :")} ${esc(s.author)}`,
          `• ${b("Exported :")} ${code(`${res.chaptersIncluded} ch • ${res.pageCount} pages • ${(res.sizeBytes / 1024).toFixed(0)} KB`)}`,
        ].join("\n");
        await msg.delete(waiting).catch(() => {});
        const sent = await msg.reply({
          document: { source: res.pdfBuffer, filename: res.filename },
          caption,
          parse_mode: "HTML",
          reply_markup: readMarkup,
        });
        return { executed: true, metadata: sent };
      }

      const fallbackCaption = [
        `📚 ${b(s.title)}`,
        "",
        `• ${b("Author :")} ${esc(s.author)}`,
        `• ${b("Parts :")} ${code(String(s.numParts))}  •  👁️ ${esc(s.readsFmt)}  •  ⭐ ${esc(s.votesFmt)}`,
        ...(s.description ? ["", quote(s.description)] : []),
        "",
        `ℹ️ ${esc(res.reason || "Read this story directly on Wattpad.")}`,
      ].join("\n");

      const cover = s.cover ? await downloadVerifiedImage(s.cover) : null;
      if (cover?.buffer) {
        await msg.delete(waiting).catch(() => {});
        const sent = await msg.reply({
          photo: { source: cover.buffer, filename: `wattpad.${cover.ext || "jpg"}` },
          caption: fallbackCaption,
          parse_mode: "HTML",
          reply_markup: readMarkup,
        });
        return { executed: true, metadata: sent };
      }

      const edited = await msg
        .edit(fallbackCaption, {
          message_id: waiting.message_id,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: readMarkup,
        })
        .catch(() =>
          msg.reply(fallbackCaption, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_markup: readMarkup,
          }),
        );
      return { executed: true, metadata: edited };
    },
  ),
];
