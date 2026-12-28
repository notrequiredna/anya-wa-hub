import Cg from "../../config.js";
import { cmd, commands } from "#core/plugins.js";
import { resolveProMode, evaluateProModeHardware } from "#core/premium.js";
import { detectUpdateStrategy, fetchLatestReleaseInfo, triggerPlatformUpdate } from "#core/updater.js";
import { getSecbotPausedSummary, formatSecbotSettingNotice } from "#core/platform.js";
import {
  b, i, code, quote, esc, mention, link, displayName, getProfilePhotoUrl,
  resolveTargets, parseDuration, formatValidity,
  waToHtml, optionsHelp, ACTIVE_OPTIONS, INACTIVE_OPTIONS, sleep, withSummoner, cbReplyParams,
} from "#tg/utils.js";

/** Shared settings document of the Telegram bot (platform-scoped by the DB layer). */
const SYS = { category: "SYSTEM", id: "single_instance" };
const setSys = (data) => global.db.create({ ...SYS, data });
const delSys = (key) => global.db.delete({ ...SYS, key });
const secbotNoteHtml = (bot, featureName, isEnabled) => (bot?.worktype === "secbot" ? quote(`ℹ️ ${formatSecbotSettingNotice(featureName, isEnabled)}`) : "");
const ownerId = () => String(process.env.TELEGRAM_OWNER_ID || "");

function escapeVcardField(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .trim();
}

/**
 * Builds a standards-compliant vCard 3.0 payload (CRLF line endings, <= 2048 bytes)
 * for Telegram's native `sendContact` API.
 */
export function buildTelegramOwnerVcard({
  firstName = "Owner",
  lastName = "",
  fullName = "",
  phone = "",
  username = "",
  org = "PikaBotz",
  title = "Bot Owner",
  githubUrl = "https://github.com/PikaBotz",
} = {}) {
  const cleanFirst = escapeVcardField(firstName || fullName || "Owner");
  const cleanLast = escapeVcardField(lastName);
  const cleanFull = escapeVcardField(fullName || [firstName, lastName].filter(Boolean).join(" ") || "Owner");
  const cleanPhone = String(phone || "").replace(/[^\d+]/g, "");
  const cleanUser = String(username || "").replace(/^@/, "").trim();

  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `N:${cleanLast};${cleanFirst};;;`,
    `FN:${cleanFull}`,
    `ORG:${escapeVcardField(org)}`,
    `TITLE:${escapeVcardField(title)}`,
    ...(cleanPhone ? [`TEL;TYPE=CELL,VOICE:${cleanPhone}`] : []),
    ...(cleanUser ? [`X-SOCIALPROFILE;TYPE=telegram:https://t.me/${cleanUser}`] : []),
    ...(githubUrl ? [`URL:${githubUrl}`] : []),
    "END:VCARD",
  ];
  return lines.join("\r\n").slice(0, 2048);
}

/**
 * Builds contextual inline buttons for the Telegram `/mod` & `/owner` card.
 */
export function buildOwnerInlineKeyboard({
  username = "",
  id = "",
  githubUrl = "https://github.com/PikaBotz",
} = {}) {
  const cleanUser = String(username || "").replace(/^@/, "").trim();
  const cleanId = String(id || "").trim();
  const row = [];
  if (cleanUser) {
    row.push({ text: "💬 Message Owner", url: `https://t.me/${cleanUser}` });
  } else if (/^\d+$/.test(cleanId)) {
    row.push({ text: "👤 View Profile", url: `tg://user?id=${cleanId}` });
  }
  if (githubUrl) {
    row.push({ text: "🌐 GitHub", url: githubUrl });
  }
  return { inline_keyboard: row.length ? [row] : [] };
}

async function isTgOwnerOrMod(userId) {
  const owner = ownerId().replace(/^@/, "");
  if (owner && String(userId) === owner) return true;
  const bot = await global.db.get({ category: "SYSTEM.TG", id: "single_instance" });
  return Boolean(
    bot?.modlist?.some(
      (item) => String(item.id) === String(userId) && (!item.validity || item.validity >= Date.now()),
    ),
  );
}

function buildProModeTelegramView(bot, reqOwnerId, note = "") {
  const current = resolveProMode(bot);
  const hw = evaluateProModeHardware();
  const lines = [
    `⚡ ${b("PRO MODE (Telegram)")}`,
    "",
    `• ${b("Status :")} ${code(current ? "ON (pro⚡)" : "OFF (eco💧)")}`,
    `• ${b("Verdict :")} ${b(hw.badge)}`,
    "",
    quote(hw.reason),
  ];
  if (note) lines.push("", note);

  const markup = {
    inline_keyboard: [
      [
        { text: current ? "✅ Already ON" : "⚡ Turn ON", callback_data: `pm:${reqOwnerId}:on` },
        { text: !current ? "✅ Already OFF" : "💧 Turn OFF", callback_data: `pm:${reqOwnerId}:off` },
      ],
      [{ text: "🔄 Refresh Hardware", callback_data: `pm:${reqOwnerId}:ref` }],
    ],
  };

  return { text: lines.join("\n").trim(), markup, current, hw };
}

/**
 * Builds a simple on/off setting command (leveling, premium, cooldown, suggestcmd).
 */
const TOGGLE_META = new Map();

async function safeEditOwner(telegram, chatId, msgId, text, reply_markup) {
  try {
    await telegram.editMessageText(chatId, msgId, undefined, text, {
      parse_mode: "HTML",
      ...(reply_markup ? { reply_markup } : {}),
    });
  } catch (err) {
    const desc = err?.response?.description || err?.message || "";
    if (!/not modified|message to edit not found|message can't be edited/i.test(desc)) throw err;
  }
}

function buildTogglePanel(cfg, bot, reqId, note = "") {
  const active = Boolean(bot?.[cfg.key]);
  const title = `${cfg.meta.react || "⚙️"} ${b(cfg.meta.name.toUpperCase())}`;
  const lines = [
    title,
    "",
    `• ${b("Status :")} ${code(active ? "ON" : "OFF")}`,
    "",
    `${code("ON")}`,
    quote(cfg.helpOn),
    "",
    `${code("OFF")}`,
    quote(cfg.helpOff),
  ];
  if (cfg.secbotGuard && bot?.worktype === "secbot") {
    lines.push("", secbotNoteHtml(bot, cfg.meta.name, active));
  }
  if (note) lines.push("", note);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [[
        { text: active ? "✅ Already ON" : "⚡ Turn ON", callback_data: `own:${reqId}:tg:${cfg.key}:on` },
        { text: !active ? "✅ Already OFF" : "💧 Turn OFF", callback_data: `own:${reqId}:tg:${cfg.key}:off` },
      ]],
    },
  };
}

function buildChatbotPanel(bot, reqId, note = "") {
  const isOn = Boolean(bot?.chatbot);
  const engine = bot?.chatbot?.engine || "mistralanya";
  const type = bot?.chatbot?.type || "text";
  const lines = [
    `🤖 ${b("CHATBOT (Telegram)")}`,
    "",
    `• ${b("Status :")} ${code(isOn ? "ON" : "OFF")}`,
    `• ${b("Engine :")} ${code(engine)}`,
    `• ${b("Reply Type :")} ${code(type)}`,
    "",
    quote("Private-chat AI auto-replies. Gemini engines require /apikey --gemini <key>."),
  ];
  if (bot?.worktype === "secbot") {
    lines.push("", secbotNoteHtml(bot, "Chatbot", isOn));
  }
  if (note) lines.push("", note);

  const mark = (cond, label) => (cond ? `✅ ${label}` : label);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [
        [
          { text: isOn ? "✅ Already ON" : "⚡ Turn ON", callback_data: `own:${reqId}:cb:on` },
          { text: !isOn ? "✅ Already OFF" : "💧 Turn OFF", callback_data: `own:${reqId}:cb:off` },
        ],
        [
          { text: mark(isOn && engine === "gemini", "Gemini"), callback_data: `own:${reqId}:cb:gemini` },
          { text: mark(isOn && engine === "geminianya", "GeminiAnya"), callback_data: `own:${reqId}:cb:geminianya` },
        ],
        [
          { text: mark(isOn && engine === "mistral", "Mistral"), callback_data: `own:${reqId}:cb:mistral` },
          { text: mark(isOn && engine === "mistralanya", "MistralAnya"), callback_data: `own:${reqId}:cb:mistralanya` },
        ],
        [
          { text: mark(type === "text", "💬 Text"), callback_data: `own:${reqId}:cb:text` },
          { text: mark(type === "voicef", "🗣️ Female"), callback_data: `own:${reqId}:cb:voicef` },
          { text: mark(type === "voicem", "🗣️ Male"), callback_data: `own:${reqId}:cb:voicem` },
        ],
      ],
    },
  };
}

