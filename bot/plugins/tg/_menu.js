import Cg from "../../config.js";
import { cmd, commands } from "#core/plugins.js";
import func from "#core/utilities.js";
import stylish_font from "#core/stylish-fonts.js";
import { Leveling } from "#core/leveling/index.js";
import { findSimilarCategories, formatOr } from "#core/similar.js";
import { b, i, code, quote, esc, withSummoner, cbReplyParams } from "#tg/utils.js";

const DIALOGUES = {
  startup: ["Ara ara~ I'm awake now, senpai!", "Waku waku! Back from my nap~", "Yawn... Anya is online again!"],
  running: ["Anya is already here, senpai~", "Still awake and ready to help!", "Waku waku! Always online~"],
};
const dialogue = (type) => func.pickRandom(DIALOGUES[type]);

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
const TG_CAPTION_LIMIT = 1024;

function collectTelegramCategories() {
  const map = new Map();
  let totalCommands = 0;

  commands.forEach((command, key) => {
    if (key !== command.name || command.platform !== "TG" || !command.name || command.notCmd) return;
    const cat = String(command.category || "others").toLowerCase();
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat).push(command);
    totalCommands++;
  });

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

async function getTgUiSettings() {
  return (await global.db.get({ category: "UI.TG", id: "single_instance" })) || {};
}

async function isTgOwnerOrMod(userId) {
  const owner = String(process.env.TELEGRAM_OWNER_ID || "").replace(/^@/, "");
  if (owner && String(userId) === owner) return true;
  const sys = await global.db.get({ category: "SYSTEM.TG", id: "single_instance" });
  return Boolean(
    sys?.modlist?.some(
      (item) => String(item.id) === String(userId) && (!item.validity || item.validity >= Date.now()),
    ),
  );
}

function formatTgCommandInfo(command) {
  return [
    `📌 ${b(command.name.toUpperCase())}`,
    "",
    `• ${b("Alias :")} ${command.alias?.length ? command.alias.map(code).join(", ") : i("none")}`,
    `• ${b("Usage :")} ${command.usage ? code(command.usage) : i("none")}`,
    `• ${b("Category :")} ${code(command.category || "others")}`,
    `• ${b("Pro Mode :")} ${code(command.pro ? "yes" : "no")}`,
    `• ${b("Premium :")} ${code(command.premium ? "yes" : "no")}`,
    `• ${b("Cooldown :")} ${code(`${command.cooldown || Cg.COOLDOWN_TIMER}s`)}`,
    `• ${b("Desc :")} ${esc(command.desc || "No description.")}`,
  ].join("\n");
}

const MENU_LEGEND_QUOTE = quote("🌟 = Need premium token\n⚡ = Need pro mode");

export function buildTelegramCategoryMenuView(prefix = "/") {
  const { categories, names, totalCommands } = collectTelegramCategories();
  const pfx = prefix || Cg.BOT_PREFIX || "/";
  const text = [
    `📂 <b>${esc(Cg.BOT_NAME)} — Categories</b>`,
    "",
    i("Tap a category below to explore its commands."),
    "",
    quote(`Tip: Send ${pfx}allmenu <category> for a specific category or ${pfx}allmenu for the full list.`),
  ].join("\n");

  const rows = [];
  for (let idx = 0; idx < names.length; idx += 2) {
    const row = [];
    for (const cat of names.slice(idx, idx + 2)) {
      const count = categories.get(cat).length;
      const label = cat.charAt(0).toUpperCase() + cat.slice(1);
      row.push({ text: `${label} (${count})`, callback_data: `mn:cat:${cat}` });
    }
    rows.push(row);
  }
  rows.push([{ text: `All Commands (${totalCommands})`, callback_data: "mn:all" }]);

  return { text, markup: { inline_keyboard: rows } };
}

function formatTelegramCategoryTree(categoryName, cmdList, prefix = "/") {
  const sym = CATEGORY_SYMBOLS[categoryName] || "📦";
  const pfx = prefix || Cg.BOT_PREFIX || "/";
  const cmdLines = cmdList.map((c) => {
    const badges = `${c.premium ? " 🌟" : ""}${c.pro ? " ⚡" : ""}`;
    return `├ ${esc(`${pfx}${c.name}`)}${badges}`;
  });
  return [
    `${sym} <b>${esc(categoryName.toUpperCase())} COMMANDS</b> <i>(${cmdList.length})</i>`,
    "│",
    ...cmdLines,
    "└───────┈",
  ].join("\n");
}

