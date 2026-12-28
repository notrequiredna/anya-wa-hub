import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { performance } from "node:perf_hooks";
import Cg from "../../config.js";
import { cmd, commands } from "#core/plugins.js";
import func from "#core/utilities.js";
import { ROOT } from "#core/paths.js";
import { WARN } from "#core/warn.js";
import { YT_HELPER, ytMaster } from "#services/downloader/index.js";
import {
  downloadYoutubeAudioSmart,
  extractYoutubeId,
  fetchThumbnailBuffer,
  searchYoutubeFast,
} from "#services/downloader/levanter_yt.js";
import { fetchCobaltMedia, upscaleImageBuffer } from "#services/downloader/social.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveTargetJid(msg, args) {
  if (msg.mentions?.length) return msg.mentions[0];
  if (msg.quoted?.sender) return msg.quoted.sender;
  const digits = String(args?.[0] || "").replace(/[^0-9]/g, "");
  if (digits.length >= 6) return `${digits}@s.whatsapp.net`;
  return null;
}

function jidToNum(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}

async function sendSocialDownloaderResult(AnyaBotV3, msg, label, data) {
  if (data.status === "picker" && Array.isArray(data.picker)) {
    if (data.audio) {
      await AnyaBotV3.sendMessage(
        msg.chat,
        { audio: { url: data.audio }, mimetype: "audio/mpeg" },
        { quoted: msg },
      ).catch(() => {});
    }
    for (let i = 0; i < data.picker.length; i++) {
      const item = data.picker[i];
      const cap = `*${label}* (${i + 1}/${data.picker.length})`;
      if (item.type === "video") {
        await AnyaBotV3.sendMessage(msg.chat, { video: { url: item.url }, caption: cap }, { quoted: msg });
      } else {
        await AnyaBotV3.sendMessage(msg.chat, { image: { url: item.url }, caption: cap }, { quoted: msg });
      }
    }
    return true;
  }

  if (data.status === "redirect" || data.status === "tunnel") {
    const mediaUrl = data.url;
    const filename = String(data.filename || "").toLowerCase();
    const isAudio = /\.(mp3|m4a|ogg|wav)$/i.test(filename);
    const isImage = /\.(jpe?g|png|webp)$/i.test(filename);
    if (isAudio) {
      await AnyaBotV3.sendMessage(msg.chat, { audio: { url: mediaUrl }, mimetype: "audio/mpeg" }, { quoted: msg });
    } else if (isImage) {
      await AnyaBotV3.sendMessage(msg.chat, { image: { url: mediaUrl }, caption: `🖼️ *${label}*` }, { quoted: msg });
    } else {
      await AnyaBotV3.sendMessage(msg.chat, { video: { url: mediaUrl }, caption: `📹 *${label}*` }, { quoted: msg });
    }
    return true;
  }

  throw new Error(`Unsupported downloader status: ${data.status}`);
}

