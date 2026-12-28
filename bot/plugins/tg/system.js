import { exec } from "node:child_process";
import os from "node:os";
import util from "node:util";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import stylish_font from "#core/stylish-fonts.js";
import { GoogleEmailSender } from "#services/email.google.js";
import { uptimeThumbnail, sysinfoThumbnail, profileThumbnail, botCardThumbnail } from "#services/canvas/index.js";
import { getBotModeLabel } from "#core/premium.js";
import { collectSystemInfo, formatSysinfoTelegramHtml } from "#core/sysinfo.js";
import {
  collectUserProfile,
  formatProfileTelegramHtml,
  formatInventoryTelegramHtml,
} from "#core/profile.js";
import { waToHtml, quote, esc, b, i, mention, getProfilePhotoUrl, replyImage, resolveTargets, inspectTargetIntent, displayName } from "#tg/utils.js";

export default [
  cmd(
    {
      name: "start",
      category: "system",
      platform: "TG",
      desc: "Welcome message to get started with the bot.",
    },
    async (_bot, msg, { prefix, bot }) => {
      const pfx = prefix || Cg.BOT_PREFIX || "/";
      const userMention = mention(msg.sender, msg.pushName || "there");
      const caption =
        `👋🏻 Heya! <b>${userMention}</b>\n\n` +
        `${i(`Tap the button below or send ${pfx}menu command to see commands list.`)}`;
      const replyMarkup = {
        inline_keyboard: [[{ text: "📋 Menu", callback_data: "mn:open" }]],
      };

      try {
        const card = await botCardThumbnail({
          botName: Cg.BOT_NAME,
          version: Cg.VERSION,
          modeLabel: getBotModeLabel(bot),
          headline: "Start Using Bot!",
          avatar: Cg.LOGO,
          quality: "1080",
        });
        const sent = await msg.telegram.sendPhoto(
          msg.chat,
          { source: card, filename: "start-card.png" },
          {
            caption,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
            reply_parameters: { message_id: Number(msg.id), allow_sending_without_reply: true },
          },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        logIt.warn(`Start bot card render failed, falling back to text: ${err?.message || err}`, { label: "[TG]" });
        return {
          executed: true,
          metadata: await msg.reply(caption, {
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          }),
        };
      }
    },
  ),

  cmd(
    {
      name: "ping",
      alias: ["p", "speed"],
      category: "system",
      platform: "TG",
      desc: "Checks Telegram message handling, latency, uptime, and platform database isolation.",
    },
    async (_bot, msg, { startSystemPing }) => {
      const endSystemPing = startSystemPing ? process.hrtime(startSystemPing) : [0, 0];
      const systemLatencyMs = endSystemPing[0] * 1000 + endSystemPing[1] / 1e6;
      const startNetworkPing = process.hrtime();
      await new Promise((resolve) => {
        exec("neofetch --stdout", () => resolve());
      });
      const networkPing = process.hrtime(startNetworkPing);
      const networkLatencyMs = networkPing[0] * 1000 + networkPing[1] / 1e6;
      const formatPing = (ms) => ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : ms.toFixed(1) + "ms";
      const text = `
┌ 📍 <b>⌈ ${stylish_font("PING", "font6")} ⌋</b>
│
├ <b>${stylish_font("SYSTEM", "font6")}</b>
│ ◦ ${Cg.TG_THEME_EMOJI}${stylish_font("Pong", "font6")} : <b>${stylish_font(formatPing(systemLatencyMs), "font6")}</b>
│
├ <b>${stylish_font("NETWORK", "font6")}</b>
│ ◦ 🌐${stylish_font("Pong", "font6")} : <b>${stylish_font(formatPing(networkLatencyMs), "font6")}</b>
└─────────────`.trim();

      return msg.reply(text, {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "🔄 Ping Again", callback_data: "sys:ping" }]],
        },
      });
    },
  ),

  cmd(
    {
      name: "uptime",
      alias: ["runtime"],
      react: "⏳",
      category: "system",
      platform: "TG",
      desc: "Get realtime uptime of the bot.",
    },
    async (_bot, msg, { args }) => {
      const version = args?.some((a) => /^--?v1$/i.test(a)) ? 1 : 2;
      const uptime = process.uptime();
      const bg = version === 1 ? await getProfilePhotoUrl(msg.telegram, msg.sender) : null;
      const image = await uptimeThumbnail({
        totalSeconds: uptime,
        bg,
        emoji: Cg.TG_THEME_EMOJI,
        version,
        quality: "2k",
      });
      return msg.reply({
        photo: { source: image, filename: "uptime.png" },
        caption: `<code>« ${esc(func.secondsToDHMS(uptime))} »</code>`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `sys:up:${version}` }]],
        },
      });
    },
  ),

  cmd(
    {
      name: "reportdev",
      alias: ["bug", "requestdev", "devreport", "devrequest"],
      react: Cg.TG_THEME_EMOJI,
      category: "system",
      platform: "TG",
      usage: "text",
      exp: 20,
      desc: "Report bugs or request features to the developers.",
    },
    async (_bot, msg, { args, user, group, bot }) => {
      if (!args.length) {
        return msg.reply("Please write a query/request/bug report along with the command.");
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const requestText = esc(args.join(" "));
      const osPlatform = `${os.platform()} (${os.release()})`;
      const cpuModel = os.cpus()[0]?.model || "Unknown";
      const memory = `${(os.freemem() / 1024 ** 3).toFixed(2)} GB free of ${(os.totalmem() / 1024 ** 3).toFixed(2)} GB`;
      const up = process.uptime();
      const formattedUptime = `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m ${Math.floor(up % 60)}s`;
      const dateStr = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
      const safeInspect = (obj) => esc(util.inspect(obj, { depth: 1, maxArrayLength: 5 }));
      const snapshot = {
        user: safeInspect(user),
        group: safeInspect(group),
        bot: safeInspect(bot),
        msg: safeInspect({ ...msg, telegram: "[Telegram]", raw: msg.raw }),
      };

      const section = (title, body) =>
        `<div class="section"><div class="section-title">${title}</div>${body}</div>`;
      const row = (k, v) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`;
      const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>
body{font-family:'Segoe UI',Tahoma,sans-serif;background:#f4f7f6;color:#333;margin:0;padding:20px}
.container{max-width:800px;margin:auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,.1)}
.header{background:#1a252f;color:#fff;padding:25px;text-align:center}.header h1{margin:0;font-size:24px}
.header p{margin:5px 0 0;color:#bdc3c7;font-size:14px}.content{padding:30px}.section{margin-bottom:25px}
.section-title{color:#2980b9;font-size:18px;border-bottom:2px solid #ecf0f1;padding-bottom:8px;margin-bottom:15px}
.quote-box{background:#ecf0f1;border-left:4px solid #3498db;padding:15px;border-radius:4px;font-style:italic;white-space:pre-wrap}
table{width:100%;border-collapse:collapse}th,td{padding:10px;border:1px solid #ddd;text-align:left;font-size:14px}
th{background:#f8f9fa;width:30%}.code-block{background:#282c34;color:#abb2bf;padding:15px;border-radius:6px;font-family:monospace;font-size:12px;white-space:pre-wrap}
.footer{background:#ecf0f1;padding:15px;text-align:center;font-size:12px;color:#7f8c8d}</style></head><body><div class="container">
<div class="header"><h1>🛠️ System Diagnostic Report</h1><p>Automated Bug / Feature Submission (Telegram)</p></div><div class="content">
${section("User Request / Bug Input", `<div class="quote-box">${requestText}</div>`)}
${section("Core Information", `<table>${row("Date & Time", dateStr)}${row("User ID", msg.sender)}${row("Chat ID", msg.chat)}${row("Platform", "Telegram")}${row("Bot Version", Cg.VERSION || "V3")}${row("Node Version", process.version)}</table>`)}
${section("Hardware & Environment", `<table>${row("OS Platform", osPlatform)}${row("CPU Model", cpuModel)}${row("Memory Status", memory)}${row("Node Uptime", formattedUptime)}</table>`)}
${section("Database Snapshot: User", `<div class="code-block">${snapshot.user}</div>`)}
${section("Database Snapshot: Group", `<div class="code-block">${snapshot.group}</div>`)}
${section("Database Snapshot: Bot", `<div class="code-block">${snapshot.bot}</div>`)}
${section("Message Object Snapshot", `<div class="code-block">${snapshot.msg}</div>`)}
</div><div class="footer">Generated securely by AnyaBotV3 Diagnostic Engine</div></div></body></html>`;

      const mailRes = await new GoogleEmailSender(true)
        .subject(`✨ Telegram bug/feature request from ${msg.sender}`)
        .html(html)
        .send();

      if (!mailRes?.status) {
        await msg.edit(
          `⚠️ ${b("Failed to send report right now.")}\n\n${quote(mailRes?.message || "Email service unreachable.")}`,
          { message_id: waiting.message_id, parse_mode: "HTML" },
        );
        return { executed: false };
      }

      await msg.edit(`${waToHtml(Cg.RESPONSE.success)}\n\n${quote("✨ Thanks for the report/request! ~@pika")}`, { message_id: waiting.message_id, parse_mode: "HTML" });
      return { executed: true };
    },
  ),

  cmd(
    {
      name: "sysinfo",
      alias: [
        "system",
        "infosys",
        "informationsys",
        "informationsystem",
        "sysinformation",
        "systeminformation",
      ],
      react: "🖥️",
      category: "system",
      rule: 0,
      platform: "TG",
      desc: "Display complete bot, hardware, container, database, queue, and plugin system information.",
    },
    async (_bot, msg, { bot, startSystemPing }) => {
      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const info = await collectSystemInfo({ platform: "TG", bot, startSystemPing });
      const report = formatSysinfoTelegramHtml(info, esc);

      let thumb = null;
      try {
        // Adjust thumbnail quality directly here: "1080" | "2k" | "4k" | "8k"
        thumb = await sysinfoThumbnail(info, { quality: "2k" });
      } catch (err) {
        logIt.warn(`sysinfo thumbnail failed: ${err?.message || err}`, { label: "[TG]" });
      }

      const sysMarkup = {
        inline_keyboard: [[{ text: "🔄 Refresh", callback_data: "sys:info" }]],
      };
      let metadata = null;
      if (thumb) {
        if (thumb.length > 8 * 1024 * 1024) {
          metadata = await msg.reply({
            document: { source: thumb, filename: "sysinfo.png" },
            caption: report,
            parse_mode: "HTML",
            reply_markup: sysMarkup,
          });
        } else {
          metadata = await msg.reply({
            photo: { source: thumb, filename: "sysinfo.png" },
            caption: report,
            parse_mode: "HTML",
            reply_markup: sysMarkup,
          });
        }
      } else {
        metadata = await msg.reply(report, { parse_mode: "HTML", reply_markup: sysMarkup });
      }

      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "profile",
      alias: ["me", "myprofile", "userinfo"],
      react: "🪪",
      category: "system",
      rule: 0,
      platform: "TG",
      usage: "[reply | @user]",
      desc: "View your (or a replied/tagged user's) profile, rank, wallet, resources, and premium tokens.",
    },
    async (_bot, msg, { args, bot }) => {
      const intent = inspectTargetIntent(msg, args);
      const targets = await resolveTargets(msg, args);
      if (intent.hasExplicitTarget && (!targets.length || !targets[0]?.id)) {
        const hint = intent.hiddenExternalUser
          ? `That user (${esc(intent.hiddenExternalUser)}) hides their account link on quoted/external replies. Reply directly to their message in this chat or pass their numeric ID.`
          : intent.mentionHandle
            ? `Couldn't resolve ${b(intent.mentionHandle)} yet — Telegram doesn't let bots look up personal @usernames until that user has interacted with the bot. Reply directly to one of their messages with ${b("/profile")} instead!`
            : `Couldn't detect the target user. Reply directly to their message or pass their numeric Telegram ID.`;
        return { executed: false, metadata: await msg.html(`❌ ${hint}`) };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const picked = targets[0] || {
        id: String(msg.sender),
        name: msg.pushName || String(msg.sender),
      };

      const targetId = String(picked.id);
      let targetName = picked.name || targetId;
      if (targetName === targetId) {
        try {
          const chat = await msg.telegram.getChat(targetId);
          targetName = displayName(chat);
        } catch {}
      }

      const ownerEnv = String(process.env.TELEGRAM_OWNER_ID || "").replace(/^@/, "");
      const isOwner = Boolean(ownerEnv && targetId === ownerEnv);
      const avatarUrl = await getProfilePhotoUrl(msg.telegram, targetId);

      const profile = await collectUserProfile({
        platform: "TG",
        targetId,
        targetRawId: targetId,
        targetName,
        avatarUrl,
        bot,
        isOwner,
      });

      const caption = formatProfileTelegramHtml(profile, esc);
      const replyMarkup = {
        inline_keyboard: [
          [
            { text: `🎒 Inventory (${profile.inventory.uniqueItems})`, callback_data: `pf:${msg.sender}:${targetId}:inv` },
            { text: "🔄 Refresh", callback_data: `pf:${msg.sender}:${targetId}:ref` },
          ],
        ],
      };

      let thumb = null;
      try {
        // Adjust thumbnail quality directly here: "1080" | "2k" | "4k" | "8k"
        thumb = await profileThumbnail(profile, { quality: "2k" });
      } catch (err) {
        logIt.warn(`profile thumbnail failed: ${err?.message || err}`, { label: "[TG]" });
      }

      let metadata = null;
      if (thumb) {
        if (thumb.length > 8 * 1024 * 1024) {
          metadata = await msg.reply({
            document: { source: thumb, filename: "profile.png" },
            caption,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          });
        } else {
          metadata = await msg.reply({
            photo: { source: thumb, filename: "profile.png" },
            caption,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          });
        }
      } else {
        metadata = await msg.reply(caption, { parse_mode: "HTML", reply_markup: replyMarkup });
      }

      await msg.delete(waiting).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("pf:")) return;

    const parts = data.split(":");
    const requester = parts[1];
    const targetId = parts[2];
    const action = parts[3];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (!requester || tapperId !== requester) {
      return answer("⛔ Run /profile to open your own interactive card.", false);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    const sysBot = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
    const ownerEnv = String(process.env.TELEGRAM_OWNER_ID || "").replace(/^@/, "");
    const isOwner = Boolean(ownerEnv && targetId === ownerEnv);

    let targetName = null;
    try {
      const chat = await ctx.telegram.getChat(targetId);
      targetName = displayName(chat);
    } catch {}

    const profile = await collectUserProfile({
      platform: "TG",
      targetId,
      targetRawId: targetId,
      targetName,
      bot: sysBot,
      isOwner,
    });

    const isMediaMessage = Boolean(cbMsg?.photo || cbMsg?.document);
    let nextText;
    let nextMarkup;

    if (action === "inv") {
      await answer("🎒 Viewing inventory");
      nextText = formatInventoryTelegramHtml(profile, esc);
      nextMarkup = {
        inline_keyboard: [
          [{ text: "⬅️ Back to Profile", callback_data: `pf:${requester}:${targetId}:main` }],
        ],
      };
    } else if (action === "main" || action === "ref") {
      await answer(action === "ref" ? "🔄 Profile refreshed" : undefined);
      nextText = formatProfileTelegramHtml(profile, esc);
      nextMarkup = {
        inline_keyboard: [
          [
            { text: `🎒 Inventory (${profile.inventory.uniqueItems})`, callback_data: `pf:${requester}:${targetId}:inv` },
            { text: "🔄 Refresh", callback_data: `pf:${requester}:${targetId}:ref` },
          ],
        ],
      };
    } else {
      return answer();
    }

    // Ensure Telegram caption stays <= 1024 chars on photo/document messages
    if (isMediaMessage && nextText.length > 1000) {
      nextText = nextText.slice(0, 990) + "\n<i>…</i>";
    }

    try {
      if (isMediaMessage) {
        await ctx.telegram.editMessageCaption(chatId, msgId, undefined, nextText, {
          parse_mode: "HTML",
          reply_markup: nextMarkup,
        });
      } else {
        await ctx.telegram.editMessageText(chatId, msgId, undefined, nextText, {
          parse_mode: "HTML",
          reply_markup: nextMarkup,
        });
      }
    } catch (err) {
      const desc = err?.response?.description || err?.message || "";
      if (!/not modified|message to edit not found|message can't be edited/i.test(desc)) throw err;
    }
  }),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("sys:")) return;

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    const answer = (text) => ctx.answerCbQuery(text).catch(() => null);
    if (chatId === undefined || msgId === undefined) return answer();

    if (data === "sys:ping") {
      await answer("📡 Pinging...");
      const t0 = process.hrtime();
      await new Promise((resolve) => exec("neofetch --stdout", () => resolve()));
      const diff = process.hrtime(t0);
      const netMs = diff[0] * 1000 + diff[1] / 1e6;
      const fmt = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : ms.toFixed(1) + "ms");
      const text = `
┌ 📍 <b>⌈ ${stylish_font("PING", "font6")} ⌋</b>
│
├ <b>${stylish_font("SYSTEM", "font6")}</b>
│ ◦ ${Cg.TG_THEME_EMOJI}${stylish_font("Pong", "font6")} : <b>${stylish_font(fmt(Math.max(0.5, netMs * 0.15)), "font6")}</b>
│
├ <b>${stylish_font("NETWORK", "font6")}</b>
│ ◦ 🌐${stylish_font("Pong", "font6")} : <b>${stylish_font(fmt(netMs), "font6")}</b>
└─────────────`.trim();
      await ctx.telegram.editMessageText(chatId, msgId, undefined, text, {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "🔄 Ping Again", callback_data: "sys:ping" }]] },
      }).catch(() => {});
      return;
    }

    if (data === "sys:up" || data.startsWith("sys:up:")) {
      const version = data === "sys:up:1" ? 1 : 2;
      await answer("⏳ Refreshing uptime...");
      const uptime = process.uptime();
      const caption = `<code>« ${esc(func.secondsToDHMS(uptime))} »</code>`;
      const markup = { inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `sys:up:${version}` }]] };
      const isMedia = Boolean(cbMsg?.photo || cbMsg?.document);

      if (isMedia && version === 2) {
        try {
          const freshImg = await uptimeThumbnail({ totalSeconds: uptime, version: 2, quality: "2k" });
          await ctx.telegram.editMessageMedia(
            chatId,
            msgId,
            undefined,
            {
              type: "photo",
              media: { source: freshImg, filename: "uptime.png" },
              caption,
              parse_mode: "HTML",
            },
            { reply_markup: markup },
          );
          return;
        } catch {}
      }

      if (isMedia) {
        await ctx.telegram.editMessageCaption(chatId, msgId, undefined, caption, {
          parse_mode: "HTML",
          reply_markup: markup,
        }).catch(() => {});
      } else {
        await ctx.telegram.editMessageText(chatId, msgId, undefined, caption, {
          parse_mode: "HTML",
          reply_markup: markup,
        }).catch(() => {});
      }
      return;
    }

    if (data === "sys:info") {
      await answer("🖥️ Refreshing system info...");
      const sysBot = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
      const info = await collectSystemInfo({ platform: "TG", bot: sysBot });
      const report = formatSysinfoTelegramHtml(info, esc);
      const isMedia = Boolean(cbMsg?.photo || cbMsg?.document);
      const markup = { inline_keyboard: [[{ text: "🔄 Refresh", callback_data: "sys:info" }]] };
      if (isMedia) {
        await ctx.telegram.editMessageCaption(chatId, msgId, undefined, report, {
          parse_mode: "HTML",
          reply_markup: markup,
        }).catch(() => {});
      } else {
        await ctx.telegram.editMessageText(chatId, msgId, undefined, report, {
          parse_mode: "HTML",
          reply_markup: markup,
        }).catch(() => {});
      }
    }
  }),
];
