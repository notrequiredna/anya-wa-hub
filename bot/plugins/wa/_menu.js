import Cg from "../../config.js";
import { cmd, commands } from "#core/plugins.js";
import func from "#core/utilities.js";
import { Leveling } from "#core/leveling/index.js";
import { findSimilarCategories, formatOr } from "#core/similar.js";
import { GROQ_MODELS } from "#services/ai/groqAI.js";

const sortM = false;

const CATEGORY_SYMBOLS = {
  system: "💻",
  owner: "👑",
  admin: "👥",
  ai: "🤖",
  arcade: "🎲",
  economy: "🏦",
  convert: "💞",
  design: "🌠",
  downloader: "📩",
  fun: "🎊",
  maker: "📝",
  plugins: "🔌",
  search: "🔎",
  sticker: "🪼",
  tools: "📐",
  others: "📦",
};

const CATEGORY_ORDER = Object.keys(CATEGORY_SYMBOLS);

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour >= 4 && hour < 12) return "Good Morning 🌄";
  if (hour >= 12 && hour < 16) return "Good Afternoon ☀️";
  if (hour >= 16 && hour < 20) return "Good Evening 🌇";
  return "Good Night 🌙";
}

function formatDateTime() {
  const now = new Date();
  const date = now.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const time = now.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return { date, time };
}