function buildTelegramSingleCategoryHtml(categoryName, cmdList, prefix = "/") {
  return [
    MENU_LEGEND_QUOTE,
    "",
    formatTelegramCategoryTree(categoryName, cmdList, prefix),
  ].join("\n");
}

export function buildTelegramMenuHtml(prefix = "/", categoryFilter = null) {
  const { categories } = collectTelegramCategories();
  const pfx = prefix || Cg.BOT_PREFIX || "/";

  if (categoryFilter) {
    const key = String(categoryFilter).trim().toLowerCase();
    if (!categories.has(key)) return null;
    return buildTelegramSingleCategoryHtml(key, categories.get(key), pfx);
  }

  const blocks = [];
  for (const [category, cmdList] of categories) {
    blocks.push(formatTelegramCategoryTree(category, cmdList, pfx));
  }

  return [MENU_LEGEND_QUOTE, "", blocks.join("\n\n")].join("\n").trim();
}

function splitMenuChunks(html, maxLen = 3900) {
  const chunks = [];
  let rest = html;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf("\n\n", maxLen);
    if (cut < 500) cut = rest.lastIndexOf("\n", maxLen);
    if (cut < 500) cut = maxLen;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function deliverTelegramMenu({
  telegram,
  chatId,
  html,
  markup,
  type,
  replyParams = {},
  headerCaption = null,
  summonerFrom = null,
}) {
  const fullHtml = summonerFrom ? withSummoner(summonerFrom, html) : html;

  if (type === "image") {
    if (fullHtml.length <= TG_CAPTION_LIMIT) {
      return await telegram.sendPhoto(
        chatId,
        { source: Cg.THUMBNAIL, filename: "menu.jpg" },
        {
          caption: fullHtml,
          parse_mode: "HTML",
          ...(markup ? { reply_markup: markup } : {}),
          ...replyParams,
        },
      );
    }
    // Telegram captions cap at 1024 chars: send thumbnail banner first (with summoner once), then full tree chunks
    const rawBanner = headerCaption || `📃 <b>${esc(Cg.BOT_NAME)} — Commands List</b>`;
    const bannerCaption = summonerFrom ? withSummoner(summonerFrom, rawBanner) : rawBanner;
    await telegram.sendPhoto(
      chatId,
      { source: Cg.THUMBNAIL, filename: "menu.jpg" },
      {
        caption: bannerCaption.slice(0, TG_CAPTION_LIMIT),
        parse_mode: "HTML",
        ...replyParams,
      },
    );
    const chunks = splitMenuChunks(html, 3900);
    let lastSent = null;
    for (let idx = 0; idx < chunks.length; idx++) {
      const isLast = idx === chunks.length - 1;
      lastSent = await telegram.sendMessage(chatId, chunks[idx], {
        parse_mode: "HTML",
        ...(isLast && markup ? { reply_markup: markup } : {}),
      });
    }
    return lastSent;
  }

  if (fullHtml.length <= 4000) {
    return await telegram.sendMessage(chatId, fullHtml, {
      parse_mode: "HTML",
      ...(markup ? { reply_markup: markup } : {}),
      ...replyParams,
    });
  }

  const chunks = splitMenuChunks(fullHtml, 3900);
  let lastSent = null;
  for (let idx = 0; idx < chunks.length; idx++) {
    const isLast = idx === chunks.length - 1;
    lastSent = await telegram.sendMessage(chatId, chunks[idx], {
      parse_mode: "HTML",
      ...(idx === 0 ? replyParams : {}),
      ...(isLast && markup ? { reply_markup: markup } : {}),
    });
  }
  return lastSent;
}

function buildTgSetMenuPanel({ targetKey, label, defaultType, current, reqId }) {
  const text = [
    `🎨 <b>${esc(label.toUpperCase())} DISPLAY MODE</b>`,
    "",
    `• <b>Current :</b> ${code(current.toUpperCase())}`,
    `• <b>Default :</b> ${code(defaultType.toUpperCase())}`,
    "",
    `${code("TEXT")} — Clean text message${defaultType === "text" ? " (default)" : ""}.`,
    `${code("IMAGE")} — Thumbnail banner + caption${defaultType === "image" ? " (default)" : ""}.`,
  ].join("\n");

  return {
    text,
    markup: {
      inline_keyboard: [[
        {
          text: current === "text" ? "✅ Text" : "📝 Text",
          callback_data: `mn:set:${targetKey}:${reqId}:text`,
        },
        {
          text: current === "image" ? "✅ Image" : "🖼️ Image",
          callback_data: `mn:set:${targetKey}:${reqId}:image`,
        },
      ]],
    },
  };
}

function buildTgSetMenuCmd({ name, uiKey, targetKey, defaultType, label }) {
  return cmd(
    {
      name,
      react: "🎨",
      category: "system",
      rule: 1,
      platform: "TG",
      desc: `Change ${label} display mode (text or image).`,
    },
    async (_bot, msg, { args }) => {
      const raw = args[0]?.toLowerCase()?.replace(/^--/, "") || null;
      const ui = await getTgUiSettings();
      const current = ui?.[uiKey]?.type || defaultType;

      if (raw === "text" || raw === "image") {
        if (current === raw) {
          return {
            executed: false,
            metadata: await msg.html(code(`Already using '${raw.toUpperCase()}' mode for ${label}.`)),
          };
        }
        await global.db.create({
          category: "UI.TG",
          id: "single_instance",
          data: { [uiKey]: { type: raw } },
        });
        const panel = buildTgSetMenuPanel({ targetKey, label, defaultType, current: raw, reqId: msg.sender });
        return {
          executed: true,
          metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
        };
      }

      const panel = buildTgSetMenuPanel({ targetKey, label, defaultType, current, reqId: msg.sender });
      return {
        executed: false,
        metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
      };
    },
  );
}

async function sendTgAllMenuCommand(msg, { args, prefix }) {
  const { categories, names, totalCommands } = collectTelegramCategories();
  const pfx = prefix || Cg.BOT_PREFIX || "/";
  const ui = await getTgUiSettings();
  const menuType = ui?.allmenu?.type === "text" ? "text" : "image";
  const replyParams = { reply_parameters: { message_id: Number(msg.id), allow_sending_without_reply: true } };

  const requestedCat = args[0]?.trim().toLowerCase() || "";
  if (requestedCat) {
    if (!categories.has(requestedCat)) {
      const similar = findSimilarCategories(requestedCat, names);
      const lines = [`❌ ${b(`Category '${requestedCat}' not found!`)}`];
      const buttons = [];

      if (similar.length > 0) {
        lines.push("", `💡 ${i(`Did you mean ${formatOr(similar)}?`)}`);
        lines.push(`Try: ${code(`${pfx}allmenu ${similar[0]}`)}`);
        buttons.push(
          similar.map((s) => ({
            text: `${CATEGORY_SYMBOLS[s] || "📦"} Open ${s.toUpperCase()}`,
            callback_data: `mn:cat:${s}`,
          })),
        );
      } else {
        lines.push("", `📂 ${b("Available Categories:")}`, names.map(code).join("  "));
      }
      buttons.push([{ text: "📋 Browse Categories", callback_data: "mn:open" }]);

      return {
        executed: false,
        metadata: await msg.reply(lines.join("\n"), {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: buttons },
        }),
      };
    }

    const html = buildTelegramSingleCategoryHtml(requestedCat, categories.get(requestedCat), pfx);
    const markup = {
      inline_keyboard: [[
        { text: "⬅️ Categories", callback_data: "mn:open" },
        { text: "📚 All Commands", callback_data: "mn:all" },
      ]],
    };
    const sym = CATEGORY_SYMBOLS[requestedCat] || "📦";
    const sent = await deliverTelegramMenu({
      telegram: msg.telegram,
      chatId: msg.chat,
      html,
      markup,
      type: menuType,
      replyParams,
      headerCaption: `${sym} <b>${esc(requestedCat.toUpperCase())} COMMANDS</b> <i>(${categories.get(requestedCat).length})</i>`,
    });
    return { executed: true, metadata: sent };
  }

  const html = buildTelegramMenuHtml(pfx);
  const markup = { inline_keyboard: [[{ text: "📂 Browse by Category", callback_data: "mn:open" }]] };
  const headerCaption = `📃 <b>${esc(Cg.BOT_NAME)} — All Commands</b>\n• <b>Prefix :</b> ${code(pfx)}   • <b>Total :</b> ${code(String(totalCommands))}`;
  const sent = await deliverTelegramMenu({
    telegram: msg.telegram,
    chatId: msg.chat,
    html,
    markup,
    type: menuType,
    replyParams,
    headerCaption,
  });
  return { executed: true, metadata: sent };
}