function buildPrefixPanel(bot, reqId, prefix = "/", note = "") {
  const mode = String(bot?.prefix || "multi").split("+")[0];
  const normalizedMode = mode === "single" ? "single" : "multi";
  const symbol = bot?.singlePrefixSymbol || Cg.BOT_PREFIX || "/";
  const lines = [
    `🧩 ${b("PREFIX SETTINGS")}`,
    "",
    `• ${b("Mode :")} ${code(normalizedMode.toUpperCase())}`,
    `• ${b("Symbol :")} ${code(symbol)}`,
    "",
    `${code("MULTI")} — Responds to any symbol prefix (default).`,
    `${code("SINGLE")} — Only responds to the set symbol.`,
    "",
    quote(`Change symbol with ${prefix}prefix --set #`),
  ];
  if (note) lines.push("", note);
  const m = (v, label) => (normalizedMode === v ? `✅ ${label}` : label);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [[
        { text: m("multi", "Multi"), callback_data: `own:${reqId}:px:multi` },
        { text: m("single", "Single"), callback_data: `own:${reqId}:px:single` },
      ]],
    },
  };
}

function buildReactCmdPanel(bot, reqId, prefix = "/", note = "") {
  const current = bot?.reactCmd || "off";
  const lines = [
    `❤️ ${b("COMMAND REACTIONS")}`,
    "",
    `• ${b("Current :")} ${code(current)}`,
    "",
    `${code("CMD")} — React with each command's own emoji.`,
    `${code("THEME")} — React to every command with ${esc(Cg.TG_THEME_EMOJI)}.`,
    `${code("OFF")} — Disable command reactions (default).`,
    "",
    quote(`Use a custom emoji with ${prefix}reactcmd --set 🦋`),
  ];
  if (note) lines.push("", note);
  const m = (v, label) => (current === v ? `✅ ${label}` : label);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [[
        { text: current === "off" ? "✅ Already OFF" : "💧 Turn OFF", callback_data: `own:${reqId}:rc:off` },
        { text: m("cmd", "🎯 Cmd"), callback_data: `own:${reqId}:rc:cmd` },
        { text: m("theme", `${Cg.TG_THEME_EMOJI} Theme`), callback_data: `own:${reqId}:rc:theme` },
      ]],
    },
  };
}

function buildWorktypePanel(bot, reqId, note = "") {
  const cur = bot?.worktype || "public";
  const lines = [
    `🌟 ${b("WORKTYPE MODE")}`,
    "",
    `• ${b("Current :")} ${code(cur.toUpperCase())}`,
    "",
    `${code("PUBLIC")} — Accessible by everyone.`,
    `${code("PRIVATE")} — Only Bot Owners and Co-owners.`,
    `${code("ONLYADMIN")} — Owners, Co-owners, and Group Admins.`,
    `${code("SECBOT")} — Hidden stealth mode (pauses auto-replies without deleting settings).`,
  ];
  if (note) lines.push("", note);
  const m = (v, label) => (cur === v ? `✅ ${label}` : label);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [
        [
          { text: m("public", "🌐 Public"), callback_data: `own:${reqId}:wt:public` },
          { text: m("private", "🔒 Private"), callback_data: `own:${reqId}:wt:private` },
        ],
        [
          { text: m("onlyadmin", "🛡️ OnlyAdmin"), callback_data: `own:${reqId}:wt:onlyadmin` },
          { text: m("secbot", "🗿 SecBot"), callback_data: `own:${reqId}:wt:secbot_ask` },
        ],
      ],
    },
  };
}

function buildGreetingPanel(kind, bot, reqId, note = "") {
  const current = bot?.[kind]?.type || "off";
  const title = kind === "welcome" ? "🎊 WELCOME MESSAGES" : "👋🏻 GOODBYE MESSAGES";
  const lines = [
    b(title),
    "",
    `• ${b("Current :")} ${code(current.toUpperCase())}`,
    "",
    `${code("IMAGE")} — Custom generated banner thumbnail (default).`,
    `${code("TEXT")} — Clean text message only.`,
    `${code("PFP")} — Member's profile picture.`,
    `${code("OFF")} — Disable ${kind} notifications.`,
  ];
  if (bot?.worktype === "secbot") {
    lines.push("", secbotNoteHtml(bot, kind[0].toUpperCase() + kind.slice(1), current !== "off"));
  }
  if (note) lines.push("", note);
  const m = (v, label) => (current === v ? `✅ ${label}` : label);
  return {
    text: lines.join("\n").trim(),
    markup: {
      inline_keyboard: [
        [
          { text: m("image", "🖼️ Image"), callback_data: `own:${reqId}:gr:${kind}:image` },
          { text: m("text", "📝 Text"), callback_data: `own:${reqId}:gr:${kind}:text` },
        ],
        [
          { text: m("pfp", "👤 PFP"), callback_data: `own:${reqId}:gr:${kind}:pfp` },
          { text: current === "off" ? "✅ Already OFF" : "💧 Turn OFF", callback_data: `own:${reqId}:gr:${kind}:off` },
        ],
      ],
    },
  };
}

function toggleCommand({ meta, key, helpOn, helpOff, secbotGuard = false, onEnable }) {
  const cfg = { meta, key, helpOn, helpOff, secbotGuard, onEnable };
  TOGGLE_META.set(key, cfg);
  return cmd(
    { ...meta, platform: "TG", category: "owner", rule: 1 },
    async (_bot, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase().replace(/^--/, "") || null;
      const inSecbot = secbotGuard && bot.worktype === "secbot";

      if (ACTIVE_OPTIONS.includes(option)) {
        if (bot[key]) {
          const extra = inSecbot ? `\n\n${secbotNoteHtml(bot, meta.name, true)}` : "";
          return { executed: false, metadata: await msg.html(`${b("Already Enabled!")}${extra}`) };
        }
        await setSys({ [key]: true });
        if (onEnable) await onEnable(msg, bot);
        const panel = buildTogglePanel(cfg, { ...bot, [key]: true }, msg.sender);
        return { executed: true, metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }) };
      }
      if (INACTIVE_OPTIONS.includes(option)) {
        if (!bot[key]) {
          const extra = inSecbot ? `\n\n${secbotNoteHtml(bot, meta.name, false)}` : "";
          return { executed: false, metadata: await msg.html(`${b("Already Deactivated!")}${extra}`) };
        }
        await setSys({ [key]: false });
        const panel = buildTogglePanel(cfg, { ...bot, [key]: false }, msg.sender);
        return { executed: true, metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }) };
      }
      const panel = buildTogglePanel(cfg, bot, msg.sender);
      return {
        executed: false,
        metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
      };
    },
  );
}

const ENGINES = ["gemini", "geminianya", "mistral", "mistralanya"];
const CHAT_TYPES = ["text", "voicef", "voicem"];


/* ───────────────────── whitelist / modlist helpers ───────────────────── */
let cachedBotId = null;
async function getBotId(telegram) {
  if (cachedBotId) return cachedBotId;
  try {
    cachedBotId = String((await telegram.getMe()).id);
  } catch {
    cachedBotId = "";
  }
  return cachedBotId;
}

const readList = async (key) => {
  const data = (await global.db.get(SYS)) || {};
  return Array.isArray(data[key]) ? data[key] : [];
};