function buildOfficialQuotedHeader(label = "ANYEN 🍁") {
  const ownerNum = String(Cg.OWNER_NUMBER || "0").replace(/\D/g, "") || "0";
  return {
    key: {
      fromMe: false,
      participant: "0@s.whatsapp.net",
      remoteJid: "status@broadcast",
    },
    message: {
      contactMessage: {
        displayName: label,
        vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${label}\nORG:${Cg.BOT_NAME};\nTEL;type=CELL;waid=${ownerNum}:+${ownerNum}\nEND:VCARD`,
      },
    },
  };
}

function collectWaCategories() {
  const map = new Map();
  let totalCommands = 0;

  commands.forEach((p, key) => {
    if (key !== p.name || !p.name || p.notCmd) return;
    if (p.platform && p.platform !== "WA") return;
    const cat = String(p.category || "others").toLowerCase();
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat).push(p);
    totalCommands++;
  });

  if (sortM) {
    for (const list of map.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }
  }

  const orderedNames = [...map.keys()].sort((a, b) => {
    const ia = CATEGORY_ORDER.indexOf(a);
    const ib = CATEGORY_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const ordered = new Map();
  for (const name of orderedNames) ordered.set(name, map.get(name));
  return { categories: ordered, names: orderedNames, totalCommands };
}

async function getWaUiSettings() {
  return (await global.db.get({ category: "UI.WA", id: "single_instance" })) || {};
}

function formatWaCommandInfo(_cmd) {
  let caption = `╭━━〔 ✅ *COMMAND SPECIFICATION* 〕━━╮\n`;
  caption += `┃ ▸ *Name:* \`${_cmd.name}\`\n`;
  caption += `┃ ▸ *Aliases:* ${_cmd.alias?.join(", ") || "None"}\n`;
  caption += `┃ ▸ *Category:* ${(_cmd.category || "others").toUpperCase()}\n`;
  caption += `┃ ▸ *Usage:* \`${_cmd.usage || "—"}\`\n`;
  caption += `┃ ▸ *Cooldown:* \`${_cmd.cooldown || Cg.COOLDOWN_TIMER}s\`\n`;
  caption += `┃ ▸ *Pro / Premium:* ${_cmd.pro ? "⚡ Pro" : "Standard"} | ${_cmd.premium ? "🌟 Premium" : "Free"}\n`;
  caption += `┃ ▸ *Description:*\n┃   ${_cmd.desc || "—"}\n`;
  caption += `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n`;
  caption += `> _${Cg.FOOTER} • Official Reference_`;
  return caption;
}

async function buildOfficialWaHeader({ msg, bot, user, prefix, totalCommands }) {
  const resourcesUsage = await func.resourcesUsage(false);
  const pfx = prefix || Cg.BOT_PREFIX || "/";
  const { date, time } = formatDateTime();
  const senderTag = `@${msg.senderLidNum || String(msg.sender).split("@")[0]}`;
  const modeLabel = String(bot?.worktype || "public").toUpperCase();
  const prefixMode = String(bot?.prefix || "multi").split("+")[0].toUpperCase();
  const ramStr = `${resourcesUsage.RAM.used.value}${resourcesUsage.RAM.used.unit}/${resourcesUsage.RAM.usable.value}${resourcesUsage.RAM.usable.unit}`;

  return [
    `╭─────────────────────────────╮`,
    `│  ${Cg.BOT_NAME} • *OFFICIAL*`,
    `│  _Minimalist Autonomous System_`,
    `╰─────────────────────────────╯`,
    ``,
    `👋 ${getTimeGreeting()}, ${senderTag}`,
    `📅 *Date:* ${date}  •  ⏰ *Time:* ${time}`,
    ``,
    `┌─〔 *SYSTEM OVERVIEW* 〕`,
    `│ ✦ *Bot:* ${Cg.BOT_NAME} \`v${Cg.VERSION}\``,
    `│ ✦ *Owner:* ${Cg.OWNER_NAME}`,
    `│ ✦ *Mode:* \`${modeLabel}\`  •  *Prefix:* \`[ ${pfx} ] (${prefixMode})\``,
    `│ ✦ *Commands:* \`${totalCommands}\`  •  *AScloud AI:* \`${GROQ_MODELS.length} models\``,
    `│ ✦ *Uptime:* ${func.secondsToDHMS(process.uptime())}`,
    `│ ✦ *RAM:* ${ramStr}`,
    `│ ✦ *Credits:* ${bot?.premium ? `${user?.premium?.credits ?? Cg.DEFAULT_PREMIUM_CREDITS}` : "Unlimited"}`,
    `└─────────────────────────────`,
  ].join("\n");
}

function formatWaCategoryBlock(catName, cmdList, prefix) {
  const sym = CATEGORY_SYMBOLS[catName] || "📦";
  const rows = cmdList.map(
    (p) => `│ ▸ *${prefix}${p.name}*${p.premium ? " 🌟" : ""}${p.pro ? " ⚡" : ""}`,
  );
  return [
    `┌─〔 ${sym} *${catName.toUpperCase()}* • _${cmdList.length}_ 〕`,
    ...rows,
    `└──────────────────────────`,
  ].join("\n");
}

async function sendOfficialWaMenu(AnyaBotV3, msg, caption, type, { title, body, mentions = [] } = {}) {
  const quoted = buildOfficialQuotedHeader("ANYEN 🍁");
  const allMentions = [...new Set([msg.sender, ...mentions])];

  if (type === "image") {
    return await AnyaBotV3.sendMessage(
      msg.chat,
      {
        image: Cg.THUMBNAIL,
        caption,
        mentions: allMentions,
        contextInfo: {
          mentionedJid: allMentions,
        },
      },
      { quoted },
    );
  }

  return await AnyaBotV3.sendMessage(
    msg.chat,
    {
      text: caption,
      mentions: allMentions,
      contextInfo: {
        mentionedJid: allMentions,
      },
    },
    { quoted },
  );
}

async function sendWaAllMenu(AnyaBotV3, msg, { args, bot, user, prefix }) {
  const { categories, names, totalCommands } = collectWaCategories();
  const safePrefix = prefix === "" ? Cg.BOT_PREFIX || "/" : prefix || Cg.BOT_PREFIX || "/";
  const ui = await getWaUiSettings();
  const menuType = ui?.allmenu?.type === "text" ? "text" : "image";

  const requestedCat = args[0]?.trim().toLowerCase() || "";
  if (requestedCat) {
    if (!categories.has(requestedCat)) {
      const similar = findSimilarCategories(requestedCat, names);
      let errText = `❌ *Category '${requestedCat}' not found!*`;
      if (similar.length > 0) {
        errText += `\n\n💡 _Did you mean ${formatOr(similar)}?_\n> Try: \`${safePrefix}allmenu ${similar[0]}\``;
      } else {
        errText += `\n\n📂 *Available Categories:*\n_${names.join(", ")}_`;
      }
      errText += `\n\n> _Send \`${safePrefix}menu\` to browse categories._`;
      return { executed: false, metadata: await msg.reply(errText) };
    }

    const catCmds = categories.get(requestedCat);
    const sym = CATEGORY_SYMBOLS[requestedCat] || "📦";
    let caption = [
      `╭─────────────────────────────╮`,
      `│  ✅  *${Cg.BOT_NAME.toUpperCase()} • ${requestedCat.toUpperCase()}*`,
      `╰─────────────────────────────╯`,
      ``,
      `_${sym} ${catCmds.length} official commands in this module._`,
      `\`⚡ Pro Mode   |   🌟 Premium\``,
      ``,
      formatWaCategoryBlock(requestedCat, catCmds, prefix),
      ``,
      `📌 *Details:* \`${safePrefix}menu <command>\``,
      `_*Reply with a number below:*_`,
      `\`1️⃣\` Back to Categories`,
      ``,
      `> _qa3#27_`,
    ].join("\n");

    return {
      executed: true,
      metadata: await sendOfficialWaMenu(AnyaBotV3, msg, caption, menuType, {
        title: `✅ ${Cg.BOT_NAME} • ${requestedCat.toUpperCase()}`,
        body: `${catCmds.length} commands available`,
      }),
    };
  }

  let caption = await buildOfficialWaHeader({ msg, bot, user, prefix, totalCommands });
  caption += `\n\n\`⚡ Pro Mode   |   🌟 Premium\`\n`;
  if (global.readmore) caption += `${global.readmore}\n`;
  caption += [...categories.entries()]
    .map(([cat, list]) => formatWaCategoryBlock(cat, list, prefix))
    .join("\n\n");
  caption += `\n\n┌─〔 📌 *QUICK NAVIGATION* 〕`;
  caption += `\n│ ▸ \`${safePrefix}menu <category>\` — Open one category`;
  caption += `\n│ ▸ \`${safePrefix}help <command>\` — Command details`;
  caption += `\n│ ▸ \`${safePrefix}aimodels\` — AScloud AI models`;
  caption += `\n└──────────────────────────`;
  caption += `\n> _${Cg.FOOTER} • Official Directory (AI models primarily run on AScloud)_`;

  return {
    executed: true,
    metadata: await sendOfficialWaMenu(AnyaBotV3, msg, caption, menuType, {
      title: `${Cg.BOT_NAME} • Full Directory`,
      body: `${totalCommands} commands • AScloud AI`,
    }),
  };
}

function buildWaSetMenuCmd({ name, uiKey, defaultType, qaId, label }) {
  return cmd(
    {
      name,
      react: "🎨",
      category: "system",
      rule: 1,
      desc: `Change ${label} display mode (text or image).`,
    },
    async (_c, msg, { args, prefix }) => {
      const raw = args[0]?.toLowerCase()?.replace(/^--/, "") || null;
      const ui = await getWaUiSettings();
      const current = ui?.[uiKey]?.type || defaultType;

      if (raw === "text" || raw === "image") {
        if (current === raw) {
          return {
            executed: false,
            metadata: await msg.reply(`Already using '${raw.toUpperCase()}' mode for ${label}.`, { style: "monospace" }),
          };
        }
        await global.db.create({
          category: "UI.WA",
          id: "single_instance",
          data: { [uiKey]: { type: raw } },
        });
        return {
          executed: true,
          metadata: await msg.reply(`✅ *${label}* display mode set to \`${raw.toUpperCase()}\`.`),
        };
      }

      const pfx = prefix || Cg.BOT_PREFIX || "/";
      return {
        executed: false,
        metadata: await msg.reply(
          `*🎨 ${label.toUpperCase()} DISPLAY MODE*\n\n` +
            `• *Current :* \`${current.toUpperCase()}\`\n` +
            `• *Default :* \`${defaultType.toUpperCase()}\`\n\n` +
            `_*Reply with a number below:*_\n` +
            `\`1️⃣ TEXT\` — Official card + clean text${defaultType === "text" ? " (default)" : ""}\n` +
            `\`2️⃣ IMAGE\` — Thumbnail banner + caption${defaultType === "image" ? " (default)" : ""}\n\n` +
            `> _Or run \`${pfx}${name} text\` / \`${pfx}${name} image\`_\n> _qa3#${qaId}_`,
        ),
      };
    },
  );
}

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
      name: "alive",
      react: "☀️",
      category: "system",
      desc: "Official live status card (GURU-style contact quote + banner + live stats; pass --vn for voice note).",
    },
    async (AnyaBotV3, msg, { args, bot, user, isMod }) => {
      if (bot.sleep) {
        await global.db.delete({
          id: "single_instance",
          key: "sleep",
          category: "SYSTEM.WA",
        });
      }

      const wantVn = args?.some((a) => /^--?(vn|audio|voice)$/i.test(a));
      const lvl = await Leveling.init(msg.senderLidNum);
      const userRP = lvl.getRankByRP();
      const userEXP = lvl.getLevelByEXP();
      const totalCmds = new Set(
        [...commands.values()].filter((c) => c.name && !c.notCmd && (!c.platform || c.platform === "WA")),
      ).size;

      const caption = [
        `╭─────────────────────────────╮`,
        `│  ${Cg.BOT_NAME} • *ONLINE*`,
        `│  _AScloud Engine • Active_`,
        `╰─────────────────────────────╯`,
        ``,
        `_${bot.sleep ? getdialogue("startup") : getdialogue("running")}_`,
        ``,
        `┌─〔 👤 *USER PROFILE* 〕`,
        `│ ▸ *Level:* ${bot.leveling ? `${userEXP.level} (${user.exp || 0} EXP)` : "OFF"}`,
        `│ ▸ *Rank:* ${bot.leveling ? `${userRP.rank} ${userRP.icon}` : "OFF"}`,
        `│ ▸ *Credits:* ${bot.premium ? `${user.premium?.credits ?? Cg.DEFAULT_PREMIUM_CREDITS}` : "Unlimited"}`,
        `└─────────────────────────────`,
        ``,
        `┌─〔 🤖 *SERVICE STATUS* 〕`,
        `│ ▸ *Uptime:* ${func.secondsToDHMS(process.uptime())}`,
        `│ ▸ *Version:* \`v${Cg.VERSION}\``,
        `│ ▸ *Commands:* \`${totalCmds}\`  •  *AScloud AI:* \`${GROQ_MODELS.length} models\``,
        `│ ▸ *Worktype:* \`${String(bot?.worktype || "public").toUpperCase()}\``,
        `└─────────────────────────────`,
        isMod && bot.premium ? `\n> _ℹ️ Mods have unlimited premium access._` : "",
        ``,
        `_*Reply with a number below:*_`,
        `\`1️⃣\` Open Official Menu`,
        ``,
        `> _Tip: Use \`${Cg.BOT_PREFIX}alive --vn\` or \`${Cg.BOT_PREFIX}alivevn\` for voice status._`,
        `> _qa3#27_`,
      ]
        .filter((l) => l !== "")
        .join("\n");

      const quoted = buildOfficialQuotedHeader("ANYEN 🍁");
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        {
          image: Cg.ALIVE_BANNER,
          caption,
          mentions: [msg.sender],
          contextInfo: {
            mentionedJid: [msg.sender],
          },
        },
        { quoted },
      );

      if (wantVn) {
        const vn = "https://cdn.jsdelivr.net/gh/Guru322/GURU-BOT@main/Assets/mp3/Alive.mp3";
        await AnyaBotV3.sendMessage(
          msg.chat,
          {
            audio: { url: vn },
            mimetype: "audio/mpeg",
            ptt: true,
            waveform: [100, 0, 100, 0, 100, 0, 100],
          },
          { quoted: sent },
        ).catch(() => {});
      }

      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "menu",
      alias: ["h", "help", "panel", "catmenu", "listmenu"],
      react: Cg.WA_THEME_EMOJI,
      category: "system",
      exp: 10,
      desc: "Official command directory (browse categories or inspect /menu <command>).",
    },
    async (AnyaBotV3, msg, { args, bot, user, prefix }) => {
      const safePrefix = prefix === "" ? Cg.BOT_PREFIX || "/" : prefix || Cg.BOT_PREFIX || "/";

      if (args[0]) {
        const selected = args[0].trim().toLowerCase();
        const { categories, names } = collectWaCategories();
        if (categories.has(selected)) {
          return await sendWaAllMenu(AnyaBotV3, msg, { args: [selected], bot, user, prefix });
        }
        const _cmd = commands.get(selected);
        if (_cmd) {
          return {
            executed: true,
            metadata: await msg.reply(formatWaCommandInfo(_cmd)),
          };
        }
        const similarCats = findSimilarCategories(selected, names);
        let notFound = `❌ No command or category named '${selected}' exists.`;
        if (similarCats.length > 0) {
          notFound += `\n\n💡 _Did you mean category ${formatOr(similarCats)}?_\n> Try: \`${safePrefix}allmenu ${similarCats[0]}\``;
        }
        return { executed: false, metadata: await msg.reply(notFound) };
      }

      const { categories, names, totalCommands } = collectWaCategories();
      const ui = await getWaUiSettings();
      const menuType = ui?.catmenu?.type === "image" ? "image" : "text";

      const header = await buildOfficialWaHeader({ msg, bot, user, prefix, totalCommands });
      const catLines = names.map((cat, idx) => {
        const sym = CATEGORY_SYMBOLS[cat] || "📦";
        const count = categories.get(cat).length;
        return `*${idx + 1}.* ${sym} \`${cat.toUpperCase()}\` _(${count} cmds)_`;
      });

      const caption = [
        header,
        ``,
        `┌─〔 📂 *OFFICIAL COMMAND MODULES (${names.length})* 〕`,
        `│ _Reply with a number to open a module:_`,
        `│`,
        ...catLines.map((l) => `│ ${l}`),
        `│ *0.* 📚 \`ALL COMMANDS\` _(${totalCommands} cmds)_`,
        `└─────────────────────────────`,
        ``,
        `> *Direct:* \`${safePrefix}allmenu <category>\` • *Info:* \`${safePrefix}help <cmd>\``,
        `> *AScloud AI:* \`${safePrefix}ascloud\` • *Models:* \`${safePrefix}aimodels\``,
        `> _AI models primarily run on AScloud • qa3#40_`,
      ].join("\n");

      return {
        executed: true,
        metadata: await sendOfficialWaMenu(AnyaBotV3, msg, caption, menuType, {
          title: `${Cg.BOT_NAME} • Official Menu`,
          body: `${totalCommands} Commands • ${names.length} Modules • AScloud AI`,
        }),
      };
    },
  ),

  cmd(
    {
      name: "allmenu",
      alias: ["allcmds", "allcommands", "fullmenu", "list", "listcmd", "cmdlist"],
      react: "📜",
      category: "system",
      exp: 10,
      usage: "[category]",
      desc: "Show official full command directory or commands from one category.",
    },
    async (AnyaBotV3, msg, ctx) => sendWaAllMenu(AnyaBotV3, msg, ctx),
  ),

  buildWaSetMenuCmd({
    name: "setcatmenu",
    uiKey: "catmenu",
    defaultType: "text",
    qaId: 41,
    label: "Category Menu",
  }),

  buildWaSetMenuCmd({
    name: "setallmenu",
    uiKey: "allmenu",
    defaultType: "image",
    qaId: 42,
    label: "All Menu",
  }),
];

function getdialogue(sts) {
  const dialogues = {
    startup: [
      "*Yawn*... Good morning, Darling! Is it time to work?",
      "System Reboot complete! Ready to assist.",
      "Connection established. All systems nominal.",
      "Waifu OS loaded successfully. Awaiting orders.",
    ],
    running: [
      "All systems operational and ready for commands.",
      "Latency is low, AScloud AI & plugins are online.",
      "This bot is active and listening.",
      "Systems normal. Type a command or open the menu below.",
    ],
  };
  return func.pickRandom(dialogues[sts]);
}