export default [
  /* ─────────────────────────── DOWNLOADERS ─────────────────────────── */
  cmd(
    {
      name: "play",
      alias: ["song", "music"],
      react: "🎵",
      category: "downloader",
      exp: 40,
      usage: "<song name or url>",
      desc: "Search YouTube and immediately download & send the song as MP3.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const asDoc = args.some((a) => /^--?doc$/i.test(a));
      const cleanArgs = args.filter((a) => !/^--?doc$/i.test(a));
      const query = cleanArgs.join(" ").trim();
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🎵 Provide a song name or YouTube link!\n> Example: \`${prefix + command} Believer\``),
        };
      }

      const waiting = await msg.reply(`🔍 *Searching:* ${query}...`);
      try {
        const videoIdFromQuery = extractYoutubeId(query);
        let targetUrl = videoIdFromQuery ? `https://www.youtube.com/watch?v=${videoIdFromQuery}` : null;
        let topMeta = null;
        if (!targetUrl) {
          const results = await searchYoutubeFast(query, 3);
          if (!results || results.length === 0) {
            return {
              executed: false,
              metadata: await msg.edit("❌ No matching songs found on YouTube.", { key: waiting?.key }),
            };
          }
          topMeta = results[0];
          targetUrl = `https://www.youtube.com/watch?v=${topMeta.id}`;
        }

        const previewTitle = topMeta?.title || query;
        await msg.edit(`⬇️ *Downloading audio:* ${previewTitle}`, { key: waiting?.key }).catch(() => {});

        const dlData = await downloadYoutubeAudioSmart(targetUrl, {
          ...(topMeta || {}),
          query,
          explicitUrl: Boolean(videoIdFromQuery),
        });
        if (!dlData.success || !dlData.buffer?.length) {
          return {
            executed: false,
            metadata: await msg.edit(`❎ Download failed: ${dlData.error || "Unknown error"}`, { key: waiting?.key }),
          };
        }

        const title = dlData.title || topMeta?.title || query;
        const channel = dlData.channel || topMeta?.channel || Cg.BOT_NAME;
        const duration = dlData.duration || topMeta?.duration || "";
        const thumbBuf = await fetchThumbnailBuffer(dlData.thumbnail || topMeta?.thumbnail);
        const safeFileName = `${title.replace(/[^\w\s-]/g, "").trim().slice(0, 60) || "song"}.mp3`;
        const metaCaption = `🎵 *${title}*\n> ${channel}${duration ? ` • ${duration}` : ""} • ${Cg.BOT_NAME}`;
        if (!asDoc && thumbBuf) {
          await AnyaBotV3.sendMessage(
            msg.chat,
            { image: thumbBuf, caption: metaCaption },
            { quoted: msg },
          ).catch(() => {});
        }

        const payload = asDoc
          ? {
              document: dlData.buffer,
              mimetype: "audio/mpeg",
              fileName: safeFileName,
              caption: metaCaption,
            }
          : {
              audio: dlData.buffer,
              mimetype: "audio/mpeg",
              fileName: safeFileName,
              ptt: false,
            };

        const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted: msg });
        await msg.edit(`✅ *Now Playing:* ${title}`, { key: waiting?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Error: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  cmd(
    {
      name: "fb",
      alias: ["fbdl", "facebook", "fbvid"],
      react: "📘",
      category: "downloader",
      exp: 40,
      usage: "<facebook url>",
      desc: "Download Facebook videos or photos.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const url = args[0] || "";
      if (!/https?:\/\/(www\.|web\.|m\.|fb\.)?facebook\.com|fb\.watch/i.test(url)) {
        return {
          executed: false,
          metadata: await msg.reply(`📘 Provide a valid Facebook URL.\n> Example: \`${prefix + command} https://www.facebook.com/watch?v=...\``),
        };
      }
      const waiting = await msg.reply(Cg.RESPONSE.wait);
      try {
        const data = await fetchCobaltMedia(url, { videoQuality: "max" });
        await sendSocialDownloaderResult(AnyaBotV3, msg, "Facebook Downloader", data);
        await msg.delete(waiting?.key).catch(() => {});
        return { executed: true };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Facebook download failed: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  cmd(
    {
      name: "ig",
      alias: ["igdl", "instagram", "igimg", "igvid"],
      react: "📸",
      category: "downloader",
      exp: 40,
      usage: "<instagram url>",
      desc: "Download Instagram reels, posts, carousels, or stories.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const url = args[0] || "";
      if (!/https?:\/\/(www\.)?instagram\.(com|stories)\//i.test(url)) {
        return {
          executed: false,
          metadata: await msg.reply(`📸 Provide a valid Instagram URL.\n> Example: \`${prefix + command} https://www.instagram.com/reel/...\``),
        };
      }
      const waiting = await msg.reply(Cg.RESPONSE.wait);
      try {
        const data = await fetchCobaltMedia(url);
        await sendSocialDownloaderResult(AnyaBotV3, msg, "Instagram Downloader", data);
        await msg.delete(waiting?.key).catch(() => {});
        return { executed: true };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Instagram download failed: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  cmd(
    {
      name: "tiktok",
      alias: ["tt", "tiktokdl", "ttvid"],
      react: "🎬",
      category: "downloader",
      exp: 40,
      usage: "<tiktok url>",
      desc: "Download TikTok videos, slideshows, and original sound.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const url = args[0] || "";
      if (!/https?:\/\/(www\.|vm\.|vt\.)?tiktok\.com/i.test(url)) {
        return {
          executed: false,
          metadata: await msg.reply(`🎬 Provide a valid TikTok URL.\n> Example: \`${prefix + command} https://www.tiktok.com/@user/video/...\``),
        };
      }
      const waiting = await msg.reply(Cg.RESPONSE.wait);
      try {
        const data = await fetchCobaltMedia(url, { videoQuality: "max", tiktokFullAudio: true });
        await sendSocialDownloaderResult(AnyaBotV3, msg, "TikTok Downloader", data);
        await msg.delete(waiting?.key).catch(() => {});
        return { executed: true };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ TikTok download failed: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  /* ───────────────────────────── TOOLS ───────────────────────────── */
  cmd(
    {
      name: "upscale",
      alias: ["hdr", "remini", "enhance"],
      react: "✨",
      category: "tools",
      exp: 40,
      usage: "<reply to image> [2|4]",
      desc: "AI upscale / enhance an image by 2x or 4x.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const targetMsg = msg.quoted || msg;
      const mime = targetMsg.mimetype || targetMsg.type || "";
      const urlArg = args.find((a) => /^https?:\/\//i.test(a));
      const scale = args.some((a) => /^2x?$/i.test(a)) ? 2 : 4;

      if (!/image|sticker/i.test(mime) && !urlArg) {
        return {
          executed: false,
          metadata: await msg.reply(
            `✨ Reply to an image or provide an image URL.\n> Example: \`${prefix + command} 4\``,
          ),
        };
      }

      const waiting = await msg.reply(`⏳ Upscaling image by *${scale}x*...`);
      try {
        const input = urlArg || (await targetMsg.download());
        const upscaled = await upscaleImageBuffer(input, scale);
        await msg.delete(waiting?.key).catch(() => {});
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { image: upscaled, caption: `✨ *Upscaled ${scale}x*` },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Upscale failed: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  cmd(
    {
      name: "fakepoll",
      alias: ["fpoll", "fakesurvey"],
      react: "📊",
      category: "tools",
      exp: 20,
      usage: "question|opt1:votes|opt2:votes",
      desc: "Generate a custom survey / poll result card with custom vote counts.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const raw = args.join(" ").trim();
      const parts = raw.split("|").map((s) => s.trim()).filter(Boolean);
      if (parts.length < 3) {
        return {
          executed: false,
          metadata: await msg.reply(
            `📊 *Fake Poll Usage:*\n\`${prefix + command} Best OS?|Windows:25|Mac:15|Linux:60\``,
          ),
        };
      }
      const question = parts[0];
      const items = parts.slice(1).map((p) => {
        const [label, v] = p.split(":");
        const votes = v !== undefined && !isNaN(Number(v)) ? Math.max(0, parseInt(v, 10)) : Math.floor(Math.random() * 50) + 1;
        return { label: label.trim(), votes };
      });
      const total = items.reduce((acc, it) => acc + it.votes, 0) || 1;
      const bars = items.map((it) => {
        const pct = Math.round((it.votes / total) * 100);
        const filled = Math.round(pct / 10);
        const bar = "█".repeat(filled) + "░".repeat(10 - filled);
        return `• *${it.label}*\n  ${bar} \`${pct}%\` _(${it.votes} votes)_`;
      });
      return {
        executed: true,
        metadata: await msg.reply(`📊 *SURVEY: ${question}*\n\n${bars.join("\n\n")}\n\n> _Total Votes: ${total}_`),
      };
    },
  ),

  /* ───────────────────────────── ADMIN / GROUP ───────────────────────────── */
  cmd(
    {
      name: "del",
      alias: ["delete", "delmsg"],
      react: "🗑️",
      category: "admin",
      rule: 3,
      desc: "Delete a quoted message in the group.",
    },
    async (AnyaBotV3, msg) => {
      if (!msg.quoted) {
        return { executed: false, metadata: await msg.reply("❗ Reply to the message you want to delete.") };
      }
      await AnyaBotV3.sendMessage(msg.chat, { delete: msg.quoted.key });
      return { executed: true };
    },
  ),

  cmd(
    {
      name: "groupinfo",
      alias: ["infogp", "infogrupo", "gcinfo"],
      react: "ℹ️",
      category: "admin",
      rule: 5,
      desc: "Show full group metadata, admins, and active bot settings.",
    },
    async (AnyaBotV3, msg, { gc_metadata, group }) => {
      const participants = gc_metadata?.participants || [];
      const admins = participants.filter((p) => p.admin);
      const owner =
        gc_metadata.owner ||
        admins.find((p) => p.admin === "superadmin")?.id ||
        `${msg.chat.split("-")[0]}@s.whatsapp.net`;

      const adminLines = admins.map((a, i) => `${i + 1}. @${jidToNum(a.id)}`).join("\n") || "None";
      const text = [
        `┌──「 *GROUP INFO* 」`,
        `▢ *Name:* ${gc_metadata.subject}`,
        `▢ *ID:* \`${gc_metadata.id}\``,
        `▢ *Members:* ${participants.length}`,
        `▢ *Owner:* @${jidToNum(owner)}`,
        ``,
        `▢ *Settings:*`,
        `• Banned: ${group?.banned ? "✅" : "❎"}`,
        `• AntiLink: ${group?.antilink ? "✅" : "❎"}`,
        `• AntiNSFW: ${group?.antiNsfw ? "✅" : "❎"}`,
        `• Chatbot: ${group?.chatbot ? "✅" : "❎"}`,
        `• Welcome: ${group?.welcome ? "✅" : "❎"}`,
        `• Goodbye: ${group?.goodbye ? "✅" : "❎"}`,
        `• AutoApprove: ${group?.autoApproveGcRequest ? "✅" : "❎"}`,
        ``,
        `▢ *Admins (${admins.length}):*`,
        adminLines,
        ``,
        `▢ *Description:*`,
        gc_metadata.desc?.toString() || "_No description_",
      ].join("\n");

      const pp = await AnyaBotV3.profilePictureUrl(msg.chat, "image").catch(() => null);
      const mentions = [...new Set([...admins.map((a) => a.id), owner])];
      const sent = pp
        ? await AnyaBotV3.sendMessage(msg.chat, { image: { url: pp }, caption: text, mentions }, { quoted: msg })
        : await msg.reply(text, { mentions });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "staff",
      alias: ["admins", "listadmin", "adminlist"],
      react: "🕵️",
      category: "admin",
      rule: 5,
      desc: "List all admins of the current group.",
    },
    async (AnyaBotV3, msg, { gc_metadata }) => {
      const admins = (gc_metadata?.participants || []).filter((p) => p.admin);
      const listAdmin = admins.map((v, i) => `${i + 1}. @${jidToNum(v.id)}`).join("\n") || "None";
      const text = `≡ *GROUP ADMINS* _(${gc_metadata.subject})_\n\n┌─⊷ *ADMINS*\n${listAdmin}\n└───────────`;
      const pp = await AnyaBotV3.profilePictureUrl(msg.chat, "image").catch(() => null);
      const mentions = admins.map((v) => v.id);
      const sent = pp
        ? await AnyaBotV3.sendMessage(msg.chat, { image: { url: pp }, caption: text, mentions }, { quoted: msg })
        : await msg.reply(text, { mentions });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "resetlink",
      alias: ["revoke", "revokelink"],
      react: "🔄",
      category: "admin",
      rule: 3,
      desc: "Revoke the current group invite link and generate a new one.",
    },
    async (AnyaBotV3, msg) => {
      const code = await AnyaBotV3.groupRevokeInvite(msg.chat);
      return {
        executed: true,
        metadata: await msg.reply(`✅ *Group invite link reset!*\n\n📌 *New Link:* https://chat.whatsapp.com/${code}`),
      };
    },
  ),

  cmd(
    {
      name: "poll",
      alias: ["polling", "createpoll"],
      react: "🗳️",
      category: "admin",
      rule: 5,
      usage: "question|option1|option2|...",
      desc: "Create a native WhatsApp poll in the group.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const raw = args.join(" ").trim();
      const parts = raw.split("|").map((s) => s.trim()).filter(Boolean);
      if (parts.length < 3) {
        return {
          executed: false,
          metadata: await msg.reply(`🗳️ *Format:* \`${prefix + command} Your question?|Option 1|Option 2\``),
        };
      }
      const [question, ...options] = parts;
      if (options.length > 12) {
        return { executed: false, metadata: await msg.reply("❎ Maximum 12 poll options allowed.") };
      }
      if (new Set(options).size !== options.length) {
        return { executed: false, metadata: await msg.reply("❎ Duplicate poll options are not allowed.") };
      }
      const sent = await AnyaBotV3.sendMessage(msg.chat, {
        poll: {
          name: `*Poll by ${msg.pushName || "User"}:*\n${question}`,
          values: options,
          selectableCount: 1,
        },
      });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "totag",
      react: "📢",
      category: "admin",
      rule: 2,
      desc: "Forward a quoted message silently mentioning every group member.",
    },
    async (AnyaBotV3, msg, { gc_metadata }) => {
      if (!msg.quoted) {
        return { executed: false, metadata: await msg.reply("❗ Reply to a message to broadcast-tag the group.") };
      }
      const users = (gc_metadata?.participants || []).map((u) => u.id);
      const sent = await AnyaBotV3.sendMessage(msg.chat, {
        forward: msg.quoted,
        mentions: users,
      }).catch(async () =>
        msg.reply(msg.quoted.body || msg.quoted.text || "📢", { mentions: users }),
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "warn",
      react: "⚠️",
      category: "admin",
      rule: 3,
      usage: "@user [reason]",
      desc: "Warn a group member (auto-kicks when max warns reached).",
    },
    async (AnyaBotV3, msg, { args, prefix, command, gc_metadata }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) {
        return {
          executed: false,
          metadata: await msg.reply(`⚠️ Mention or reply to a user.\n> Example: \`${prefix + command} @user spamming\``),
        };
      }
      const targetNum = jidToNum(targetJid);
      const reason = args.filter((a) => !a.startsWith("@")).join(" ").trim() || "No reason provided";
      const res = await WARN.addWarn({
        id: targetNum,
        reason,
        by: msg.senderLidNum,
      });

      if (res.warns === 0) {
        await msg.reply(
          `⛔ @${targetNum} reached *${Cg.MAX_WARNS}/${Cg.MAX_WARNS}* warnings and is being removed from *${gc_metadata.subject}*!`,
          { mentions: [targetJid] },
        );
        await sleep(1500);
        await AnyaBotV3.groupParticipantsUpdate(msg.chat, [targetJid], "remove").catch(() => {});
        return { executed: true };
      }

      return {
        executed: true,
        metadata: await msg.reply(
          `⚠️ *USER WARNED*\n\n• *User:* @${targetNum}\n• *Warns:* \`${res.warns}/${Cg.MAX_WARNS}\`\n• *Reason:* ${reason}`,
          { mentions: [targetJid] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "delwarn",
      alias: ["unwarn"],
      react: "♻️",
      category: "admin",
      rule: 3,
      usage: "@user",
      desc: "Remove one warning from a group member.",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) {
        return { executed: false, metadata: await msg.reply("❗ Mention or reply to a user.") };
      }
      const targetNum = jidToNum(targetJid);
      const res = await WARN.delWarn({ id: targetNum });
      return {
        executed: true,
        metadata: await msg.reply(
          `♻️ Updated warnings for @${targetNum}: \`${res.warns ?? 0}/${Cg.MAX_WARNS}\``,
          { mentions: [targetJid] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "warns",
      alias: ["checkwarn", "warnings"],
      react: "📋",
      category: "admin",
      rule: 5,
      usage: "[@user]",
      desc: "Check warnings count for yourself or a mentioned user.",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args) || msg.sender;
      const targetNum = jidToNum(targetJid);
      const userData = await global.db.get({ category: "USER.WA", id: targetNum });
      const count = userData?.warn?.count || 0;
      const history = userData?.warn?.history || [];
      const recent = history
        .slice(-3)
        .map((h, i) => `${i + 1}. ${h.reason || "No reason"}`)
        .join("\n");
      return {
        executed: true,
        metadata: await msg.reply(
          `📋 *WARNINGS CHECK*\n\n• *User:* @${targetNum}\n• *Warns:* \`${count}/${Cg.MAX_WARNS}\`${recent ? `\n\n*Recent:*\n${recent}` : ""}`,
          { mentions: [targetJid] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "banchat",
      alias: ["chatoff", "mutechat"],
      react: "🔇",
      category: "admin",
      rule: 6,
      desc: "Deactivate the bot inside this group chat.",
    },
    async (_AnyaBotV3, msg) => {
      await global.db.create({
        category: "GROUP.WA",
        id: msg.chatNum,
        data: { banned: true },
      });
      return { executed: true, metadata: await msg.reply("✅ Bot deactivated in this group.") };
    },
  ),

  cmd(
    {
      name: "unbanchat",
      alias: ["chaton", "unmutechat"],
      react: "🔊",
      category: "admin",
      rule: 6,
      desc: "Re-activate the bot inside this group chat.",
    },
    async (_AnyaBotV3, msg) => {
      await global.db.create({
        category: "GROUP.WA",
        id: msg.chatNum,
        data: { banned: false },
      });
      return { executed: true, metadata: await msg.reply("✅ Bot reactivated in this group.") };
    },
  ),

  /* ───────────────────────────── OWNER CONTROLS ───────────────────────────── */
  cmd(
    {
      name: "banuser",
      alias: ["ban"],
      react: "🚫",
      category: "owner",
      rule: 1,
      usage: "@user | number",
      desc: "Ban a user from using the bot.",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) return { executed: false, metadata: await msg.reply("❗ Mention, reply, or pass a phone number.") };
      const num = jidToNum(targetJid);
      await global.db.create({ category: "USER.WA", id: num, data: { banned: true } });
      return {
        executed: true,
        metadata: await msg.reply(`🚫 Banned @${num} from using the bot.`, { mentions: [targetJid] }),
      };
    },
  ),

  cmd(
    {
      name: "unbanuser",
      alias: ["unban"],
      react: "✅",
      category: "owner",
      rule: 1,
      usage: "@user | number",
      desc: "Unban a user so they can use the bot again.",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) return { executed: false, metadata: await msg.reply("❗ Mention, reply, or pass a phone number.") };
      const num = jidToNum(targetJid);
      await global.db.create({ category: "USER.WA", id: num, data: { banned: false } });
      return {
        executed: true,
        metadata: await msg.reply(`✅ Unbanned @${num}.`, { mentions: [targetJid] }),
      };
    },
  ),

  cmd(
    {
      name: "resetuser",
      alias: ["deluser"],
      react: "🧹",
      category: "owner",
      rule: 1,
      usage: "@user | number",
      desc: "Reset a user's database record (warns, bans, economy, exp).",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) return { executed: false, metadata: await msg.reply("❗ Mention, reply, or pass a phone number.") };
      const num = jidToNum(targetJid);
      await global.db.delete({ category: "USER.WA", id: num });
      return {
        executed: true,
        metadata: await msg.reply(`🧹 Reset database record for @${num}.`, { mentions: [targetJid] }),
      };
    },
  ),

  cmd(
    {
      name: "blockuser",
      alias: ["block"],
      react: "⛔",
      category: "owner",
      rule: 1,
      usage: "@user | number",
      desc: "Block a user on WhatsApp.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) return { executed: false, metadata: await msg.reply("❗ Mention, reply, or pass a phone number.") };
      await AnyaBotV3.updateBlockStatus(targetJid, "block");
      return {
        executed: true,
        metadata: await msg.reply(`⛔ Blocked @${jidToNum(targetJid)} on WhatsApp.`, { mentions: [targetJid] }),
      };
    },
  ),

  cmd(
    {
      name: "unblockuser",
      alias: ["unblock"],
      react: "🔓",
      category: "owner",
      rule: 1,
      usage: "@user | number",
      desc: "Unblock a user on WhatsApp.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const targetJid = resolveTargetJid(msg, args);
      if (!targetJid) return { executed: false, metadata: await msg.reply("❗ Mention, reply, or pass a phone number.") };
      await AnyaBotV3.updateBlockStatus(targetJid, "unblock");
      return {
        executed: true,
        metadata: await msg.reply(`🔓 Unblocked @${jidToNum(targetJid)} on WhatsApp.`, { mentions: [targetJid] }),
      };
    },
  ),

  cmd(
    {
      name: "blocklist",
      alias: ["listblock", "blocked"],
      react: "📑",
      category: "owner",
      rule: 1,
      desc: "List all numbers blocked on the bot's WhatsApp account.",
    },
    async (AnyaBotV3, msg) => {
      const data = (await AnyaBotV3.fetchBlocklist().catch(() => [])) || [];
      if (!data.length) {
        return { executed: true, metadata: await msg.reply("✅ No blocked numbers.") };
      }
      const rows = data.map((j, i) => `${i + 1}. @${jidToNum(j)}`).join("\n");
      return {
        executed: true,
        metadata: await msg.reply(`*📑 BLOCKED LIST (${data.length})*\n\n${rows}`, { mentions: data }),
      };
    },
  ),

  cmd(
    {
      name: "broadcast",
      alias: ["bc", "tx"],
      react: "📣",
      category: "owner",
      rule: 1,
      usage: "<message>",
      desc: "Broadcast a message to all active chats.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const text = args.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "";
      if (!text) return { executed: false, metadata: await msg.reply("❗ Enter or quote a message to broadcast.") };
      const chats = Object.keys(AnyaBotV3.chats || {}).filter((id) => !id.endsWith("status@broadcast"));
      let sent = 0;
      for (const jid of chats) {
        await sleep(350);
        try {
          await AnyaBotV3.sendMessage(jid, { text: `📣 *BROADCAST*\n\n${text}\n\n> _${Cg.FOOTER}_` });
          sent++;
        } catch {}
      }
      return {
        executed: true,
        metadata: await msg.reply(`✅ Broadcast sent to *${sent}/${chats.length}* chats.`),
      };
    },
  ),

  cmd(
    {
      name: "bcgc",
      alias: ["broadcastgc", "bcgroup"],
      react: "📢",
      category: "owner",
      rule: 1,
      usage: "<message>",
      desc: "Broadcast a message to all joined WhatsApp groups.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const text = args.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "";
      if (!text) return { executed: false, metadata: await msg.reply("❗ Enter or quote a message to broadcast.") };
      const groupsMap = await AnyaBotV3.groupFetchAllParticipating();
      const groupIds = Object.keys(groupsMap || {});
      let sent = 0;
      for (const jid of groupIds) {
        await sleep(450);
        try {
          await AnyaBotV3.sendMessage(jid, { text: `📢 *GROUP BROADCAST*\n\n${text}\n\n> _${Cg.FOOTER}_` });
          sent++;
        } catch {}
      }
      return {
        executed: true,
        metadata: await msg.reply(`✅ Group broadcast sent to *${sent}/${groupIds.length}* groups.`),
      };
    },
  ),

  cmd(
    {
      name: "inspect",
      alias: ["gcinspect", "checklink"],
      react: "🔍",
      category: "owner",
      rule: 1,
      usage: "<group invite url>",
      desc: "Inspect metadata of a WhatsApp group invite link without joining.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const raw = args.join(" ").trim() || msg.quoted?.body || "";
      const code = raw.match(/chat\.whatsapp\.com\/(?:invite\/)?([0-9A-Za-z]{20,24})/i)?.[1];
      if (!code) return { executed: false, metadata: await msg.reply("❗ Provide a valid WhatsApp group invite link.") };
      const info = await AnyaBotV3.groupGetInviteInfo(code);
      const caption = [
        `🔍 *GROUP INVITE INSPECTOR*`,
        ``,
        `• *Name:* ${info.subject || "Unknown"}`,
        `• *ID:* \`${info.id}\``,
        `• *Members:* ${info.size ?? "?"}`,
        `• *Creator:* ${info.owner ? `@${jidToNum(info.owner)}` : "Unknown"}`,
        `• *Created:* ${info.creation ? new Date(info.creation * 1000).toLocaleString() : "Unknown"}`,
        `• *Description:*\n${info.desc || "_None_"}`,
      ].join("\n");
      const pp = await AnyaBotV3.profilePictureUrl(info.id, "image").catch(() => null);
      const mentions = info.owner ? [info.owner] : [];
      const sent = pp
        ? await AnyaBotV3.sendMessage(msg.chat, { image: { url: pp }, caption, mentions }, { quoted: msg })
        : await msg.reply(caption, { mentions });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "join",
      alias: ["joingc", "acceptgc"],
      react: "🚪",
      category: "owner",
      rule: 1,
      usage: "<group invite url>",
      desc: "Join a WhatsApp group using an invite link.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const raw = args.join(" ").trim() || msg.quoted?.body || "";
      const code = raw.match(/chat\.whatsapp\.com\/(?:invite\/)?([0-9A-Za-z]{20,24})/i)?.[1];
      if (!code) return { executed: false, metadata: await msg.reply("❗ Provide a valid WhatsApp group invite link.") };
      const gid = await AnyaBotV3.groupAcceptInvite(code);
      return {
        executed: true,
        metadata: await msg.reply(`✅ Joined group \`${gid}\` successfully!`),
      };
    },
  ),

  cmd(
    {
      name: "setprivacy",
      alias: ["privacy"],
      react: "🔐",
      category: "owner",
      rule: 1,
      usage: "<type> <value>",
      desc: "Update WhatsApp account privacy settings.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const valid = {
        lastseen: ["all", "contacts", "contact_blacklist", "none"],
        online: ["all", "match_last_seen"],
        picture: ["all", "contacts", "contact_blacklist", "none"],
        status: ["all", "contacts", "contact_blacklist", "none"],
        readreceipts: ["all", "none"],
        groupsadd: ["all", "contacts", "contact_blacklist", "none"],
        disappearingmode: ["0", "86400", "604800", "7776000"],
      };
      const type = String(args[0] || "").toLowerCase();
      const val = String(args[1] || "").toLowerCase();
      if (!valid[type] || !valid[type].includes(val)) {
        const help = Object.entries(valid)
          .map(([k, vals]) => `• *${k}:* \`${vals.join(" | ")}\``)
          .join("\n");
        return {
          executed: false,
          metadata: await msg.reply(`🔐 *Usage:* \`${prefix + command} <type> <value>\`\n\n${help}`),
        };
      }
      if (type === "lastseen") await AnyaBotV3.updateLastSeenPrivacy(val);
      else if (type === "online") await AnyaBotV3.updateOnlinePrivacy(val);
      else if (type === "picture") await AnyaBotV3.updateProfilePicturePrivacy(val);
      else if (type === "status") await AnyaBotV3.updateStatusPrivacy(val);
      else if (type === "readreceipts") await AnyaBotV3.updateReadReceiptsPrivacy(val);
      else if (type === "groupsadd") await AnyaBotV3.updateGroupsAddPrivacy(val);
      else if (type === "disappearingmode") await AnyaBotV3.updateDefaultDisappearingMode(Number(val));
      return {
        executed: true,
        metadata: await msg.reply(`✅ Privacy *${type}* updated to \`${val}\`.`),
      };
    },
  ),

  cmd(
    {
      name: "getfile",
      alias: ["readplugin"],
      react: "📄",
      category: "owner",
      rule: 7,
      usage: "<relative path>",
      desc: "Read and send a plugin or workspace file (owner DM only; secrets blocked).",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const rel = args.join(" ").trim();
      if (!rel) return { executed: false, metadata: await msg.reply(`📄 Usage: \`${prefix + command} plugins/wa/ai.js\``) };
      const normalized = rel.replace(/\\/g, "/");
      if (normalized.includes("..") || /(^\.env|\/\.env|data\/session|data\/db)/i.test(normalized)) {
        return { executed: false, metadata: await msg.reply("🚫 Access to sensitive files is blocked.") };
      }
      const target = path.resolve(ROOT, normalized);
      if (!target.startsWith(ROOT) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { executed: false, metadata: await msg.reply(`❌ File not found: \`${normalized}\``) };
      }
      const buf = fs.readFileSync(target);
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        {
          document: buf,
          mimetype: "application/javascript",
          fileName: path.basename(target),
        },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  /* ───────────────────────────── GURU MAIN EXTRAS ───────────────────────────── */
  cmd(
    {
      name: "alivevn",
      alias: ["gurualive"],
      react: "🎧",
      category: "system",
      desc: "GURU-style alive voice note with official card preview.",
    },
    async (AnyaBotV3, msg) => {
      const senderNum = jidToNum(msg.sender);
      const name = msg.pushName || "User";
      const vn = "https://cdn.jsdelivr.net/gh/Guru322/GURU-BOT@main/Assets/mp3/Alive.mp3";
      const quotedContact = {
        key: {
          fromMe: false,
          participant: `${senderNum}@s.whatsapp.net`,
          remoteJid: "16504228206@s.whatsapp.net",
        },
        message: {
          contactMessage: {
            displayName: name,
            vcard: `BEGIN:VCARD\nVERSION:3.0\nN:;${name};;;\nFN:${name}\nitem1.TEL;waid=${senderNum}:${senderNum}\nitem1.X-ABLabel:Mobile\nEND:VCARD`,
          },
        },
      };

      await AnyaBotV3.sendMessage(
        msg.chat,
        {
          image: Cg.ALIVE_BANNER,
          caption: `✅ *${Cg.BOT_NAME} • I AM ALIVE*\n> AScloud Engine • Uptime: ${func.secondsToDHMS(process.uptime())}`,
          mentions: [msg.sender],
        },
        { quoted: quotedContact },
      ).catch(() => {});

      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        {
          audio: { url: vn },
          mimetype: "audio/mpeg",
          ptt: true,
          waveform: [100, 0, 100, 0, 100, 0, 100],
          contextInfo: {
            mentionedJid: [msg.sender],
          },
        },
        { quoted: quotedContact },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "botinfo",
      alias: ["info", "infobot"],
      react: "🤖",
      category: "system",
      desc: "Display GURU-style boxed system, chat, RAM, and Node.js memory report.",
    },
    async (AnyaBotV3, msg) => {
      const t0 = performance.now();
      const allChats = Object.keys(AnyaBotV3.chats || {}).filter((id) => !id.endsWith("status@broadcast"));
      const groupsIn = allChats.filter((id) => id.endsWith("@g.us"));
      const mem = process.memoryUsage();
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedMem = totalMem - freeMem;
      const cpus = os.cpus();
      const fmtMb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;
      const fmtGb = (b) => `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
      const latency = (performance.now() - t0).toFixed(2);

      const uniqueCmds = new Set(
        [...commands.values()].filter((c) => c.name && !c.notCmd && (!c.platform || c.platform === "WA")),
      ).size;

      const text = [
        `╭━━━━━━━━━━━━━━━━━━━━━╮`,
        `┃  ✅ *${Cg.BOT_NAME.toUpperCase()} • OFFICIAL INFO*`,
        `╰━━━━━━━━━━━━━━━━━━━━━╯`,
        ``,
        `╭━━━〔 *CHAT STATISTICS* 〕━━━╮`,
        `┃ ✧ Groups: *${groupsIn.length}*`,
        `┃ ✧ Private Chats: *${Math.max(0, allChats.length - groupsIn.length)}*`,
        `┃ ✧ Total Chats: *${allChats.length}*`,
        `┃ ✧ Commands: *${uniqueCmds}*`,
        `╰━━━━━━━━━━━━━━━━━━━━━╯`,
        ``,
        `╭━━━〔 *SYSTEM SPECS* 〕━━━╮`,
        `┃ ✧ OS: *${os.platform()} ${os.release()} (${os.arch()})*`,
        `┃ ✧ CPU: *${cpus[0]?.model || "Unknown"}* (${cpus.length} cores)`,
        `┃ ✧ Uptime: *${func.secondsToDHMS(process.uptime())}*`,
        `┃ ✧ Latency: *${latency} ms*`,
        `┃ ✧ RAM: *${fmtGb(usedMem)} / ${fmtGb(totalMem)}* _(Free: ${fmtGb(freeMem)})_`,
        `╰━━━━━━━━━━━━━━━━━━━━━╯`,
        ``,
        `╭━━━〔 *NODE.JS MEMORY* 〕━━━╮`,
        `┃ ✧ RSS: *${fmtMb(mem.rss)}*`,
        `┃ ✧ Heap Used: *${fmtMb(mem.heapUsed)} / ${fmtMb(mem.heapTotal)}*`,
        `┃ ✧ External: *${fmtMb(mem.external)}*`,
        `╰━━━━━━━━━━━━━━━━━━━━━╯`,
        ``,
        `> _Owner: ${Cg.OWNER_NAME} • v${Cg.VERSION}_`,
      ].join("\n");

      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        {
          image: Cg.THUMBNAIL,
          caption: text,
        },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "feature",
      alias: ["totalfeature", "features", "cmdcount"],
      react: "🧩",
      category: "system",
      desc: "Show total active commands, categories, and AI models count.",
    },
    async (_AnyaBotV3, msg) => {
      const uniqueCmds = [...new Set(commands.values())].filter(
        (c) => c.name && !c.notCmd && (!c.platform || c.platform === "WA"),
      );
      const byCat = new Map();
      for (const c of uniqueCmds) {
        const cat = String(c.category || "others").toLowerCase();
        byCat.set(cat, (byCat.get(cat) || 0) + 1);
      }
      const breakdown = [...byCat.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `┃ ▸ *${k.toUpperCase()}:* \`${v}\``)
        .join("\n");

      const text = [
        `╭━━━〔 *BOT FEATURES* 〕━━━╮`,
        `┃ ⚡ *Total Commands:* \`${uniqueCmds.length}\``,
        `┃ 📂 *Categories:* \`${byCat.size}\``,
        `┃`,
        breakdown,
        `╰━━━━━━━━━━━━━━━━━━━━╯`,
      ].join("\n");
      return { executed: true, metadata: await msg.reply(text) };
    },
  ),

  cmd(
    {
      name: "repo",
      alias: ["sc", "script"],
      react: "🔒",
      category: "system",
      desc: "Show the ANYEN source code licensing status.",
    },
    async (_AnyaBotV3, msg) => {
      const text = [
        `╭━━━〔 *${Cg.BOT_NAME} • SOURCE INFO* 〕━━━╮`,
        `┃ 🔒 *Status:* Not Open Source`,
        `┃ 🛡️ *License:* Private / Proprietary Build`,
        `┃ ☁️ *Engine:* AScloud Automation Runtime`,
        `┃ 👤 *Owner:* ${Cg.OWNER_NAME}`,
        `╰━━━━━━━━━━━━━━━━━━━━━━━╯`,
      ].join("\n");
      return { executed: true, metadata: await msg.reply(text) };
    },
  ),

  cmd(
    {
      name: "server",
      alias: ["disk", "df"],
      react: "🖥️",
      category: "system",
      desc: "Check host OS, CPU load, memory, and uptime.",
    },
    async (_AnyaBotV3, msg) => {
      const totalGb = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
      const freeGb = (os.freemem() / 1024 / 1024 / 1024).toFixed(2);
      const text = [
        `🖥️ *SERVER STATUS*`,
        ``,
        `• *Host:* ${os.hostname()} (${os.platform()}/${os.arch()})`,
        `• *Node.js:* ${process.version}`,
        `• *CPU:* ${os.cpus()[0]?.model || "CPU"} (${os.cpus().length} threads)`,
        `• *Memory Free:* ${freeGb} GB / ${totalGb} GB`,
        `• *Process Uptime:* ${func.secondsToDHMS(process.uptime())}`,
      ].join("\n");
      return { executed: true, metadata: await msg.reply(text) };
    },
  ),
];