export default [
  cmd(
    {
      name: "alive",
      react: "☀️",
      category: "system",
      platform: "TG",
      desc: "Bot will greet with message if it's alive.",
    },
    async (_bot, msg, { bot, user, isMod }) => {
      if (bot.sleep) {
        await global.db.delete({ id: "single_instance", key: "sleep", category: "SYSTEM" });
      }

      const lvl = await Leveling.init(msg.sender);
      const userRP = lvl.getRankByRP();
      const userEXP = lvl.getLevelByEXP();
      const title = Cg.BOT_NAME.toUpperCase().split("").join(" ");

      const panel = stylish_font(
        `┌ ✗ ⌈ INFO ⌋
│
├ USER DATA
│ ◦ LEVEL  : ${bot.leveling ? `${userEXP.level} • ${user.exp || 0} EXP` : "TURNED OFF"}
│ ◦ RANK  : ${bot.leveling ? userRP.rank + userRP.icon : "TURNED OFF"}
│ ◦ PREMIUM : ${bot.premium ? `${user.premium?.credits ?? Cg.DEFAULT_PREMIUM_CREDITS} CREDITS` : "TURNED OFF"}
│
├ BOT DATA
│ ◦ UPTIME  : ${func.secondsToDHMS(process.uptime())}
│ ◦ VERSION : v${Cg.VERSION}
│ ◦ COMMANDS : ${new Set(commands.values()).size}
└─────────────`,
        "font6",
      );

      let text = `${Cg.TG_THEME_EMOJI} <b>${esc(title)}</b> ${Cg.TG_THEME_EMOJI}\n\n` +
        `${i(bot.sleep ? dialogue("startup") : dialogue("running"))}\n\n` +
        `<pre>${esc(panel)}</pre>`;
      if (isMod && bot.premium) {
        text += `\n${quote("ℹ️ Mods got unlimited access of most of the premium commands!")}`;
      }
      return msg.reply(text, {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "📋 Menu", callback_data: "mn:open" }]],
        },
      });
    },
  ),

  cmd(
    {
      name: "menu",
      alias: ["h", "help", "panel", "catmenu", "listmenu"],
      category: "system",
      platform: "TG",
      desc: "Browse Telegram command categories interactively (or inspect a command via /menu <cmd>).",
    },
    async (_bot, msg, { args, prefix }) => {
      const pfx = prefix || Cg.BOT_PREFIX || "/";
      if (args[0]) {
        const selected = args[0].trim().toLowerCase();
        const { categories, names } = collectTelegramCategories();
        if (categories.has(selected)) {
          return await sendTgAllMenuCommand(msg, { args: [selected], prefix: pfx });
        }
        const matchedCmd = commands.get(selected);
        if (matchedCmd) {
          return { executed: true, metadata: await msg.html(formatTgCommandInfo(matchedCmd)) };
        }
        const similar = findSimilarCategories(selected, names);
        const lines = [`❌ ${b(`No command or category named '${selected}' exists.`)}`];
        const buttons = [];
        if (similar.length > 0) {
          lines.push("", `💡 ${i(`Did you mean category ${formatOr(similar)}?`)}`);
          buttons.push(
            similar.map((s) => ({
              text: `${CATEGORY_SYMBOLS[s] || "📦"} Open ${s.toUpperCase()}`,
              callback_data: `mn:cat:${s}`,
            })),
          );
        }
        buttons.push([{ text: "📋 Browse Categories", callback_data: "mn:open" }]);
        return {
          executed: false,
          metadata: await msg.reply(lines.join("\n"), {
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: buttons },
          }),
        };
      }

      const ui = await getTgUiSettings();
      const menuType = ui?.catmenu?.type === "image" ? "image" : "text";
      const view = buildTelegramCategoryMenuView(pfx);
      const sent = await deliverTelegramMenu({
        telegram: msg.telegram,
        chatId: msg.chat,
        html: view.text,
        markup: view.markup,
        type: menuType,
        replyParams: { reply_parameters: { message_id: Number(msg.id), allow_sending_without_reply: true } },
      });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "allmenu",
      alias: ["allcmds", "allcommands", "fullmenu"],
      react: "📜",
      category: "system",
      platform: "TG",
      usage: "[category]",
      desc: "Show all Telegram commands, or commands from a specific category.",
    },
    async (_bot, msg, { args, prefix }) => sendTgAllMenuCommand(msg, { args, prefix }),
  ),

  buildTgSetMenuCmd({
    name: "setcatmenu",
    uiKey: "catmenu",
    targetKey: "cat",
    defaultType: "text",
    label: "Category Menu",
  }),

  buildTgSetMenuCmd({
    name: "setallmenu",
    uiKey: "allmenu",
    targetKey: "all",
    defaultType: "image",
    label: "All Menu",
  }),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("mn:")) return;
    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);
    if (chatId === undefined) return answer();

    const settings = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
    const prefix = settings.singlePrefixSymbol || Cg.BOT_PREFIX || "/";
    const ui = await getTgUiSettings();

    if (data === "mn:open") {
      await answer("📂 Opening Categories...");
      const view = buildTelegramCategoryMenuView(prefix);
      const menuType = ui?.catmenu?.type === "image" ? "image" : "text";
      await deliverTelegramMenu({
        telegram: ctx.telegram,
        chatId,
        html: view.text,
        markup: view.markup,
        type: menuType,
        replyParams: cbReplyParams(ctx),
        summonerFrom: ctx.from,
      }).catch(() => {});
      return;
    }

    if (data === "mn:all") {
      await answer("📜 Loading All Commands...");
      const html = buildTelegramMenuHtml(prefix);
      const menuType = ui?.allmenu?.type === "text" ? "text" : "image";
      const markup = { inline_keyboard: [[{ text: "📂 Browse by Category", callback_data: "mn:open" }]] };
      await deliverTelegramMenu({
        telegram: ctx.telegram,
        chatId,
        html,
        markup,
        type: menuType,
        replyParams: cbReplyParams(ctx),
        headerCaption: `📃 <b>${esc(Cg.BOT_NAME)} — All Commands</b>`,
        summonerFrom: ctx.from,
      }).catch(() => {});
      return;
    }

    if (data.startsWith("mn:cat:")) {
      const cat = data.slice(7).trim().toLowerCase();
      const { categories } = collectTelegramCategories();
      if (!categories.has(cat)) {
        return answer("⚠️ Category no longer exists.", true);
      }
      const sym = CATEGORY_SYMBOLS[cat] || "📦";
      await answer(`${sym} ${cat.toUpperCase()}`);
      const html = buildTelegramSingleCategoryHtml(cat, categories.get(cat), prefix);
      const menuType = ui?.allmenu?.type === "text" ? "text" : "image";
      const markup = {
        inline_keyboard: [[
          { text: "⬅️ Categories", callback_data: "mn:open" },
          { text: "📚 All Commands", callback_data: "mn:all" },
        ]],
      };
      await deliverTelegramMenu({
        telegram: ctx.telegram,
        chatId,
        html,
        markup,
        type: menuType,
        replyParams: cbReplyParams(ctx),
        headerCaption: `${sym} <b>${esc(cat.toUpperCase())} COMMANDS</b> <i>(${categories.get(cat).length})</i>`,
        summonerFrom: ctx.from,
      }).catch(() => {});
      return;
    }

    if (data.startsWith("mn:set:")) {
      const parts = data.split(":");
      const targetKey = parts[2]; // "cat" | "all"
      const reqOwner = parts[3];
      const nextVal = parts[4]; // "text" | "image"
      const tapperId = String(ctx.from?.id ?? "");

      if (!reqOwner || tapperId !== reqOwner) {
        return answer("⛔ Open your own settings panel first.", false);
      }
      if (!(await isTgOwnerOrMod(tapperId))) {
        return answer("⛔ Only bot owners & mods can change menu display mode.", true);
      }
      if (!["cat", "all"].includes(targetKey) || !["text", "image"].includes(nextVal)) {
        return answer();
      }

      const uiKey = targetKey === "cat" ? "catmenu" : "allmenu";
      const defaultType = targetKey === "cat" ? "text" : "image";
      const label = targetKey === "cat" ? "Category Menu" : "All Menu";
      const current = ui?.[uiKey]?.type || defaultType;

      if (current === nextVal) {
        return answer("Already active!", false);
      }

      await global.db.create({
        category: "UI.TG",
        id: "single_instance",
        data: { [uiKey]: { type: nextVal } },
      });
      await answer(`🎨 ${label}: ${nextVal.toUpperCase()}`);

      if (msgId !== undefined) {
        const panel = buildTgSetMenuPanel({ targetKey, label, defaultType, current: nextVal, reqId: reqOwner });
        await ctx.telegram.editMessageText(chatId, msgId, undefined, panel.text, {
          parse_mode: "HTML",
          reply_markup: panel.markup,
        }).catch(() => {});
      }
    }
  }),
];