async function writeList(key, list) {
  if (!list.length) return global.db.delete({ ...SYS, key });
  return global.db.create({ ...SYS, data: { [key]: list } });
}

const isExpired = (entry) => Boolean(entry.validity) && entry.validity - Date.now() <= 0;

async function nameOf(telegram, id) {
  try {
    return displayName(await telegram.getChat(id));
  } catch {
    return String(id);
  }
}

async function renderAccessList(telegram, label, list) {
  if (!list.length) return `${code(`The ${label} is empty.`)}`;
  const lines = [];
  for (const [index, entry] of list.entries()) {
    const name = await nameOf(telegram, entry.id);
    lines.push(
      `${b(`${index + 1}.`)} ${mention(entry.id, name)} ${code(entry.id)}\n    ${esc(formatValidity(entry.validity))}`,
    );
  }
  return `${b(`📜 ${label} (${list.length})`)}\n\n${lines.join("\n\n")}`;
}

async function grantAccess(key, targets, validity, byId) {
  const list = await readList(key);
  const added = [];
  const updated = [];
  for (const target of targets) {
    const entry = { id: target.id, timestamp: Date.now(), validity: validity || null, assigned_by: String(byId) };
    const at = list.findIndex((e) => String(e.id) === String(target.id));
    if (at >= 0) { list[at] = { ...list[at], ...entry }; updated.push(target); }
    else { list.push(entry); added.push(target); }
  }
  await writeList(key, list);
  return { added, updated };
}

function grantSummary({ added, updated }, label, validity) {
  const names = (arr) => arr.map((t) => mention(t.id, t.name)).join(", ");
  const parts = [];
  if (added.length) parts.push(`✅ ${b(`Added to ${label}:`)} ${names(added)}`);
  if (updated.length) parts.push(`🔄 ${b("Validity updated:")} ${names(updated)}`);
  parts.push(`${b("Validity")} : ${esc(formatValidity(validity))}`);
  return parts.join("\n");
}

function extractValidity(args) {
  const rest = [];
  let raw = null;
  for (let n = 0; n < args.length; n++) {
    const a = args[n];
    const eq = a.match(/^--?v(?:alidity)?=(.+)$/i);
    if (eq) { raw = eq[1]; continue; }
    if (/^--?v(?:alidity)?$/i.test(a)) { raw = args[++n] ?? ""; continue; }
    rest.push(a);
  }
  if (raw === null) return { validity: null, rest };
  if (/^(inf|unlimited|forever|0)$/i.test(raw)) return { validity: null, rest };
  const ms = parseDuration(raw);
  return { validity: ms ? Date.now() + ms : "invalid", rest };
}

async function filterAccessTargets(telegram, targets) {
  const botId = await getBotId(telegram);
  const owner = ownerId();
  const ok = [];
  const skipped = [];
  for (const t of targets) {
    if (t.id === botId || t.id === owner) skipped.push(t);
    else ok.push(t);
  }
  return { ok, skipped };
}

function buildListCommands({ key, label, names, extraAlias = {} }) {
  const grantCmd = cmd(
    {
      name: names.add,
      alias: extraAlias.add || [],
      react: "➕",
      rule: 1,
      category: "owner",
      platform: "TG",
      desc: `Add users to the ${label}.`,
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      const secNote = bot.worktype === "secbot" ? `\n\n${secbotNoteHtml(bot, label, true)}` : "";

      if (args.some((a) => /^--?list$/i.test(a))) {
        const list = await readList(key);
        const body = await renderAccessList(msg.telegram, label, list);
        return { executed: true, metadata: await msg.html(`${body}${list.length ? secNote : ""}`) };
      }

      const { validity, rest } = extractValidity(args);
      if (validity === "invalid") {
        return { executed: false, metadata: await msg.html(`${code("Invalid time!")} ${i("Use e.g. 12h, 1d, 7d or inf.")}`) };
      }

      const found = await resolveTargets(msg, rest);
      if (!found.length) {
        return {
          executed: false,
          metadata: await msg.html(
            `${b(`Reply to / mention / give the id of the user(s) to add to the ${label}.`)}\n\n` +
              optionsHelp([
                ["--v <time>", "Validity, e.g. 12h, 1d, 7d or inf (default: unlimited)."],
                ["--list", `Show the ${label}.`],
              ]) +
              `\n${i(`Example: ${prefix + command} --v 7d (reply to a user)`)}`,
          ),
        };
      }

      const { ok, skipped } = await filterAccessTargets(msg.telegram, found);
      if (!ok.length) {
        return { executed: false, metadata: await msg.html(code(`The bot and its owner can't be added to the ${label}.`)) };
      }

      const result = await grantAccess(key, ok, validity, msg.sender);
      return {
        executed: true,
        metadata: await msg.html(
          grantSummary(result, label, validity) +
            (skipped.length ? `\n${i("Skipped the bot/owner.")}` : ""),
        ),
      };
    },
  );

  const revokeCmd = cmd(
    {
      name: names.del,
      alias: extraAlias.del || [],
      react: "➖",
      rule: 1,
      category: "owner",
      platform: "TG",
      desc: `Remove users from the ${label}.`,
    },
    async (_bot, msg, { args, prefix, command }) => {
      const flags = args.map((a) => a.toLowerCase());
      const list = await readList(key);

      if (flags.includes("--ra")) {
        if (!list.length) return { executed: false, metadata: await msg.html(code(`The ${label} is already empty.`)) };
        await writeList(key, []);
        return { executed: true, metadata: await msg.html(`🗑 ${b(`Removed all ${list.length} entries from the ${label}.`)}`) };
      }
      if (flags.includes("--rae")) {
        const keep = list.filter((e) => !isExpired(e));
        const removed = list.length - keep.length;
        if (!removed) return { executed: false, metadata: await msg.html(code("No expired entries found.")) };
        await writeList(key, keep);
        return { executed: true, metadata: await msg.html(`🧹 ${b(`Removed ${removed} expired ${removed > 1 ? "entries" : "entry"}.`)}`) };
      }

      const targets = await resolveTargets(msg, args.filter((a) => !a.startsWith("--")));
      if (!targets.length) {
        return {
          executed: false,
          metadata: await msg.html(
            `${b(`Reply to / mention / give the id of the user(s) to remove from the ${label}.`)}\n\n` +
              optionsHelp([
                ["--RA", "Remove everyone."],
                ["--RAE", "Remove only expired entries."],
              ]) +
              `\n${i(`Example: ${prefix + command} 123456789`)}`,
          ),
        };
      }

      const removed = [];
      const missing = [];
      let next = list;
      for (const t of targets) {
        if (next.some((e) => String(e.id) === t.id)) { removed.push(t); next = next.filter((e) => String(e.id) !== t.id); }
        else missing.push(t);
      }
      if (removed.length) await writeList(key, next);
      const names_ = (arr) => arr.map((t) => mention(t.id, t.name)).join(", ");
      const out = [];
      if (removed.length) out.push(`✅ ${b("Removed:")} ${names_(removed)}`);
      if (missing.length) out.push(`❌ ${b("Not in the list:")} ${names_(missing)}`);
      return { executed: removed.length > 0, metadata: await msg.html(out.join("\n")) };
    },
  );

  const listCmd = cmd(
    {
      name: names.list,
      alias: extraAlias.list || [],
      react: "📜",
      rule: 1,
      category: "owner",
      platform: "TG",
      desc: `Show the ${label}.`,
    },
    async (_bot, msg) => {
      const list = await readList(key);
      return {
        executed: list.length > 0,
        metadata: await msg.reply(await renderAccessList(msg.telegram, label, list), {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `own:${msg.sender}:lst:${key}` }]],
          },
        }),
      };
    },
  );

  return [grantCmd, revokeCmd, listCmd];
}

