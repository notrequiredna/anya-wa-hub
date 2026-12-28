import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { screenshotIMSG, loliLicense, multiStrokeText } from "#services/canvas/index.js";
import { code, esc, quote, getProfilePhotoUrl, replyImage, displayName } from "#tg/utils.js";
import { ASSETS_DIR } from "#core/paths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Bounded in-memory cache (max 60 entries, 10 min TTL) for free Dark/Light toggle on /imsg
const IMSG_CACHE_MAX = 60;
const IMSG_CACHE_TTL_MS = 10 * 60 * 1000;
const imsgCache = new Map();

function saveImsgState(entry) {
  const now = Date.now();
  for (const [k, v] of imsgCache.entries()) {
    if (now - v.createdAt > IMSG_CACHE_TTL_MS) imsgCache.delete(k);
  }
  if (imsgCache.size >= IMSG_CACHE_MAX) {
    const oldest = imsgCache.keys().next().value;
    if (oldest !== undefined) imsgCache.delete(oldest);
  }
  const token = crypto.randomBytes(4).toString("hex");
  imsgCache.set(token, { ...entry, createdAt: now, busy: false });
  return token;
}

function buildImsgMarkup(token, dark) {
  return {
    inline_keyboard: [
      [
        {
          text: dark ? "☀️ Light Mode" : "🌙 Dark Mode",
          callback_data: `imsg:${token}`,
        },
      ],
    ],
  };
}

