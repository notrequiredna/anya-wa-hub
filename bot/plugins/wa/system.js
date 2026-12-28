import Cg from "../../config.js";
import { exec } from "child_process";
import { cmd } from "#core/plugins.js";
import { GoogleEmailSender } from "#services/email.google.js";
import func from "#core/utilities.js";
import stylish_font from "#core/stylish-fonts.js";
  import os from "node:os";
import util from "node:util";

import { uptimeThumbnail, sysinfoThumbnail, profileThumbnail, botCardThumbnail } from "#services/canvas/index.js";
import { getBotModeLabel } from "#core/premium.js";
import { collectSystemInfo, formatSysinfoWhatsApp } from "#core/sysinfo.js";
import { collectUserProfile, formatProfileWhatsApp } from "#core/profile.js";

export default [
  cmd({
    on: "category",
    category: "system",
    category_symbol: "💻",
    commands_symbol: "⚙️",
    category_desc:
      "The System category includes commands for managing and monitoring the bot's core functions, available to authorized users.",
  }),

  cmd(
    {
      name: "start",
      react: "👋🏻",
      category: "system",
      desc: "Welcome message to get started with the bot.",
    },
    async (_AnyaBotV3, msg, { prefix, bot }) => {
      const pfx = prefix || Cg.BOT_PREFIX || "/";
      const caption =
        `👋🏻 Heya! *@${msg.senderLidNum}*\n\n` +
        `_Tap the button below or send ${pfx}menu command to see commands list._\n\n` +
        `_*Reply with a number below:*_\n\`1️⃣\` Menu\n\n> _qa3#27_`;

      try {
        const card = await botCardThumbnail({
          botName: Cg.BOT_NAME,
          version: Cg.VERSION,
          modeLabel: getBotModeLabel(bot),
          headline: "Start Using Bot!",
          avatar: Cg.LOGO,
          quality: "1080",
        });
        return {
          executed: true,
          metadata: await msg.reply({
            image: card,
            caption,
            mentions: [msg.sender],
          }),
        };
      } catch (err) {
        logIt.warn(`Start bot card render failed (WA), falling back to text: ${err?.message || err}`, { label: "[WA]" });
        return {
          executed: true,
          metadata: await msg.reply(caption, { mentions: [msg.sender] }),
        };
      }
    },
  ),

  cmd(
    {
      name: "ping",
      alias: ["speed"],
      react: "📍",
      category: "system",
      desc: "Get realtime processing speed of the bot.",
    },
    async (AnyaBotV3, msg, opt) => {
      const endSystemPing = opt.startSystemPing ? process.hrtime(opt.startSystemPing) : [0, 0];
      const systemLatencyMs = endSystemPing[0] * 1000 + endSystemPing[1] / 1e6;
      
      let key;
      if (opt.botLid === msg.sender) key = msg.key;
      if (!key) key = await msg.edit("•••", { style: "monospace" });
      const start = process.hrtime();
      exec("neofetch --stdout", async (error, stdout) => {
        const diff = process.hrtime(start);
        const networkLatencyMs = diff[0] * 1000 + diff[1] / 1e6;

        const formatPing = (ms) => ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : ms.toFixed(1) + "ms";

        const text = stylish_font(
`┌ 📍 *⌈ PING ⌋*
│
├ _*SYSTEM*_
│ ◦ ${Cg.WA_THEME_EMOJI}Pong : *${formatPing(systemLatencyMs)}*
│
├ _*NETWORK*_
│ ◦ 🌐Pong : *${formatPing(networkLatencyMs)}*
└─────────────`, "font6");

        await msg.edit({
          text,
          key: key.key,
        });
      });
    },
  ),

  cmd(
    {
      name: "uptime",
      alias: ["runtime"],
      react: "⏳",
      category: "system",
      desc: "Get realtime uptime of the bot.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const version = args?.some((a) => /^--?v1$/i.test(a)) ? 1 : 2;
      const uptime = process.uptime();
      const bg = version === 1
        ? await AnyaBotV3.profilePictureUrl(msg.sender, "image").catch(() => null)
        : null;
      const image = await uptimeThumbnail({
        totalSeconds: uptime,
        bg,
        emoji: Cg.WA_THEME_EMOJI,
        version,
        quality: "2k",
      });
      return {
        executed: true,
        metadata: await msg.reply({
          image,
          caption: `\`\`\`« ${func.secondsToDHMS(uptime)} »\`\`\``,
        }),
      };
    },
  ),

cmd(
  {
    name: "reportdev",
    alias: ["bug", "requestdev", "devreport", "devrequest"],
    react: Cg.WA_THEME_EMOJI,
    category: "system",
    usage: "text",
    exp: 20,
    desc: `Report bugs or request features to the developers.`,
  },
  async (AnyaBotV3, msg, { args, prefix, command, user, group, bot }) => {
    if (!args.length) {
      return {
        executed: false,
        metadata: await msg.reply("Please write a query/request/bug report along with the command.")
      };
    }
    
    const { key } = await msg.reply(Cg.RESPONSE.wait);
    
    const requestText = args.join(" ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const userJid = msg.sender || "Unknown";
    const chatJid = msg.chat || "Unknown";
    const osPlatform = `${os.platform()} (${os.release()})`;
    const cpuModel = os.cpus()[0]?.model || "Unknown";
    const totalMem = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
    const freeMem = (os.freemem() / 1024 / 1024 / 1024).toFixed(2);
    const memory = `${freeMem} GB free of ${totalMem} GB`;
    const nodeUptime = process.uptime();
    const formattedUptime = `${Math.floor(nodeUptime / 3600)}h ${Math.floor((nodeUptime % 3600) / 60)}m ${Math.floor(nodeUptime % 60)}s`;
    const dateStr = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    const botVersion = Cg.VERSION || "V3";
    const nodeVersion = process.version;
    
    const safeInspect = (obj) => util.inspect(obj, { depth: 1, maxArrayLength: 5 }).replace(/</g, "&lt;").replace(/>/g, "&gt;");
    
    const dbUserState = safeInspect(user);
    const dbGroupState = safeInspect(group);
    const dbBotState = safeInspect(bot);
    const msgObject = safeInspect(msg);

    const htmlTemplate = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f7f6; color: #333; margin: 0; padding: 20px; }
        .container { max-width: 800px; margin: auto; background: #ffffff; border-radius: 10px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.1); }
        .header { background: #1a252f; color: #ffffff; padding: 25px; text-align: center; }
        .header h1 { margin: 0; font-size: 24px; letter-spacing: 1px; }
        .header p { margin: 5px 0 0 0; color: #bdc3c7; font-size: 14px; }
        .content { padding: 30px; }
        .section { margin-bottom: 25px; }
        .section-title { color: #2980b9; font-size: 18px; border-bottom: 2px solid #ecf0f1; padding-bottom: 8px; margin-bottom: 15px; }
        .quote-box { background: #ecf0f1; border-left: 4px solid #3498db; padding: 15px; border-radius: 4px; font-style: italic; white-space: pre-wrap; font-size: 15px; }
        table { width: 100%; border-collapse: collapse; margin-top: 10px; }
        th, td { padding: 10px; border: 1px solid #ddd; text-align: left; font-size: 14px; }
        th { background-color: #f8f9fa; color: #2c3e50; width: 30%; }
        .code-block { background: #282c34; color: #abb2bf; padding: 15px; border-radius: 6px; font-family: 'Courier New', Courier, monospace; font-size: 12px; overflow-x: auto; white-space: pre-wrap; }
        .footer { background: #ecf0f1; padding: 15px; text-align: center; font-size: 12px; color: #7f8c8d; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>🛠️ System Diagnostic Report</h1>
          <p>Automated Bug / Feature Submission</p>
        </div>
        
        <div class="content">
          <div class="section">
            <div class="section-title">User Request / Bug Input</div>
            <div class="quote-box">${requestText}</div>
          </div>

          <div class="section">
            <div class="section-title">Core Information</div>
            <table>
              <tr><th>Date & Time</th><td>${dateStr}</td></tr>
              <tr><th>User JID</th><td>${userJid}</td></tr>
              <tr><th>Chat JID</th><td>${chatJid}</td></tr>
              <tr><th>Bot Version</th><td>${botVersion}</td></tr>
              <tr><th>Node Version</th><td>${nodeVersion}</td></tr>
            </table>
          </div>

          <div class="section">
            <div class="section-title">Hardware & Environment</div>
            <table>
              <tr><th>OS Platform</th><td>${osPlatform}</td></tr>
              <tr><th>CPU Model</th><td>${cpuModel}</td></tr>
              <tr><th>Memory Status</th><td>${memory}</td></tr>
              <tr><th>Node Uptime</th><td>${formattedUptime}</td></tr>
            </table>
          </div>

          <div class="section">
            <div class="section-title">Database Snapshot: User</div>
            <div class="code-block">${dbUserState}</div>
          </div>

          <div class="section">
            <div class="section-title">Database Snapshot: Group</div>
            <div class="code-block">${dbGroupState}</div>
          </div>

          <div class="section">
            <div class="section-title">Database Snapshot: Bot</div>
            <div class="code-block">${dbBotState}</div>
          </div>

          <div class="section">
            <div class="section-title">Message Object Snapshot</div>
            <div class="code-block">${msgObject}</div>
          </div>
        </div>
        
        <div class="footer">
          Generated securely by AnyaBotV3 Diagnostic Engine
        </div>
      </div>
    </body>
    </html>
    `;

    const mailRes = await new GoogleEmailSender(true)
      .subject(`✨ Bug/Feature request from ${userJid.split('@')[0]}`)
      .html(htmlTemplate)
      .send();

    if (!mailRes?.status) {
      return {
        executed: false,
        metadata: await msg.edit(
          `⚠️ *Failed to send report right now.*\n\n> _${mailRes?.message || "Email service unreachable."}_`,
          { key },
        ),
      };
    }

    return {
      executed: true,
      metadata: await msg.edit(Cg.RESPONSE.success + "\n\n> ✨ *Thanks for the report/request! ~@pika*", { key })
    };
  }
)
,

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
      desc: "Display complete bot, hardware, container, database, queue, and plugin system information.",
    },
    async (AnyaBotV3, msg, { bot, startSystemPing }) => {
      const { key } = await msg.reply(Cg.RESPONSE.wait);
      const info = await collectSystemInfo({ platform: "WA", bot, startSystemPing });
      const report = formatSysinfoWhatsApp(info);

      let thumb = null;
      try {
        // Adjust thumbnail quality directly here: "1080" | "2k" | "4k" | "8k"
        thumb = await sysinfoThumbnail(info, { quality: "2k" });
      } catch (err) {
        logIt.warn(`sysinfo thumbnail failed: ${err?.message || err}`, { label: "[WA]" });
      }

      const metadata = thumb
        ? await msg.reply({ image: thumb, caption: report })
        : await msg.reply(report);
      await msg.delete(key).catch(() => {});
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
      usage: "[@tag | quote]",
      desc: "View your (or a tagged/quoted user's) profile, rank, wallet, resources, and premium tokens.",
    },
    async (AnyaBotV3, msg, { args = [], bot }) => {
      const { key } = await msg.reply(Cg.RESPONSE.wait);

      let targetRawId = msg.sender;
      let targetName = msg.pushName || null;
      const argNum = args.map((a) => String(a || "").replace(/^@/, "").trim()).find((a) => /^\d{6,}$/.test(a));
      if (msg.mentions && msg.mentions.length > 0) {
        targetRawId = msg.mentions[0];
        targetName = null;
      } else if (argNum) {
        targetRawId = `${argNum}@s.whatsapp.net`;
        targetName = null;
      } else if (msg.quoted && msg.quoted.sender) {
        targetRawId = msg.quoted.sender;
        targetName = msg.quoted.pushName || null;
      }

      const targetCleanId = String(targetRawId).split("@")[0];
      const ownerClean = String(global.owner || Cg.OWNER_NUMBER || "").split("@")[0];
      const isOwner =
        targetRawId === global.owner ||
        targetCleanId === ownerClean ||
        targetCleanId === String(Cg.OWNER_NUMBER || "");
      const isDev = Array.isArray(global.devs)
        ? global.devs.some((d) => String(d).split("@")[0] === targetCleanId)
        : false;

      const avatarUrl = await AnyaBotV3.profilePictureUrl(targetRawId, "image").catch(() => null);
      const profile = await collectUserProfile({
        platform: "WA",
        targetId: targetCleanId,
        targetRawId,
        targetName,
        avatarUrl,
        bot,
        isOwner,
        isDev,
      });

      const caption = formatProfileWhatsApp(profile);

      let thumb = null;
      try {
        // Adjust thumbnail quality directly here: "1080" | "2k" | "4k" | "8k"
        thumb = await profileThumbnail(profile, { quality: "2k" });
      } catch (err) {
        logIt.warn(`profile thumbnail failed: ${err?.message || err}`, { label: "[WA]" });
      }

      const metadata = thumb
        ? await msg.reply({ image: thumb, caption, mentions: [targetRawId] })
        : await msg.reply(caption, { mentions: [targetRawId] });
      await msg.delete(key).catch(() => {});
      return { executed: true, metadata };
    },
  ),

];