export default [
  /* ───────────────────────────── apikey ───────────────────────────── */
  cmd(
    {
      name: "apikey",
      alias: ["setkey", "setapi"],
      react: "🔑",
      rule: 7,
      category: "owner",
      platform: "TG",
      desc: "Upload api-keys using this command.",
    },
    async (_bot, msg, { args }) => {
      const providers = {
        "--gemini": {
          dbKey: "gemini",
          validate: (key) => /^AIza[A-Za-z0-9_-]{35}$/.test(key),
          invalid: "Invalid Gemini API key! It must start with 'AIza' and be 39 characters long.",
        },
        "--mistral": {
          dbKey: "mistral",
          validate: (key) => /^[A-Za-z0-9]{32}$/.test(key),
          invalid: "Invalid Mistral API key format!",
        },
      };
      const option = args[0]?.toLowerCase();
      const provider = providers[option];

      if (!provider) {
        return {
          executed: false,
          metadata: await msg.html(
            optionsHelp([
              ["--gemini", "Upload Google Gemini API key."],
              ["--mistral", "Upload Mistral AI API key."],
            ]),
          ),
        };
      }
      const keyInput = args[1];
      if (!keyInput) return { executed: false, metadata: await msg.html(code("Where's the API key?")) };
      // Keys are secrets – remove the command message from the chat when possible.
      msg.delete().catch(() => {});
      if (!provider.validate(keyInput)) return { executed: false, metadata: await msg.html(code(provider.invalid)) };

      const current = (await global.db.get({ category: "APIKEYS", id: "single_instance" })) || {};
      if (current[provider.dbKey] === keyInput) {
        return { executed: false, metadata: await msg.html(code("This key is already in use!")) };
      }
      await global.db.create({
        id: "single_instance",
        category: "APIKEYS",
        data: { ...current, [provider.dbKey]: keyInput },
      });
      return {
        executed: true,
        metadata: await msg.html(
          `🔑 ${b(current[provider.dbKey] ? "Replaced" : "Saved new")} ${code(provider.dbKey)} ${b("API key successfully!")}\n` +
            i("Your message containing the key was deleted for safety."),
          { quoted: false },
        ),
      };
    },
  ),

  /* ───────────────────────────── reboot ───────────────────────────── */
  cmd(
    {
      name: "reboot",
      alias: ["restart", "reload"],
      react: "💻",
      rule: 1,
      category: "owner",
      platform: "TG",
      desc: "Restart this bot remotely.",
    },
    async (_bot, msg) => {
      await msg.html(code("Restarting..."));
      if (typeof process.send !== "function") {
        return { executed: false, metadata: await msg.html(i("⚠️ Not running under the cluster manager, cannot restart.")) };
      }
      // The WhatsApp server ignores `tg:` args; the Telegram server announces the restart there.
      await global.db?.flush?.({ force: true, reason: "tg-reboot" }).catch(() => {});
      process.send(["reset", ownerId() === msg.chat ? "" : `tg:${msg.chat}`]);
      return { executed: true };
    },
  ),

  /* ───────────────────────────── update ───────────────────────────── */
  cmd(
    {
      name: "update",
      alias: ["upgrade", "pull"],
      react: "✨",
      rule: 1,
      category: "owner",
      platform: "TG",
      desc: "Check for and apply the latest bot updates.",
    },
    async (_bot, msg, { args, prefix }) => {
      const confirming = args.some((a) => /^(--confirm|--confirmedtoupdate|update)$/i.test(a));
      if (confirming) {
        const res = await triggerPlatformUpdate({ platform: "TG", reason: "tg-update" });
        await msg.html(
          res.ok
            ? `${b(`✨ Update Initiated (${res.host})`)}\n\n${i(res.message)}`
            : `${b(`⚠️ Update Not Started (${res.host})`)}\n\n${i(res.message)}`,
        );
        return { executed: res.ok };
      }

      const [latestInfo, plan] = await Promise.all([
        fetchLatestReleaseInfo(),
        Promise.resolve(detectUpdateStrategy()),
      ]);
      const latest = latestInfo.version || "Unknown";

      const lines = [
        Cg.VERSION !== latest && latest !== "Unknown"
          ? b("🔥 A new update is available!")
          : b(`✅ Up to date (v${Cg.VERSION})`),
        "",
        `• ${b("Current :")} ${code(`v${Cg.VERSION}`)}`,
        ...(Cg.VERSION !== latest && latest !== "Unknown" ? [`• ${b("Latest :")} ${code(`v${latest}`)}`] : []),
        `• ${b("Host :")} ${code(plan.host)}`,
        `• ${b("Mode :")} ${i(plan.label)}`,
      ];
      if (plan.hint) lines.push("", quote(plan.hint));
      lines.push("", `Tap below or run ${code(`${prefix}update --confirm`)} to proceed.`);

      return {
        executed: false,
        metadata: await msg.reply(lines.join("\n"), {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[{ text: "✅ Confirm Update", callback_data: `own:${msg.sender}:upd:go` }]],
          },
        }),
      };
    },
  ),

  /* ───────────────────── chatbot (WA & TG: chatbot, alias: chatgpt) ───────────────────── */
  cmd(
    {
      name: "chatbot",
      alias: ["chatgpt"],
      react: "🤖",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "Enable to talk to ai bots.",
    },
    async (_bot, msg, { args, bot, prefix }) => {
      const option = args[0]?.toLowerCase().replace(/^--/, "") || null;
      const currentType = bot.chatbot?.type || "text";
      const currentEngine = bot.chatbot?.engine || "mistralanya";
      const keys = (await global.db.get({ category: "APIKEYS", id: "single_instance" })) || {};
      const needsKey = (engine) => ["gemini", "geminianya"].includes(engine) && !keys.gemini;
      const missingKey = (engine) =>
        msg.html(`⚠️ ${i(`Gemini API key is missing. Configure it first with /apikey --gemini <key> (engine: ${engine}).`)}`);
      const secSuffix = (enabled) => (bot.worktype === "secbot" ? `\n\n${secbotNoteHtml(bot, "Chatbot", enabled)}` : "");

      if (ACTIVE_OPTIONS.includes(option)) {
        if (needsKey(currentEngine)) return { executed: false, metadata: await missingKey(currentEngine) };
        if (bot.chatbot) return { executed: false, metadata: await msg.html(`${b("Chatbot is already activated.")} ${i(`(model: ${currentEngine})`)}${secSuffix(true)}`) };
        await setSys({ chatbot: { engine: "mistralanya", type: currentType } });
        return { executed: true, metadata: await msg.html(`${waToHtml(Cg.RESPONSE.success)}${secSuffix(true)}`) };
      }
      if (INACTIVE_OPTIONS.includes(option)) {
        if (!bot.chatbot) return { executed: false, metadata: await msg.html(`${b("Chatbot is already disabled.")}${secSuffix(false)}`) };
        await delSys("chatbot");
        return { executed: true, metadata: await msg.html(`${waToHtml(Cg.RESPONSE.success)}${secSuffix(false)}`) };
      }
      if (ENGINES.includes(option)) {
        if (needsKey(option)) return { executed: false, metadata: await missingKey(option) };
        if (bot.chatbot?.engine === option) return { executed: false, metadata: await msg.html(`Model ${b(option)} is already activated.${secSuffix(true)}`) };
        await setSys({ chatbot: { engine: option, type: currentType } });
        return { executed: true, metadata: await msg.html(`✅ ${b("Chatbot model set to")} ${code(option)}${bot.chatbot ? "" : i("\nTurned on as well.")}${secSuffix(true)}`) };
      }
      if (CHAT_TYPES.includes(option)) {
        if (bot.chatbot?.type === option) return { executed: false, metadata: await msg.html(`Reply type ${b(option)} is already activated.${secSuffix(Boolean(bot.chatbot))}`) };
        await setSys({ chatbot: { engine: currentEngine, type: option } });
        return { executed: true, metadata: await msg.html(`✅ ${b("Reply type set to")} ${code(option)}${secSuffix(true)}`) };
      }

      const panel = buildChatbotPanel(bot, msg.sender);
      return {
        executed: false,
        metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
      };
    },
  ),

  /* ───────────────────── simple on/off settings ───────────────────── */
  toggleCommand({
    meta: { name: "leveling", react: "📈", desc: "Enable leveling system, ranks, exp system in the bot." },
    key: "leveling",
    helpOn: "Enable leveling, ranks and exp system. (default)",
    helpOff: "Disable leveling system.",
  }),
  toggleCommand({
    meta: { name: "premium", react: "🌟", desc: "Limited access only of premium commands to the users." },
    key: "premium",
    helpOn: `Users can use premium commands only ${Cg.DEFAULT_PREMIUM_CREDITS} times in every ${Cg.PREMIUM_RESET_TIME} hours. (default)`,
    helpOff: "No limit even in premium commands.",
  }),
  cmd(
    {
      name: "promode",
      alias: ["pro", "pro-mode"],
      react: "⚡",
      category: "owner",
      platform: "TG",
      rule: 1,
      desc: "Enable or disable Pro Mode independently for Telegram (with hardware suitability check).",
    },
    async (_bot, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase()?.replace(/^--/, "") || null;
      const current = resolveProMode(bot);
      const hw = evaluateProModeHardware();

      if (ACTIVE_OPTIONS.includes(option)) {
        if (current) return { executed: false, metadata: await msg.html(b("Already Enabled!")) };
        await setSys({ proMode: true, proModeManualOff: false, proModeAutoDisabled: false });
        const nextBot = { ...bot, proMode: true, proModeManualOff: false, proModeAutoDisabled: false };
        const warnNote = !hw.suitable
          ? `⚠️ ${b("Hardware Warning:")} ${esc(hw.badge)}`
          : "";
        const view = buildProModeTelegramView(nextBot, msg.sender, warnNote);
        return {
          executed: true,
          metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }),
        };
      }

      if (INACTIVE_OPTIONS.includes(option)) {
        if (!current) return { executed: false, metadata: await msg.html(b("Already Deactivated!")) };
        await setSys({ proMode: false, proModeManualOff: true, proModeAutoDisabled: false });
        const nextBot = { ...bot, proMode: false, proModeManualOff: true, proModeAutoDisabled: false };
        const view = buildProModeTelegramView(nextBot, msg.sender);
        return {
          executed: true,
          metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }),
        };
      }

      const view = buildProModeTelegramView(bot, msg.sender);
      return {
        executed: false,
        metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }),
      };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("pm:")) return;

    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    const allowed = await isTgOwnerOrMod(tapperId);
    if (!allowed) {
      return answer("⛔ Only bot owners & mods can change Pro Mode.", true);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    if (data === "pm:open") {
      await answer("⚡ Opening Pro Mode...");
      const currentBot = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
      const view = buildProModeTelegramView(currentBot, tapperId);
      await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, view.text), {
        parse_mode: "HTML",
        reply_markup: view.markup,
        ...cbReplyParams(ctx),
      }).catch(() => {});
      return;
    }

    const parts = data.split(":");
    const reqOwner = parts[1];
    const action = parts[2];

    if (!reqOwner || tapperId !== reqOwner) {
      return answer("⛔ Open your own /promode panel.", false);
    }

    const currentBot = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
    const current = resolveProMode(currentBot);
    const hw = evaluateProModeHardware();
    let note = "";
    let nextBot = currentBot;

    if (action === "on") {
      if (current) {
        await answer("Already ON!", false);
      } else {
        await setSys({ proMode: true, proModeManualOff: false, proModeAutoDisabled: false });
        nextBot = { ...currentBot, proMode: true, proModeManualOff: false, proModeAutoDisabled: false };
        if (!hw.suitable) {
          await answer("⚠️ Enabled, but < 1 GB RAM is NOT suitable for Pro Mode!", true);
          note = `⚠️ ${b("Enabled with warning:")} ${esc(hw.badge)}`;
        } else {
          await answer("⚡ Pro Mode enabled!", false);
        }
      }
    } else if (action === "off") {
      if (!current) {
        await answer("Already OFF!", false);
      } else {
        await setSys({ proMode: false, proModeManualOff: true, proModeAutoDisabled: false });
        nextBot = { ...currentBot, proMode: false, proModeManualOff: true, proModeAutoDisabled: false };
        await answer("💧 Pro Mode disabled!", false);
      }
    } else if (action === "ref") {
      await answer("🔄 Hardware refreshed", false);
    } else {
      return answer();
    }

    const view = buildProModeTelegramView(nextBot, reqOwner, note);
    try {
      await ctx.telegram.editMessageText(chatId, msgId, undefined, view.text, {
        parse_mode: "HTML",
        reply_markup: view.markup,
      });
    } catch (err) {
      const desc = err?.response?.description || err?.message || "";
      if (!/not modified|message to edit not found|message can't be edited/i.test(desc)) throw err;
    }
  }),

  toggleCommand({
    meta: { name: "cooldown", react: "⏱️", desc: "Cooldown rest timer after every command usage." },
    key: "cooldown",
    helpOn: "Users have to wait to re-use any command individually. (default)",
    helpOff: "No wait/cooldown for any command.",
  }),
  toggleCommand({
    meta: {
      name: "suggestcmd",
      alias: ["similarcmd", "showsimilar"],
      react: "🍒",
      desc: "Show similar commands when a user types a wrong command name.",
    },
    key: "showSimilar",
    secbotGuard: true,
    helpOn: "If you type a wrong command name, bot will suggest similar commands. (default)",
    helpOff: "Bot will not suggest anything for a wrong command.",
  }),

  /* ───────────────────────────── mod ───────────────────────────── */
  cmd(
    {
      name: "mod",
      alias: ["owner"],
      react: "👤",
      category: "system",
      platform: "TG",
      desc: "Get bot's owner contact card or live profile card.",
    },
    async (_bot, msg) => {
      const id = ownerId().replace(/^@/, "").trim();
      let firstName = Cg.OWNER_NAME || "Owner";
      let lastName = "";
      let fullName = firstName;
      let username = "";
      let bio = "";

      if (id) {
        try {
          const chat = await msg.telegram.getChat(id);
          firstName = chat.first_name || chat.username || firstName;
          lastName = chat.last_name || "";
          fullName = [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || fullName;
          username = chat.username || "";
          bio = String(chat.bio || "").trim();
        } catch {
          /* owner hasn't interacted with the bot yet – fall back to configured name */
        }
      }

      const replyMarkup = buildOwnerInlineKeyboard({ username, id });
      const rawPhone = String(process.env.TELEGRAM_OWNER_PHONE || "").trim();
      const cleanPhone = rawPhone.replace(/[^\d+]/g, "");

      // Mode A: Native Telegram Contact Card + vCard when TELEGRAM_OWNER_PHONE is explicitly configured
      if (cleanPhone.replace(/^\+/, "").length >= 7) {
        const vcard = buildTelegramOwnerVcard({
          firstName,
          lastName,
          fullName,
          phone: cleanPhone,
          username,
        });
        try {
          const contactMsg = await msg.telegram.sendContact(msg.chat, cleanPhone, firstName, {
            ...(lastName ? { last_name: lastName } : {}),
            vcard,
            reply_parameters: {
              message_id: Number(msg.id),
              allow_sending_without_reply: true,
            },
            reply_markup: replyMarkup,
          });
          return { executed: true, metadata: contactMsg };
        } catch (err) {
          global.logIt?.warn?.(`Telegram sendContact failed; falling back to profile card: ${err?.message || err}`, { label: "[TG]" });
        }
      }

      // Mode B (Default / Privacy-Safe): Live Profile Photo Card with Message Owner button
      const lines = [
        `👤 ${b("BOT OWNER")}`,
        "",
        `• ${b("Name :")} ${id ? mention(id, fullName) : esc(fullName)}`,
        ...(username ? [`• ${b("Username :")} @${esc(username)}`] : []),
        ...(id ? [`• ${b("ID :")} ${code(id)}`] : []),
        `• ${b("Org :")} PikaBotz`,
        `• ${b("GitHub :")} ${link("github.com/PikaBotz", "https://github.com/PikaBotz")}`,
      ];
      if (bio) {
        lines.push("", quote(bio.slice(0, 220)));
      }
      const caption = lines.join("\n");

      let photoUrl = null;
      if (id && /^\d+$/.test(id)) {
        try {
          photoUrl = await Promise.race([
            getProfilePhotoUrl(msg.telegram, Number(id)),
            new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
        } catch {
          photoUrl = null;
        }
      }

      if (photoUrl) {
        try {
          const sentPhoto = await msg.reply({
            photo: photoUrl,
            caption,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          });
          return { executed: true, metadata: sentPhoto };
        } catch {
          /* photo upload failed or privacy restricted – fall through to clean HTML card */
        }
      }

      return {
        executed: true,
        metadata: await msg.reply(caption, {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: replyMarkup,
        }),
      };
    },
  ),

  /* ───────────────────── blockcmdlist / blockcmd / unblockcmd ───────────────────── */
  cmd(
    {
      name: "blockcmdlist",
      alias: ["listblockcmd", "listblockcommand", "blockcommandlist", "listblockcommands", "blockcommandslist", "listblockcmds", "blockcmdslist"],
      react: "🧾",
      category: "owner",
      platform: "TG",
      desc: "List of public usage blocked commands.",
    },
    async (_bot, msg, { bot }) => {
      const list = bot.blockCmds || [];
      if (!list.length) return { executed: false, metadata: await msg.html(code("There's no command blocked.")) };
      return {
        executed: true,
        metadata: await msg.reply(
          `${b(`🧾 ${list.length} ${list.length > 1 ? "commands are" : "command is"} blocked!`)}\n\n` +
            list.map((item, n) => `${n + 1}. ${code(item)}`).join("\n") +
            `\n\n${i(Cg.FOOTER)}`,
          {
            parse_mode: "HTML",
            reply_markup: {
              inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `own:${msg.sender}:lst:blockCmds` }]],
            },
          },
        ),
      };
    },
  ),

  cmd(
    {
      name: "blockcmd",
      alias: ["blockcommand", "blockcommands", "blockcmds"],
      react: "✋🏻",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "No one except the owners will be able to use banned commands.",
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      if (!args.length) {
        return { executed: false, metadata: await msg.html(`${code("Enter some commands to block.")}\n\n${i(`Example: ${prefix + command} ping sticker attp ...`)}`) };
      }
      const blocked = [], already = [], missing = [], reserved = [];
      const reservedCmds = ["menu", "allmenu", "ping"];
      const update = [];
      for (const arg of args) {
        const name = arg.toLowerCase().replace(/^\//, "");
        const found = commands.get(name);
        if (!found) { missing.push(name); continue; }
        if (reservedCmds.includes(found.name)) { reserved.push(name); continue; }
        if (bot.blockCmds?.includes(found.name)) already.push(name);
        else { update.push(found.name); blocked.push(name); }
      }
      if (update.length) await setSys({ blockCmds: [...new Set([...update, ...(bot.blockCmds || [])])] });
      const section = (title, arr) => (arr.length ? `${b(title)}\n<blockquote>${arr.map((c, n) => `${n + 1}. ${esc(c)}`).join("\n")}</blockquote>` : null);
      const out = [
        section("✅ Blocked", blocked),
        section("☑️ Already Blocked", already),
        section("❌ Don't exist", missing),
        section("📌 Reserved commands can't be blocked", reserved),
      ].filter(Boolean);
      return { executed: blocked.length > 0, metadata: await msg.html(out.join("\n\n")) };
    },
  ),

  cmd(
    {
      name: "unblockcmd",
      alias: ["unblockcommand", "unblockcommands", "unblockcmds"],
      react: "💓",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "Unblock the public usage blocked commands.",
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      if (!args.length) {
        return { executed: false, metadata: await msg.html(`${code("Enter blocked commands to unblock.")}\n\n${i(`Example: ${prefix + command} ping sticker attp ...`)}\n${i(`See blocked cmds using ${prefix}blockcmdlist`)}`) };
      }
      const unblocked = [], already = [], missing = [], update = [];
      for (const arg of args) {
        const name = arg.toLowerCase().replace(/^\//, "");
        const found = commands.get(name);
        if (!found) { missing.push(name); continue; }
        if (!bot.blockCmds?.includes(found.name)) already.push(name);
        else { update.push(found.name); unblocked.push(name); }
      }
      if (update.length) {
        const rest = (bot.blockCmds || []).filter((c) => !update.includes(c));
        if (!rest.length) await delSys("blockCmds");
        else await setSys({ blockCmds: rest });
      }
      const section = (title, arr) => (arr.length ? `${b(title)}\n<blockquote>${arr.map((c, n) => `${n + 1}. ${esc(c)}`).join("\n")}</blockquote>` : null);
      const out = [
        section("✅ Unblocked", unblocked),
        section("☑️ Already Unblocked", already),
        section("❌ Don't exist", missing),
      ].filter(Boolean);
      return { executed: unblocked.length > 0, metadata: await msg.html(out.join("\n\n")) };
    },
  ),

  /* ───────────────────────────── reactcmd ───────────────────────────── */
  cmd(
    {
      name: "reactcmd",
      alias: ["cmdreact"],
      react: "❤️",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "Change how the bot reacts to commands.",
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      const current = bot.reactCmd || "off";
      const wasOff = current === "off";
      const done = async (value, label) => {
        await setSys({ reactCmd: value });
        return {
          executed: true,
          metadata: wasOff ? await msg.wa(Cg.RESPONSE.success) : await msg.html(`${code(`Changed settings to ReactCmd : '${label}'`)}`),
        };
      };
      const same = async (text) => ({ executed: false, metadata: await msg.html(code(text)) });

      if (option === "on") return !wasOff ? same(`Already On and set as : '${current}'`) : done("cmd", "cmd");
      if (option === "off") return wasOff ? same("Already Off!") : done("off", "off");
      if (option === "--cmd") return current === "cmd" ? same("Already set as : 'cmd'") : done("cmd", "cmd");
      if (option === "--theme") return current === "theme" ? same("Already set as : 'theme'") : done("theme", "theme");
      if (option === "--set") {
        const emoji = args[1];
        if (!emoji) {
          const isEmoji = !["off", "cmd", "theme"].includes(current);
          return { executed: false, metadata: await msg.html(`${code(`Example : ${prefix + command} --set 🦋`)}${isEmoji ? `\n${i(`Current emoji : ${current}`)}` : ""}`) };
        }
        if (!/\p{Extended_Pictographic}/u.test(emoji)) return same(`Hmm... "${emoji}" is not looking like an emoji.`);
        return done(emoji, emoji);
      }
      const panel = buildReactCmdPanel(bot, msg.sender, prefix);
      return {
        executed: false,
        metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
      };
    },
  ),

  /* ───────────────────────────── prefix ───────────────────────────── */
  cmd(
    {
      name: "prefix",
      react: "🧩",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "Set/change prefix symbols and settings.",
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      const mode = String(bot.prefix || "multi").split("+")[0] === "single" ? "single" : "multi";
      const symbol = bot.singlePrefixSymbol || Cg.BOT_PREFIX || "/";

      if (["multi", "single"].includes(option)) {
        if (mode === option) return { executed: false, metadata: await msg.html(code(`Already using ${option[0].toUpperCase() + option.slice(1)} Prefix Mode.`)) };
        await setSys({ prefix: option });
        return { executed: true, metadata: await msg.wa(Cg.RESPONSE.success) };
      }

      if (option === "--set") {
        const next = args[1];
        if (!next) return { executed: false, metadata: await msg.html(`${code(`Example : ${prefix + command} --set #`)}\n${i(`Current prefix : "${symbol}"`)}`) };
        if (next.includes("@") || !/^[^\w\d\s]$/u.test(next)) return { executed: false, metadata: await msg.html(code(`"${next}" is not a valid prefix to set.`)) };
        if (next === symbol) return { executed: false, metadata: await msg.html(code("This prefix is already in use.")) };
        // NOTE: deliberately NOT touching process.env.BOT_PREFIX – that would change the WhatsApp prefix too.
        await setSys({ singlePrefixSymbol: next });
        return { executed: true, metadata: await msg.html(`${Cg.RESPONSE.success ? waToHtml(Cg.RESPONSE.success) : "✅"}\n${i(`ℹ️ Symbol changed to '${next}'. Only strictly enforced in 'single' mode. Telegram's native "/" always works.`)}`) };
      }

      const panel = buildPrefixPanel(bot, msg.sender, prefix);
      return {
        executed: false,
        metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
      };
    },
  ),

  /* ───────────────────────────── worktype ───────────────────────────── */
  cmd(
    {
      name: "worktype",
      react: "🌟",
      category: "owner",
      rule: 1,
      platform: "TG",
      desc: "Set the bot's operational mode (Public, Private, OnlyAdmin, SecBot).",
    },
    async (_bot, msg, { args, bot, prefix, command }) => {
      const modes = {
        public: { desc: "Accessible by everyone." },
        private: { aliases: ["self"], desc: "Only listens to Bot Owners and Co-owners." },
        onlyadmin: { aliases: ["onlyadmins"], desc: "Accessible by Owners, Co-owners, and Group Admins." },
        secbot: { desc: "Hidden mode. Force disables features. (⚠️ Main Owner only)" },
      };
      const input = args[0]?.toLowerCase();
      const target = Object.keys(modes).find((k) => k === input || modes[k].aliases?.includes(input));

      if (!target) {
        const panel = buildWorktypePanel(bot, msg.sender);
        return {
          executed: false,
          metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
        };
      }
      if (bot.worktype === target) return { executed: false, metadata: await msg.html(`${b(target.toUpperCase())} mode is already enabled!`) };

      if (target === "secbot") {
        if (!args.map((a) => a.toLowerCase()).includes("--confirm")) {
          return {
            executed: false,
            metadata: await msg.reply(
              `${b("🗿 Confirmation Needed!")}\n\n${quote("Switching to SecBot mode will pause auto-reply & access-list features (chatbot, suggestcmd, welcome/goodbye, whitelist, modlist, etc.). Your settings stay safely saved in the database and will auto-resume when you leave SecBot mode.")}\n\n${i(`Tap below or run ${prefix + command} secbot --confirm to proceed.`)}`,
              {
                parse_mode: "HTML",
                reply_markup: {
                  inline_keyboard: [[{ text: "⚠️ Confirm SecBot", callback_data: `own:${msg.sender}:wt:secbot_go` }]],
                },
              },
            ),
          };
        }
        const summary = await summarizeSecbotState(bot);
        await setSys({ worktype: "secbot" });
        const pauseLine = summary.systemNames.length
          ? `\n\n${quote(`⏸️ Paused (saved in DB): ${summary.systemNames.join(", ")}. They will auto-resume when you switch out of SecBot mode.`)}`
          : "";
        return {
          executed: true,
          metadata: await msg.html(`✅ ${b("Switched to SECBOT mode.")}${pauseLine}`),
        };
      }

      const wasSecbot = bot.worktype === "secbot";
      await setSys({ worktype: target });
      let resumeLine = "";
      if (wasSecbot) {
        const summary = await summarizeSecbotState(bot);
        if (summary.systemNames.length) {
          resumeLine = `\n\n${quote(`♻️ Auto-resumed preserved settings: ${summary.systemNames.join(", ")}.`)}`;
        }
      }
      return { executed: true, metadata: await msg.html(`✅ ${b(`Switched to ${target.toUpperCase()} mode.`)}${resumeLine}`) };
    },
  ),

  /* ───────────────────────────── welcome / goodbye ───────────────────────────── */
  ...["welcome", "goodbye"].map((kind) =>
    cmd(
      {
        name: kind,
        react: kind === "welcome" ? "🎊" : "👋🏻",
        rule: 1,
        category: "owner",
        platform: "TG",
        desc:
          kind === "welcome"
            ? "Notify with a message whenever someone joins a group."
            : "Notify with a message whenever someone leaves a group.",
      },
      async (_bot, msg, { args, bot }) => {
        const option = args[0]?.toLowerCase().replace(/^--/, "") || null;
        const current = bot[kind]?.type || null;
        const capKind = kind[0].toUpperCase() + kind.slice(1);
        const secSuffix = (enabled) => (bot.worktype === "secbot" ? `\n\n${secbotNoteHtml(bot, capKind, enabled)}` : "");

        if (ACTIVE_OPTIONS.includes(option)) {
          if (current) return { executed: false, metadata: await msg.html(`${b(`${capKind} messages are already Enabled!`)} ${i(`(type: ${current})`)}${secSuffix(true)}`) };
          await setSys({ [kind]: { type: "image" } });
          return { executed: true, metadata: await msg.html(`${waToHtml(Cg.RESPONSE.success)}${secSuffix(true)}`) };
        }
        if (INACTIVE_OPTIONS.includes(option)) {
          if (!current) return { executed: false, metadata: await msg.html(`${b("Already Disabled!")}${secSuffix(false)}`) };
          await delSys(kind);
          return { executed: true, metadata: await msg.html(`${waToHtml(Cg.RESPONSE.success)}${secSuffix(false)}`) };
        }
        if (["text", "image", "pfp"].includes(option)) {
          if (current === option) return { executed: false, metadata: await msg.html(`Desired change is already in action! ${i(`(${kind} type : ${option})`)}${secSuffix(true)}`) };
          await setSys({ [kind]: { type: option } });
          const labels = { text: "text only", image: "custom thumbnail", pfp: "profile picture" };
          return {
            executed: true,
            metadata: current
              ? await msg.html(`✅ ${b(`Now ${kind} messages will use`)} ${b(labels[option])}${b("!")}${secSuffix(true)}`)
              : await msg.html(`${waToHtml(Cg.RESPONSE.success)}${secSuffix(true)}`),
          };
        }
        const panel = buildGreetingPanel(kind, bot, msg.sender);
        return {
          executed: false,
          metadata: await msg.reply(panel.text, { parse_mode: "HTML", reply_markup: panel.markup }),
        };
      },
    ),
  ),
  /* ───────────────────── whitelist / modlist ───────────────────── */
  ...buildListCommands({
    key: "whitelist",
    label: "whitelist",
    names: { add: "whitelist", del: "delwhitelist", list: "whitelistview" },
    extraAlias: {
      add: ["wlist"],
      del: ["delwlist", "removewhitelist", "unwhitelist"],
      list: ["wlistview", "listwhitelist"],
    },
  }),
  ...buildListCommands({
    key: "modlist",
    label: "moderator list",
    names: { add: "addmod", del: "delmod", list: "modlist" },
    extraAlias: {
      add: ["amod", "addmoderator", "addsudo"],
      del: ["removemod", "deletemod", "dmod", "removesudo", "deletesudo", "dsudo"],
      list: ["mods", "moderators", "sudo", "sudos"],
    },
  }),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("own:")) return;

    const parts = data.split(":");
    const reqOwner = parts[1];
    const domain = parts[2];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (!reqOwner || tapperId !== reqOwner) {
      return answer("⛔ Open your own settings panel first.", false);
    }

    const allowed = await isTgOwnerOrMod(tapperId);
    if (!allowed) {
      return answer("⛔ Only bot owners & mods can change bot settings.", true);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    const currentBot = (await global.db.get(SYS)) || {};
    const prefix = currentBot.singlePrefixSymbol || Cg.BOT_PREFIX || "/";

    if (domain === "upd" && parts[3] === "go") {
      await answer("✨ Starting update...");
      const res = await triggerPlatformUpdate({ platform: "TG", reason: "tg-update" });
      await safeEditOwner(
        ctx.telegram,
        chatId,
        msgId,
        res.ok
          ? `${b(`✨ Update Initiated (${res.host})`)}\n\n${i(res.message)}`
          : `${b(`⚠️ Update Not Started (${res.host})`)}\n\n${i(res.message)}`,
        { inline_keyboard: [] },
      );
      return;
    }

    if (domain === "tg") {
      const key = parts[3];
      const action = parts[4];
      const cfg = TOGGLE_META.get(key);
      if (!cfg) return answer();
      const pausedInSecbot = cfg.secbotGuard && currentBot.worktype === "secbot";
      if (action === "on") {
        if (currentBot[key]) return answer(pausedInSecbot ? "Already ON in DB (paused in SecBot)" : "Already ON!", false);
        await setSys({ [key]: true });
        await answer(pausedInSecbot ? `✅ Saved ON (paused until SecBot ends)` : `✅ ${cfg.meta.name} enabled!`);
        const p = buildTogglePanel(cfg, { ...currentBot, [key]: true }, reqOwner);
        await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      } else if (action === "off") {
        if (!currentBot[key]) return answer("Already OFF!", false);
        await setSys({ [key]: false });
        await answer(pausedInSecbot ? `💧 Saved OFF (will stay OFF after SecBot)` : `💧 ${cfg.meta.name} disabled!`);
        const p = buildTogglePanel(cfg, { ...currentBot, [key]: false }, reqOwner);
        await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      }
      return;
    }

    if (domain === "cb") {
      const act = parts[3];
      const currentType = currentBot.chatbot?.type || "text";
      const currentEngine = currentBot.chatbot?.engine || "mistralanya";
      const keys = (await global.db.get({ category: "APIKEYS", id: "single_instance" })) || {};
      const needsKey = (eng) => ["gemini", "geminianya"].includes(eng) && !keys.gemini;

      let nextBot = currentBot;
      let note = "";
      if (act === "on") {
        if (needsKey(currentEngine)) return answer("⚠️ Set Gemini API key first via /apikey --gemini <key>.", true);
        if (currentBot.chatbot) return answer("Already ON!", false);
        const nextCb = { engine: currentEngine, type: currentType };
        await setSys({ chatbot: nextCb });
        nextBot = { ...currentBot, chatbot: nextCb };
        await answer("🤖 Chatbot ON!");
      } else if (act === "off") {
        if (!currentBot.chatbot) return answer("Already OFF!", false);
        await delSys("chatbot");
        nextBot = { ...currentBot, chatbot: undefined };
        await answer("💧 Chatbot OFF!");
      } else if (ENGINES.includes(act)) {
        if (needsKey(act)) return answer("⚠️ Set Gemini API key first via /apikey --gemini <key>.", true);
        const nextCb = { engine: act, type: currentType };
        await setSys({ chatbot: nextCb });
        nextBot = { ...currentBot, chatbot: nextCb };
        await answer(`🤖 Engine: ${act}`);
      } else if (CHAT_TYPES.includes(act)) {
        const nextCb = { engine: currentEngine, type: act };
        await setSys({ chatbot: nextCb });
        nextBot = { ...currentBot, chatbot: nextCb };
        await answer(`💬 Type: ${act}`);
      } else {
        return answer();
      }
      const p = buildChatbotPanel(nextBot, reqOwner);
      await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      return;
    }

    if (domain === "px") {
      const nextMode = parts[3];
      if (!["single", "multi"].includes(nextMode)) return answer();
      const curMode = String(currentBot.prefix || "multi").split("+")[0] === "single" ? "single" : "multi";
      if (curMode === nextMode) return answer("Already active!", false);
      await setSys({ prefix: nextMode });
      await answer(`🧩 Prefix mode: ${nextMode}`);
      const p = buildPrefixPanel({ ...currentBot, prefix: nextMode }, reqOwner, prefix);
      await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      return;
    }

    if (domain === "rc") {
      const nextRc = parts[3];
      if (!["off", "cmd", "theme"].includes(nextRc)) return answer();
      if ((currentBot.reactCmd || "off") === nextRc) return answer("Already active!", false);
      await setSys({ reactCmd: nextRc });
      await answer(`❤️ ReactCmd: ${nextRc}`);
      const p = buildReactCmdPanel({ ...currentBot, reactCmd: nextRc }, reqOwner, prefix);
      await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      return;
    }

    if (domain === "wt") {
      const act = parts[3];
      if (act === "back") {
        await answer();
        const p = buildWorktypePanel(currentBot, reqOwner);
        await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
        return;
      }
      if (act === "secbot_ask") {
        if (currentBot.worktype === "secbot") return answer("Already in SecBot mode!", false);
        await answer("⚠️ Confirm SecBot mode");
        await safeEditOwner(
          ctx.telegram,
          chatId,
          msgId,
          `${b("🗿 Confirmation Needed!")}\n\n${quote("Switching to SecBot mode will pause auto-reply & access-list features (chatbot, suggestcmd, welcome/goodbye, whitelist, modlist, etc.). Your settings stay saved in DB and auto-resume when you leave SecBot mode.")}\n\n${i("Tap confirm to proceed.")}`,
          {
            inline_keyboard: [
              [{ text: "⚠️ Confirm SecBot", callback_data: `own:${reqOwner}:wt:secbot_go` }],
              [{ text: "⬅️ Back", callback_data: `own:${reqOwner}:wt:back` }],
            ],
          },
        );
        return;
      }
      if (act === "secbot_go") {
        await answer("🗿 Switching to SecBot...");
        const summary = await summarizeSecbotState(currentBot);
        await setSys({ worktype: "secbot" });
        const note = summary.systemNames.length
          ? quote(`⏸️ Paused (preserved in DB): ${summary.systemNames.join(", ")}.`)
          : "";
        const p = buildWorktypePanel({ ...currentBot, worktype: "secbot" }, reqOwner, note);
        await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
        return;
      }
      if (["public", "private", "onlyadmin"].includes(act)) {
        if (currentBot.worktype === act) return answer("Already active!", false);
        const wasSecbot = currentBot.worktype === "secbot";
        await setSys({ worktype: act });
        await answer(`🌟 Worktype: ${act.toUpperCase()}`);
        let note = "";
        if (wasSecbot) {
          const summary = await summarizeSecbotState(currentBot);
          if (summary.systemNames.length) {
            note = quote(`♻️ Auto-resumed preserved settings: ${summary.systemNames.join(", ")}.`);
          }
        }
        const p = buildWorktypePanel({ ...currentBot, worktype: act }, reqOwner, note);
        await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      }
      return;
    }

    if (domain === "gr") {
      const kind = parts[3];
      const val = parts[4];
      if (!["welcome", "goodbye"].includes(kind)) return answer();
      const cur = currentBot[kind]?.type || "off";
      if (cur === val) return answer("Already active!", false);

      let nextBot = currentBot;
      if (val === "off") {
        await delSys(kind);
        nextBot = { ...currentBot, [kind]: undefined };
        await answer(`💧 ${kind} disabled`);
      } else if (["image", "text", "pfp"].includes(val)) {
        await setSys({ [kind]: { type: val } });
        nextBot = { ...currentBot, [kind]: { type: val } };
        await answer(`✅ ${kind}: ${val}`);
      } else {
        return answer();
      }
      const p = buildGreetingPanel(kind, nextBot, reqOwner);
      await safeEditOwner(ctx.telegram, chatId, msgId, p.text, p.markup);
      return;
    }

    if (domain === "lst") {
      const listKey = parts[3];
      await answer("🔄 Refreshed");
      if (listKey === "blockCmds") {
        const list = currentBot.blockCmds || [];
        const text = list.length
          ? `${b(`🧾 ${list.length} ${list.length > 1 ? "commands are" : "command is"} blocked!`)}\n\n` +
            list.map((item, n) => `${n + 1}. ${code(item)}`).join("\n") +
            `\n\n${i(Cg.FOOTER)}`
          : code("There's no command blocked.");
        await safeEditOwner(ctx.telegram, chatId, msgId, text, {
          inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `own:${reqOwner}:lst:blockCmds` }]],
        });
      } else if (listKey === "whitelist" || listKey === "modlist") {
        const label = listKey === "whitelist" ? "whitelist" : "moderator list";
        const list = await readList(listKey);
        const text = await renderAccessList(ctx.telegram, label, list);
        await safeEditOwner(ctx.telegram, chatId, msgId, text, {
          inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `own:${reqOwner}:lst:${listKey}` }]],
        });
      }
    }
  }),

];

/** Non-destructively summarizes Telegram features paused/resumed by SecBot mode. */
async function summarizeSecbotState(bot) {
  const groups = (await global.db.get({ category: "GROUP" })) || [];
  return getSecbotPausedSummary(bot, groups);
}