export default [
  cmd(
    {
      name: "mstext",
      react: "✏️",
      category: "maker",
      platform: "TG",
      usage: "text",
      exp: 30,
      desc: "Generate multi stoke text effects.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) return { executed: false, metadata: await msg.html(code("Enter some texts!")) };
      const image = await multiStrokeText(args.join(" "), "white", "orange");
      return { executed: true, metadata: await replyImage(msg, image, quote(Cg.FOOTER)) };
    },
  ),

  cmd(
    {
      name: "lolilice",
      react: "✨",
      category: "maker",
      platform: "TG",
      premium: true,
      exp: 30,
      desc: "Generate loli having license card",
    },
    async (_bot, msg, { args, prefix, command, user }) => {
      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const birthday = new Date()
        .toLocaleDateString("en-GB")
        .split("/")
        .map((part, idx) => (idx === 2 ? part.slice(-2) : part))
        .join("/");
      const profilePic = await getProfilePhotoUrl(msg.telegram, msg.sender);
      const loliImagePath = path.resolve(
        ASSETS_DIR,
        "canvas",
        `loli image ${Math.floor(Math.random() * 5) + 1}.jpg`,
      );
      const is3D = args.join(" ").includes("--3d");

      const image = await loliLicense({
        is3D,
        avatar: profilePic,
        name: user.name || msg.pushName || msg.sender,
        sex: func.pickRandom(["weeb", "pedo", "never", "daily", "once"]),
        level: func.pickRandom(["hugs and kisses", "cuddle and kisses", "cuddle and hugs"]),
        limit: "unlimited",
        birthday,
        id: String(msg.sender).slice(0, 6) || "000000",
        loli: loliImagePath,
      });

      const metadata = await replyImage(
        msg,
        image,
        is3D ? quote(Cg.FOOTER) : quote(`Use '${prefix + command} --3d' for 3d frame`),
      );
      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "imsg",
      react: "🗨️",
      category: "maker",
      platform: "TG",
      usage: "image|text",
      premium: true,
      exp: 30,
      desc: "Generate fake Apple iMessage chat screenshot using texts and image",
    },
    async (_bot, msg, { args, prefix, command, user }) => {
      let dark = true;
      let image = null;
      // Default output quality: "1080" | "2k" | "4k"
      let quality = "4k";

      // Extract raw argument text preserving multiline `\n` line breaks
      const rawText = String(msg.text || msg.body || "");
      const cmdPrefixRe = new RegExp(
        `^\\s*${String(prefix || "/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*${String(command || "imsg").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:@[A-Za-z0-9_]+)?(?:\\s+|$)`,
        "i",
      );
      const typedRaw = cmdPrefixRe.test(rawText) ? rawText.replace(cmdPrefixRe, "") : args.join(" ");

      let caption = typedRaw.trim()
        ? typedRaw
        : msg.quoted?.text
          ? String(msg.quoted.text)
          : "";

      if (/(?:^|\s)--light(?=\s|$)/i.test(caption)) {
        dark = false;
        caption = caption.replace(/(?:^|\s)--light(?=\s|$)/gi, " ");
      }
      if (/(?:^|\s)--dark(?=\s|$)/i.test(caption)) {
        dark = true;
        caption = caption.replace(/(?:^|\s)--dark(?=\s|$)/gi, " ");
      }
      const qMatch = caption.match(/(?:^|\s)--(1080p?|2k|4k)(?=\s|$)/i);
      if (qMatch) {
        quality = qMatch[1].toLowerCase().replace(/p$/, "");
        caption = caption.replace(/(?:^|\s)--(1080p?|2k|4k)(?=\s|$)/gi, " ");
      }
      caption = caption.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").trim();

      const target = msg.quoted?.fileId ? msg.quoted : msg;
      const isPlainImage = target.kind === "image";
      if (isPlainImage) {
        image = await target.download();
      } else if (!caption) {
        return { executed: false, metadata: await msg.html(code("Enter some texts or tag an image.")) };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const hr = Math.floor(Math.random() * 12) + 1;
      const mi = String(Math.floor(Math.random() * 60)).padStart(2, "0");

      const quotedFrom = msg.raw?.reply_to_message?.from;
      const targetUserId = quotedFrom?.id ? String(quotedFrom.id) : String(msg.sender);
      const targetName =
        quotedFrom && String(quotedFrom.id) !== String(msg.sender)
          ? displayName(quotedFrom)
          : user.name || msg.pushName || String(msg.sender);
      const profilePic = await getProfilePhotoUrl(msg.telegram, targetUserId);

      const clock = `${hr}:${mi}`;
      const result = await screenshotIMSG({
        clock,
        dark,
        image,
        caption,
        profilePic,
        name: targetName,
        quality,
      });

      const token = saveImsgState({
        ownerId: String(msg.sender),
        clock,
        dark,
        image,
        caption,
        profilePic,
        name: targetName,
        quality,
      });

      const outCaption = quote(Cg.FOOTER);
      const reply_markup = buildImsgMarkup(token, dark);

      const metadata = result.length > 8.5 * 1024 * 1024
        ? await msg.reply({
            document: { source: result, filename: "imsg.png" },
            caption: outCaption,
            parse_mode: "HTML",
            reply_markup,
          })
        : await msg.reply({
            photo: { source: result, filename: "imsg.png" },
            caption: outCaption,
            parse_mode: "HTML",
            reply_markup,
          });

      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("imsg:")) return;

    const token = data.slice(5);
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    const entry = imsgCache.get(token);
    if (!entry || Date.now() - entry.createdAt > IMSG_CACHE_TTL_MS) {
      imsgCache.delete(token);
      return answer("⏳ This preview expired. Run /imsg again.", false);
    }
    if (tapperId !== entry.ownerId) {
      return answer("⛔ Only the person who created this iMessage can switch its theme.", false);
    }
    if (entry.busy) {
      return answer("⏳ Switching theme, please wait...", false);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    entry.busy = true;
    const nextDark = !entry.dark;
    await answer(nextDark ? "🌙 Rendering Dark Mode..." : "☀️ Rendering Light Mode...");

    try {
      const rendered = await screenshotIMSG({
        clock: entry.clock,
        dark: nextDark,
        image: entry.image,
        caption: entry.caption,
        profilePic: entry.profilePic,
        name: entry.name,
        quality: entry.quality,
      });

      entry.dark = nextDark;
      entry.createdAt = Date.now();
      const mediaType = rendered.length > 8.5 * 1024 * 1024 ? "document" : "photo";
      await ctx.telegram.editMessageMedia(
        chatId,
        msgId,
        undefined,
        {
          type: mediaType,
          media: { source: rendered, filename: "imsg.png" },
          caption: quote(Cg.FOOTER),
          parse_mode: "HTML",
        },
        { reply_markup: buildImsgMarkup(token, nextDark) },
      );
    } catch (err) {
      global.logIt?.warn(`imsg theme toggle failed: ${err?.message || err}`, { label: "[TG]" });
    } finally {
      entry.busy = false;
    }
  }),
];
