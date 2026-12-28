import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import { createCanvas } from "@napi-rs/canvas";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { ROOT, TEMP_DIR } from "#core/paths.js";
import {
  buildOfficialMessagePayload,
  readOfficialChatState,
} from "#core/official-chat.js";
import { makeStickerV2 } from "#services/sticker.js";
import {
  downloadYoutubeAudioSmart,
  fetchThumbnailBuffer,
  searchItunesMeta,
} from "#services/downloader/levanter_yt.js";

if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);

const BRAND = Cg.BOT_NAME || "🍁 ANYEN 🍁";
const STATE_PATH = path.join(ROOT, "data", "community_state.json");

/* ─────────────────────────── PERSISTENT STATE ─────────────────────────── */
let stateCache = null;
let saveTimer = null;
const activeReminderTimers = new Map();
const hangmanGames = new Map();
let countryDatasetCache = null;

function ensureState() {
  if (stateCache) return stateCache;
  try {
    if (fs.existsSync(STATE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
      stateCache = {
        notes: parsed.notes || {},
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
        wrapped: parsed.wrapped || {},
      };
    } else {
      stateCache = { notes: {}, reminders: [], wrapped: {} };
    }
  } catch {
    stateCache = { notes: {}, reminders: [], wrapped: {} };
  }
  return stateCache;
}

function scheduleSaveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await fsp.mkdir(path.dirname(STATE_PATH), { recursive: true });
      await fsp.writeFile(STATE_PATH, JSON.stringify(ensureState(), null, 2));
    } catch {
      // ignore disk write errors
    }
  }, 1500);
  if (typeof saveTimer.unref === "function") saveTimer.unref();
}

function jidNum(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}

function resolveTargetJid(msg, args = []) {
  if (msg.mentions?.length) return msg.mentions[0];
  if (msg.quoted?.sender) return msg.quoted.sender;
  const digits = String(args?.[0] || "").replace(/[^0-9]/g, "");
  if (digits.length >= 6) return `${digits}@s.whatsapp.net`;
  return null;
}

function getQuotedKeyAndParticipant(msg) {
  const q = msg.quoted;
  if (!q) return null;
  if (q.key?.id) return q.key;
  const id = q.id || q.stanzaId;
  if (!id) return null;
  return {
    remoteJid: msg.chat,
    fromMe: Boolean(q.fromMe),
    id,
    participant: msg.chat?.endsWith("@g.us") ? q.sender : undefined,
  };
}

function parseDurationMs(token) {
  const m = String(token || "")
    .trim()
    .match(/^(\d+(?:\.\d+)?)(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days)$/i);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase()[0];
  const mult = unit === "s" ? 1000 : unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000;
  const ms = Math.round(val * mult);
  if (!Number.isFinite(ms) || ms < 5000 || ms > 30 * 86400000) return null;
  return ms;
}

/* ─────────────────────────── AUDIO FX ENGINE ─────────────────────────── */
const AUDIO_FX_FILTERS = {
  "8d": {
    label: "8D Spatial Audio",
    desc: "Binaural 360-degree panning surround effect (best with headphones)",
    filter: "apulsator=hz=0.125:mode=sine:width=1,extrastereo=m=1.2",
  },
  nightcore: {
    label: "Nightcore",
    desc: "High-pitch energetic tempo boost",
    filter: "asetrate=44100*1.25,aresample=44100,atempo=1.05",
  },
  slowed: {
    label: "Slowed + Reverb",
    desc: "Relaxed slow tempo with spacious echo reverb",
    filter: "asetrate=44100*0.85,aresample=44100,aecho=0.8:0.88:60:0.4",
  },
  robot: {
    label: "Robot Vocoder",
    desc: "Metallic robotic synth modulation",
    filter: "flanger=delay=10:depth=10:regen=50:width=100:speed=0.5,asetrate=44100*0.92,aresample=44100",
  },
  underwater: {
    label: "Underwater",
    desc: "Deep muffled underwater low-pass acoustics",
    filter: "lowpass=f=450,aecho=0.6:0.7:40:0.3",
  },
  reverse: {
    label: "Reverse Audio",
    desc: "Play audio backwards",
    filter: "areverse",
  },
  karaoke: {
    label: "Vocal Remover (Karaoke)",
    desc: "Isolate stereo backing instrumental by phase-canceling center vocals",
    filter: "pan=stereo|c0=c0-c1|c1=c1-c0,highpass=f=40,dynaudnorm",
  },
  cleanvoice: {
    label: "Clean Voice Studio",
    desc: "Reduce background rumble/hiss and normalize speech clarity",
    filter: "highpass=f=85,lowpass=f=7800,afftdn=nf=-22,dynaudnorm",
  },
};

async function downloadQuotedAudioBuffer(msg) {
  const q = msg.quoted;
  const target =
    q && (q.type === "audio" || /audio|ptt|video/i.test(q.type || "") || /audio/i.test(q.mimetype || ""))
      ? q
      : msg.type === "audio" || /audio/i.test(msg.mimetype || "")
        ? msg
        : null;
  if (!target || typeof target.download !== "function") return null;
  const buf = await target.download();
  return Buffer.isBuffer(buf) && buf.length ? buf : null;
}

async function processAudioFilter(inputBuf, filterExpr) {
  await fsp.mkdir(TEMP_DIR, { recursive: true });
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const inPath = path.resolve(TEMP_DIR, `fx_in_${id}.raw`);
  const outPath = path.resolve(TEMP_DIR, `fx_out_${id}.mp3`);
  try {
    await fsp.writeFile(inPath, inputBuf);
    await new Promise((resolve, reject) => {
      ffmpeg(inPath)
        .noVideo()
        .audioFilters(filterExpr)
        .audioCodec("libmp3lame")
        .audioBitrate(192)
        .audioChannels(2)
        .audioFrequency(44100)
        .format("mp3")
        .on("end", resolve)
        .on("error", reject)
        .save(outPath);
    });
    const out = await fsp.readFile(outPath);
    if (!out.length) throw new Error("Empty processed audio");
    return out;
  } finally {
    await fsp.unlink(inPath).catch(() => {});
    await fsp.unlink(outPath).catch(() => {});
  }
}

async function runAudioFxCmd(AnyaBotV3, msg, fxKey, prefix) {
  const spec = AUDIO_FX_FILTERS[fxKey];
  const rawAudio = await downloadQuotedAudioBuffer(msg).catch(() => null);
  if (!rawAudio) {
    return {
      executed: false,
      metadata: await msg.reply(
        `🎧 *${spec.label}*\n_${spec.desc}_\n\n> Reply to a song or voice note with \`${prefix}${fxKey}\`.`,
      ),
    };
  }
  const wait = await msg.reply(`🎚️ *Applying ${spec.label}...*`);
  try {
    const outBuf = await processAudioFilter(rawAudio, spec.filter);
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      { audio: outBuf, mimetype: "audio/mpeg", fileName: `${fxKey}_anyen.mp3`, ptt: false },
      { quoted: msg },
    );
    await msg.edit(`✅ *${spec.label} ready* • ${BRAND}`, { key: wait?.key }).catch(() => {});
    return { executed: true, metadata: sent };
  } catch (err) {
    return {
      executed: false,
      metadata: await msg.edit(`❎ Audio FX failed: ${err?.message || err}`, { key: wait?.key }),
    };
  }
}

/* ─────────────────────────── CANVAS CODE RENDERER ─────────────────────────── */
const CODE_THEMES = {
  dark: { bg1: "#0f172a", bg2: "#1e1b4b", card: "#0b1020", bar: "#151b2e", text: "#e2e8f0", kw: "#c084fc", str: "#4ade80", num: "#fbbf24", com: "#64748b" },
  nord: { bg1: "#2e3440", bg2: "#3b4252", card: "#242933", bar: "#2e3440", text: "#eceff4", kw: "#81a1c1", str: "#a3be8c", num: "#b48ead", com: "#616e88" },
  monokai: { bg1: "#1c1917", bg2: "#292524", card: "#272822", bar: "#1e1f1c", text: "#f8f8f2", kw: "#f92672", str: "#e6db74", num: "#ae81ff", com: "#75715e" },
  rose: { bg1: "#1f1d2e", bg2: "#312e47", card: "#191724", bar: "#26233a", text: "#e0def4", kw: "#eb6f92", str: "#f6c177", num: "#c4a7e7", com: "#6e6a86" },
};

function tokenizeCodeLine(line, theme) {
  const tokens = [];
  const re = /(\/\/.*$|#.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|`(?:\\.|[^`])*`|\b(?:const|let|var|function|async|await|return|import|export|from|if|else|for|while|class|new|try|catch|throw|def|print|true|false|null|undefined)\b|\b\d+(?:\.\d+)?\b)/g;
  let last = 0;
  let m;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) tokens.push({ t: line.slice(last, m.index), c: theme.text });
    const tok = m[0];
    let col = theme.kw;
    if (tok.startsWith("//") || tok.startsWith("#")) col = theme.com;
    else if (/^["'`]/.test(tok)) col = theme.str;
    else if (/^\d/.test(tok)) col = theme.num;
    tokens.push({ t: tok, c: col });
    last = re.lastIndex;
  }
  if (last < line.length) tokens.push({ t: line.slice(last), c: theme.text });
  return tokens;
}

function renderCodeImage(code, themeKey = "dark", title = "snippet.js") {
  const theme = CODE_THEMES[themeKey] || CODE_THEMES.dark;
  const rawLines = String(code || "")
    .replace(/\t/g, "  ")
    .split(/\r?\n/)
    .slice(0, 42);
  const maxLen = Math.min(86, Math.max(28, ...rawLines.map((l) => l.length)));
  const fontSize = 18;
  const lineH = 26;
  const charW = 10.8;
  const winW = Math.max(620, Math.min(1280, Math.round(maxLen * charW + 110)));
  const winH = Math.max(220, rawLines.length * lineH + 92);
  const pad = 42;
  const W = winW + pad * 2;
  const H = winH + pad * 2;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, theme.bg1);
  grad.addColorStop(1, theme.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.48)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = theme.card;
  ctx.beginPath();
  ctx.roundRect(pad, pad, winW, winH, 16);
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = theme.bar;
  ctx.beginPath();
  ctx.roundRect(pad, pad, winW, 44, [16, 16, 0, 0]);
  ctx.fill();

  const dots = ["#ff5f56", "#ffbd2e", "#27c93f"];
  dots.forEach((c, idx) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(pad + 24 + idx * 22, pad + 22, 6.5, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = theme.com;
  ctx.font = "600 14px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`${title}  •  ${BRAND}`, W / 2, pad + 27);

  ctx.textAlign = "left";
  ctx.font = `${fontSize}px Consolas, "Courier New", monospace`;
  rawLines.forEach((line, i) => {
    const y = pad + 78 + i * lineH;
    ctx.fillStyle = theme.com;
    ctx.fillText(String(i + 1).padStart(2, " "), pad + 18, y);

    let x = pad + 56;
    const clipped = line.length > 84 ? `${line.slice(0, 83)}…` : line;
    for (const part of tokenizeCodeLine(clipped, theme)) {
      ctx.fillStyle = part.c;
      ctx.fillText(part.t, x, y);
      x += ctx.measureText(part.t).width;
    }
  });

  return canvas.toBuffer("image/png");
}

function simpleBeautifyCode(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  try {
    const obj = JSON.parse(s);
    return JSON.stringify(obj, null, 2);
  } catch {
    // format JS/CSS-like braces cleanly
  }
  let out = "";
  let indent = 0;
  let inStr = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = i > 0 ? s[i - 1] : "";
    if (inStr) {
      out += ch;
      if (ch === inStr && prev !== "\\") inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
      out += ch;
    } else if (ch === "{") {
      out = out.trimEnd() + " {\n" + "  ".repeat(++indent);
    } else if (ch === "}") {
      indent = Math.max(0, indent - 1);
      out = out.trimEnd() + "\n" + "  ".repeat(indent) + "}\n" + "  ".repeat(indent);
    } else if (ch === ";") {
      out += ";\n" + "  ".repeat(indent);
    } else if (ch === "\n") {
      out = out.trimEnd() + "\n" + "  ".repeat(indent);
    } else {
      out += ch;
    }
  }
  return out
    .split("\n")
    .map((l) => l.replace(/\s+$/g, ""))
    .filter((l, idx, arr) => l || (idx > 0 && arr[idx - 1]))
    .join("\n")
    .trim();
}

/* ─────────────────────────── CURATED WORD & SOCIAL POOLS ─────────────────────────── */
const MAGIC_8_BALL = [
  "It is certain.", "Without a doubt.", "Yes, definitely.", "Most likely.",
  "Signs point to yes.", "Outlook good.", "Reply hazy, try again.",
  "Ask again later.", "Better not tell you now.", "Cannot predict now.",
  "Concentrate and ask again.", "Don't count on it.", "My reply is no.",
  "Outlook not so good.", "Very doubtful.",
];

const FLIRT_LINES = [
  "Are you a magician? Because whenever I look at you, everyone else disappears. ✨",
  "Is your name Wi-Fi? Because I'm really feeling a connection. 📶",
  "Are you made of copper and tellurium? Because you're Cu-Te. 😉",
  "Do you have a map? I keep getting lost in your eyes. 🗺️",
  "If beauty were time, you'd be an eternity. ⏳",
  "Are you a camera? Because every time I look at you, I smile. 📸",
  "Are you a time traveler? Because I see you in my future. ⏰",
  "Is your heart a library? Because I'm checking you out. 📚",
  "Even the stars look dim compared to your smile. ⭐",
  "Are you gravity? Because I keep falling for you. 💫",
];

const COMPLIMENTS = [
  "You're amazing just the way you are! ✨",
  "Your energy lights up every room you enter.",
  "You have a rare gift for making people feel valued.",
  "On a scale from 1 to 10, you're an 11.",
  "Your creativity and kindness stand out effortlessly.",
  "Everything gets a little brighter when you're around.",
  "You're stronger, smarter, and braver than you realize.",
  "You bring out the very best in everyone around you.",
  "Your style and confidence are unmatched.",
  "You're one in a million — never forget it.",
];

const INSULTS = [
  "You're like a cloud — when you disappear, it's a beautiful day!",
  "You're not bad at thinking, you just have bad luck when you try.",
  "Your brain seems to be running Windows 95 on 64MB RAM.",
  "You're proof that even evolution takes a coffee break sometimes.",
  "You're like a software update — always popping up when nobody asked.",
  "You're like a broken pencil: completely pointless.",
  "Your Wi-Fi signal of logic always drops when needed most.",
  "You bring everyone joy… especially when you log off.",
  "You're like a speed bump — nobody wants you around, yet here we are.",
  "You have the perfect face for a podcast.",
];

const POETIC_LINES = [
  "The stars are the street lights of eternity. ✨",
  "The trees are poems the earth writes upon the sky. 🌳",
  "Still waters run deep, and quiet hearts speak loudest. 💧",
  "In the middle of difficulty lies hidden opportunity. 💪",
  "The moon never forgets to shine, even through passing clouds. 🌙",
  "Life isn't about waiting for the storm to pass, it's about dancing in the rain. 🌧️",
  "Time flies over us, yet memories leave golden shadows behind. ⏳",
  "Hope is the quiet feather that keeps the soul flying. 🕊️",
  "Be the quiet light someone searches for in the dark. 🕯️",
  "Every ending is just an unwritten chapter waiting to begin. 📖",
];

const ROSE_LINES = [
  "A red rose for bonds that grow stronger with every passing day. 🌹",
  "Every petal carries a quiet wish for your peace and happiness. 🌹",
  "Just like a rose blooms despite its thorns, strength grows through challenges. 🌹",
  "Sending a yellow rose for genuine friendship and bright mornings. 💛🌹",
  "A single rose speaks what a thousand messages cannot explain. 🌹",
  "Like morning dew on rose petals, may fresh blessings find you today. 🌹",
  "A pink rose for gratitude, warmth, and every smile you share. 💗🌹",
  "Even the rarest garden glows brighter with a true friend in it. 🌹",
];

const HANGMAN_WORDS = [
  "javascript", "whatsapp", "cyberpunk", "algorithm", "telescope",
  "chocolate", "adventure", "butterfly", "lightning", "strawberry",
  "hurricane", "architect", "mountain", "whispering", "moonlight",
  "phoenix", "galaxy", "emerald", "symphony", "velocity",
];

function renderHangmanGallows(wrong) {
  const stages = [
    "  +---+\n  |   |\n      |\n      |\n      |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n      |\n      |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n  |   |\n      |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n /|   |\n      |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n      |\n=========",
    "  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n      |\n=========",
  ];
  return stages[Math.min(stages.length - 1, Math.max(0, wrong))];
}

function scheduleReminderRuntime(AnyaBotV3, rem) {
  const delay = Math.max(1000, rem.at - Date.now());
  if (delay > 2147483000) return;
  if (activeReminderTimers.has(rem.id)) return;
  const timer = setTimeout(async () => {
    activeReminderTimers.delete(rem.id);
    const st = ensureState();
    st.reminders = st.reminders.filter((r) => r.id !== rem.id);
    scheduleSaveState();
    try {
      const mention = rem.createdBy ? `@${jidNum(rem.createdBy)} ` : "";
      await AnyaBotV3.sendMessage(rem.jid, {
        text: `⏰ *REMINDER* • ${BRAND}\n\n${mention}${rem.text}`,
        mentions: rem.createdBy ? [rem.createdBy] : undefined,
      });
    } catch {
      // socket may be disconnected when reminder triggers
    }
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
  activeReminderTimers.set(rem.id, timer);
}

/* ─────────────────────────── EXPORTED COMMANDS ─────────────────────────── */
export default [
  // Passive stats tracker for /wrapped (strictly ignored in secbot mode)
  cmd(
    {
      on: "text",
      allowEmpty: true,
    },
    async (AnyaBotV3, msg, { bot }) => {
      if (bot?.worktype === "secbot") return;
      if (!msg?.chat || !msg?.sender || msg?.fromMe) return;
      const body = String(msg.body || msg.text || "").trim();
      if (!body) return;
      const st = ensureState();
      const chatBucket = (st.wrapped[msg.chat] ||= { total: 0, users: {}, hours: {}, words: {} });
      chatBucket.total++;
      const uid = msg.sender;
      chatBucket.users[uid] = (chatBucket.users[uid] || 0) + 1;
      const hr = String(new Date().getHours()).padStart(2, "0");
      chatBucket.hours[hr] = (chatBucket.hours[hr] || 0) + 1;
      if (!/^[!/.,#]/.test(body)) {
        for (const w of body.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 4 && x.length <= 18)) {
          chatBucket.words[w] = (chatBucket.words[w] || 0) + 1;
        }
      }
      // Trim word map occasionally so JSON stays small
      const wordKeys = Object.keys(chatBucket.words);
      if (wordKeys.length > 250) {
        const top = wordKeys.sort((a, b) => chatBucket.words[b] - chatBucket.words[a]).slice(0, 100);
        const nextWords = {};
        for (const k of top) nextWords[k] = chatBucket.words[k];
        chatBucket.words = nextWords;
      }
      scheduleSaveState();
    },
  ),

  // Official Chat Mode passive relay & WhatsApp Auto-Wrap listener
  cmd(
    {
      on: "all",
      allowEmpty: true,
    },
    async (AnyaBotV3, msg, { bot }) => {
      if (bot?.worktype === "secbot") return;
      const cfg = global.__ANYEN_OFFICIAL_CHAT || readOfficialChatState();
      if (!cfg?.enabled || !cfg.targetJid) return;
      if (msg?.chat !== cfg.targetJid) return;

      const sentSet = (global.__ANYEN_OFFICIAL_SENT_IDS ||= new Set());
      const msgId = msg?.key?.id;
      if (msgId && sentSet.has(msgId)) return;

      const rawText = String(msg.body || msg.text || msg.caption || "").trim();
      const rawType = String(msg.type || "").toLowerCase();
      const mediaType = /image/.test(rawType)
        ? "image"
        : /video/.test(rawType)
          ? "video"
          : /audio|ptt/.test(rawType)
            ? "audio"
            : /document/.test(rawType)
              ? "document"
              : "text";

      if (!msg.fromMe) {
        process.send?.({
          type: "official_chat_incoming",
          entry: {
            id: msgId || `in_${Date.now()}`,
            direction: "in",
            targetPhone: cfg.targetPhone,
            text: rawText,
            mediaType,
            fileName: msg.fileName || "",
            official: false,
            ts: Date.now(),
          },
        });
        return;
      }

      if (!cfg.autoWrapWa || msgId?.startsWith("3EB0")) {
        // Ignore own dashboard-dispatched or Baileys-generated message IDs if autoWrapWa is off
        if (!cfg.autoWrapWa) return;
      }
      if (!rawText && mediaType === "text") return;

      let mediaBuffer = null;
      if (mediaType !== "text" && typeof msg.download === "function") {
        mediaBuffer = await msg.download().catch(() => null);
      }

      const style = cfg.defaultStyle === "plain" ? "plain" : "banner";
      const thumbBuf = style === "banner" ? Cg.THUMBNAIL : null;

      const { payload, quoted } = buildOfficialMessagePayload({
        text: rawText,
        mediaBuffer,
        mediaType,
        mimetype: msg.mimetype || "",
        fileName: msg.fileName || "",
        style,
        contactLabel: cfg.contactLabel || "ANYEN 🍁",
        cardTitle: cfg.cardTitle || "✅ ANYEN 🍁 • Official Message",
        cardBody: cfg.cardBody || "Verified Official Dispatch • AScloud",
        ownerNumber: Cg.OWNER_NUMBER,
        thumbnailBuffer: thumbBuf,
      });

      await AnyaBotV3.sendMessage(msg.chat, { delete: msg.key }).catch(() => {});
      const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted });
      if (sent?.key?.id) sentSet.add(sent.key.id);

      process.send?.({
        type: "official_chat_incoming",
        entry: {
          id: sent?.key?.id || `out_${Date.now()}`,
          direction: "out",
          targetPhone: cfg.targetPhone,
          text: rawText,
          mediaType,
          fileName: msg.fileName || "",
          official: true,
          ts: Date.now(),
        },
      });
    },
  ),

  /* ── CHAT & PRODUCTIVITY TOOLS ── */
  cmd(
    {
      name: "pin",
      category: "tools",
      react: "📌",
      desc: "Pin the replied message in the chat.",
    },
    async (AnyaBotV3, msg, { prefix }) => {
      const qKey = getQuotedKeyAndParticipant(msg);
      if (!qKey) {
        return { executed: false, metadata: await msg.reply(`📌 Reply to any message with \`${prefix}pin\`.`) };
      }
      try {
        await AnyaBotV3.sendMessage(msg.chat, { pin: qKey, type: 1, time: 604800 });
        return { executed: true, metadata: await msg.reply(`📌 Message pinned for 7 days.`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Could not pin message: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "unpin",
      category: "tools",
      react: "📍",
      desc: "Unpin the replied pinned message in the chat.",
    },
    async (AnyaBotV3, msg, { prefix }) => {
      const qKey = getQuotedKeyAndParticipant(msg);
      if (!qKey) {
        return { executed: false, metadata: await msg.reply(`📍 Reply to a pinned message with \`${prefix}unpin\`.`) };
      }
      try {
        await AnyaBotV3.sendMessage(msg.chat, { pin: qKey, type: 0 });
        return { executed: true, metadata: await msg.reply(`📍 Message unpinned.`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Could not unpin message: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "vcard",
      category: "tools",
      react: "🪪",
      usage: "<Name | Phone> or reply/mention",
      desc: "Generate and send a WhatsApp vCard contact.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const raw = args.join(" ").trim();
      let displayName = "";
      let phone = "";
      if (raw.includes("|")) {
        const [n, p] = raw.split("|");
        displayName = (n || "").trim();
        phone = (p || "").replace(/[^0-9]/g, "");
      } else {
        const target = resolveTargetJid(msg, args) || msg.sender;
        phone = jidNum(target);
        displayName = (raw && !/^\d+$/.test(raw) ? raw : "") || msg.quoted?.pushName || `User ${phone.slice(-4)}`;
      }
      if (!phone || phone.length < 6) {
        return {
          executed: false,
          metadata: await msg.reply(`🪪 Usage: \`${prefix}vcard Name | 15551234567\` or reply to a user.`),
        };
      }
      const sent = await msg.reply(
        `🪪 *CONTACT CARD*\n\n• *Name:* ${displayName}\n• *Number:* +${phone}\n• *WhatsApp:* https://wa.me/${phone}\n\n> ${BRAND}`,
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "loc",
      alias: ["location", "sendloc", "pinmap"],
      category: "tools",
      react: "🗺️",
      usage: "<place name> or <lat, lon | label>",
      desc: "Send a WhatsApp map pin from place name or coordinates.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const raw = args.join(" ").trim();
      if (!raw) {
        return {
          executed: false,
          metadata: await msg.reply(`🗺️ Usage: \`${prefix}loc Tokyo Tower\` or \`${prefix}loc 28.6139, 77.2090 | New Delhi\``),
        };
      }
      try {
        let lat;
        let lon;
        let name = "";
        let address = "";
        const coordMatch = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*(.+))?$/);
        if (coordMatch) {
          lat = Number(coordMatch[1]);
          lon = Number(coordMatch[2]);
          name = (coordMatch[3] || `${lat}, ${lon}`).trim();
          address = `Pinned by ${BRAND}`;
        } else {
          const geoRes = await fetch(
            `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(raw)}&count=1&language=en&format=json`,
            { signal: AbortSignal.timeout(8000) },
          ).catch(() => null);
          const geoJson = geoRes?.ok ? await geoRes.json().catch(() => null) : null;
          if (geoJson?.results?.length) {
            const g = geoJson.results[0];
            lat = Number(g.latitude);
            lon = Number(g.longitude);
            name = String(g.name || raw).trim();
            address = [g.admin1, g.country].filter(Boolean).join(", ");
          } else {
            const res = await fetch(
              `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(raw)}&limit=1`,
              { headers: { "User-Agent": "ANYEN-Bot/3.0" }, signal: AbortSignal.timeout(10000) },
            );
            if (!res.ok) throw new Error(`Geocoder HTTP ${res.status}`);
            const list = await res.json();
            if (!Array.isArray(list) || !list.length) {
              return { executed: false, metadata: await msg.reply(`❎ Location not found: *${raw}*`) };
            }
            lat = Number(list[0].lat);
            lon = Number(list[0].lon);
            name = String(list[0].name || raw).trim();
            address = String(list[0].display_name || "").slice(0, 140);
          }
        }
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { location: { degreesLatitude: lat, degreesLongitude: lon, name, address } },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Location lookup failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "whois",
      alias: ["getbio"],
      category: "tools",
      react: "🪪",
      usage: "<@user or reply>",
      desc: "Inspect a user's WhatsApp About bio, JID, and profile photo.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      const num = jidNum(target);
      let bio = "Privacy protected or empty";
      let updatedAt = "";
      try {
        const st = await AnyaBotV3.fetchStatus(target);
        const item = Array.isArray(st) ? st[0] : st;
        if (item?.status) {
          bio = item.status;
          if (item.setAt) updatedAt = new Date(item.setAt).toLocaleString();
        }
      } catch {
        // privacy restricted
      }
      let ppUrl = null;
      try {
        ppUrl = await AnyaBotV3.profilePictureUrl(target, "image");
      } catch {
        // no profile pic
      }
      const lines = [
        `🪪 *USER PROFILE DETAILS*`,
        ``,
        `• *User:* @${num}`,
        `• *JID:* \`${target}\``,
        `• *Bio:* ${bio}`,
      ];
      if (updatedAt) lines.push(`• *Bio Updated:* ${updatedAt}`);
      lines.push(``, `> ${BRAND}`);
      const caption = lines.join("\n");
      if (ppUrl) {
        try {
          const sent = await AnyaBotV3.sendMessage(
            msg.chat,
            { image: { url: ppUrl }, caption, mentions: [target] },
            { quoted: msg },
          );
          return { executed: true, metadata: sent };
        } catch {
          // fallback to text
        }
      }
      const sent = await AnyaBotV3.sendMessage(msg.chat, { text: caption, mentions: [target] }, { quoted: msg });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "note",
      category: "tools",
      react: "📝",
      usage: "<text> (or reply to message)",
      desc: "Save a quick persistent note for this chat.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const text = (args.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "").trim();
      if (!text) {
        return { executed: false, metadata: await msg.reply(`📝 Usage: \`${prefix}note Buy server SSD\` or reply to a message.`) };
      }
      const st = ensureState();
      const bucket = (st.notes[msg.chat] ||= []);
      const entry = {
        id: `n_${Date.now().toString(36).slice(-5)}`,
        text: text.slice(0, 1000),
        by: jidNum(msg.sender),
        at: Date.now(),
      };
      bucket.push(entry);
      if (bucket.length > 50) bucket.shift();
      scheduleSaveState();
      return { executed: true, metadata: await msg.reply(`📝 Saved note \`${entry.id}\` (${bucket.length} total).`) };
    },
  ),

  cmd(
    {
      name: "notes",
      category: "tools",
      react: "📒",
      desc: "List all saved notes in this chat.",
    },
    async (AnyaBotV3, msg, { prefix }) => {
      const bucket = ensureState().notes[msg.chat] || [];
      if (!bucket.length) {
        return { executed: true, metadata: await msg.reply(`📒 No saved notes here yet. Add one with \`${prefix}note <text>\`.`) };
      }
      const body = bucket
        .map((n, i) => `${i + 1}. \`${n.id}\` — ${n.text}`)
        .join("\n");
      return { executed: true, metadata: await msg.reply(`📒 *SAVED NOTES (${bucket.length})*\n\n${body}\n\n> ${BRAND}`) };
    },
  ),

  cmd(
    {
      name: "delnote",
      category: "tools",
      react: "🗑️",
      usage: "<note_id or all>",
      desc: "Delete a saved note by ID (or clear all).",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const id = (args[0] || "").trim();
      if (!id) {
        return { executed: false, metadata: await msg.reply(`🗑️ Usage: \`${prefix}delnote <id>\` or \`${prefix}delnote all\``) };
      }
      const st = ensureState();
      const bucket = st.notes[msg.chat] || [];
      if (id.toLowerCase() === "all") {
        st.notes[msg.chat] = [];
        scheduleSaveState();
        return { executed: true, metadata: await msg.reply(`🗑️ Cleared all notes for this chat.`) };
      }
      const idx = bucket.findIndex((n) => n.id.toLowerCase() === id.toLowerCase());
      if (idx === -1) {
        return { executed: false, metadata: await msg.reply(`❎ Note \`${id}\` not found.`) };
      }
      bucket.splice(idx, 1);
      scheduleSaveState();
      return { executed: true, metadata: await msg.reply(`🗑️ Deleted note \`${id}\`.`) };
    },
  ),

  cmd(
    {
      name: "remind",
      category: "tools",
      react: "⏰",
      usage: "<10s|5m|2h|1d> <message>",
      desc: "Schedule a chat reminder after a delay.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const token = args[0];
      const ms = parseDurationMs(token);
      const text = args.slice(1).join(" ").trim();
      if (!ms || !text) {
        return {
          executed: false,
          metadata: await msg.reply(`⏰ Usage: \`${prefix}remind 15m Check deployment\`\n> Valid units: \`s\`, \`m\`, \`h\`, \`d\``),
        };
      }
      const st = ensureState();
      const rem = {
        id: `r_${Date.now().toString(36).slice(-5)}`,
        jid: msg.chat,
        text: text.slice(0, 500),
        at: Date.now() + ms,
        createdBy: msg.sender,
      };
      st.reminders.push(rem);
      scheduleSaveState();
      scheduleReminderRuntime(AnyaBotV3, rem);
      return {
        executed: true,
        metadata: await msg.reply(`⏰ Reminder \`${rem.id}\` set for *${new Date(rem.at).toLocaleTimeString()}*.`),
      };
    },
  ),

  cmd(
    {
      name: "reminders",
      category: "tools",
      react: "⏳",
      desc: "List active reminders in this chat.",
    },
    async (AnyaBotV3, msg) => {
      const st = ensureState();
      st.reminders = st.reminders.filter((r) => r.at > Date.now() - 5000);
      for (const r of st.reminders) scheduleReminderRuntime(AnyaBotV3, r);
      const list = st.reminders.filter((r) => r.jid === msg.chat);
      if (!list.length) {
        return { executed: true, metadata: await msg.reply(`⏳ No pending reminders in this chat.`) };
      }
      const lines = list.map((r) => `• \`${r.id}\` (${new Date(r.at).toLocaleString()}) — ${r.text}`);
      return { executed: true, metadata: await msg.reply(`⏳ *ACTIVE REMINDERS*\n\n${lines.join("\n")}`) };
    },
  ),

  cmd(
    {
      name: "cancelremind",
      category: "tools",
      react: "❌",
      usage: "<reminder_id>",
      desc: "Cancel an active reminder by ID.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const id = (args[0] || "").trim();
      if (!id) {
        return { executed: false, metadata: await msg.reply(`Usage: \`${prefix}cancelremind <id>\``) };
      }
      const st = ensureState();
      const before = st.reminders.length;
      st.reminders = st.reminders.filter((r) => !(r.jid === msg.chat && r.id.toLowerCase() === id.toLowerCase()));
      if (st.reminders.length === before) {
        return { executed: false, metadata: await msg.reply(`❎ Reminder \`${id}\` not found.`) };
      }
      const t = activeReminderTimers.get(id);
      if (t) {
        clearTimeout(t);
        activeReminderTimers.delete(id);
      }
      scheduleSaveState();
      return { executed: true, metadata: await msg.reply(`✅ Cancelled reminder \`${id}\`.`) };
    },
  ),

  cmd(
    {
      name: "asticker",
      alias: ["audiosticker", "stickeraudio"],
      category: "sticker",
      react: "🎵",
      desc: "Convert quoted audio into a styled waveform sticker badge + playable voice card.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const q = msg.quoted;
      const isAudio = q && (q.type === "audio" || /audio/i.test(q.mimetype || ""));
      if (!isAudio) {
        return {
          executed: false,
          metadata: await msg.reply(`🎵 Reply to an audio or voice note with \`${prefix}asticker [Title]\`.`),
        };
      }
      const title = args.join(" ").trim() || "Audio Sticker";
      const canvas = createCanvas(512, 512);
      const ctx = canvas.getContext("2d");
      const g = ctx.createLinearGradient(0, 0, 512, 512);
      g.addColorStop(0, "#0b0b0f");
      g.addColorStop(1, "#1e1b2e");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.roundRect(16, 16, 480, 480, 48);
      ctx.fill();
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 5;
      ctx.stroke();

      // Draw waveform bars
      for (let i = 0; i < 24; i++) {
        const h = 45 + Math.round((Math.sin(i * 0.75 + title.length) * 0.5 + 0.5) * 140);
        const x = 64 + i * 16;
        ctx.fillStyle = i % 2 === 0 ? "#fb7185" : "#e2e8f0";
        ctx.beginPath();
        ctx.roundRect(x, 220 - h / 2, 10, h, 5);
        ctx.fill();
      }
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 32px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(title.slice(0, 22), 256, 375);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 20px sans-serif";
      ctx.fillText(BRAND, 256, 425);

      const pngBuf = canvas.toBuffer("image/png");
      const stickerBuf = await makeStickerV2(pngBuf, {
        pack: Cg.STICKER_PACK_NAME || BRAND,
        author: Cg.STICKER_AUTHOR_NAME || BRAND,
        type: "full",
      });
      const sent = await AnyaBotV3.sendMessage(msg.chat, { sticker: stickerBuf }, { quoted: msg });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "wrapped",
      category: "group",
      react: "📊",
      desc: "Show live chat activity stats, top chatters, peak hour & top words.",
    },
    async (AnyaBotV3, msg) => {
      const data = ensureState().wrapped[msg.chat];
      if (!data || !data.total) {
        return {
          executed: true,
          metadata: await msg.reply(`📊 *${BRAND} WRAPPED*\n\nNo chat activity recorded in this session yet — send a few messages and try again!`),
        };
      }
      const topUsers = Object.entries(data.users || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);
      const topHour = Object.entries(data.hours || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || "N/A";
      const topWords = Object.entries(data.words || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([w, c]) => `${w} (${c})`);

      const mentions = topUsers.map(([jid]) => jid);
      const userLines = topUsers.map(([jid, cnt], idx) => `${idx + 1}. @${jidNum(jid)} — *${cnt}* msgs`);
      const text = [
        `📊 *${BRAND} CHAT WRAPPED*`,
        ``,
        `💬 *Messages Tracked:* ${data.total}`,
        `⏰ *Peak Hour:* ${topHour}:00`,
        ``,
        `🏆 *Top Chatters:*`,
        ...userLines,
        ...(topWords.length ? [``, `🗣️ *Trending Words:* ${topWords.join(", ")}`] : []),
      ].join("\n");

      const sent = await AnyaBotV3.sendMessage(msg.chat, { text, mentions }, { quoted: msg });
      return { executed: true, metadata: sent };
    },
  ),

  /* ── SOCIAL & INTERACTIVE GAMES ── */
  cmd(
    {
      name: "eightball",
      alias: ["8ball"],
      category: "fun",
      react: "🎱",
      usage: "<question>",
      desc: "Ask the Magic 8-Ball a yes/no question.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const q = args.join(" ").trim();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🎱 Ask a question! Example: \`${prefix}8ball Will I win today?\``) };
      }
      const ans = MAGIC_8_BALL[Math.floor(Math.random() * MAGIC_8_BALL.length)];
      return { executed: true, metadata: await msg.reply(`🎱 *Magic 8-Ball*\n\n*Q:* ${q}\n*A:* ${ans}`) };
    },
  ),

  cmd(
    {
      name: "blur",
      alias: ["imgblur"],
      category: "tools",
      react: "🫧",
      usage: "[strength 1-40] (reply to image)",
      desc: "Apply smooth Gaussian blur to any image offline using Sharp.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const target =
        msg.quoted && /image|sticker/i.test(msg.quoted.type || "")
          ? msg.quoted
          : /image/i.test(msg.type || "")
            ? msg
            : null;
      if (!target || typeof target.download !== "function") {
        return { executed: false, metadata: await msg.reply(`🫧 Reply to an image with \`${prefix}blur [1-40]\`.`) };
      }
      const sigma = Math.min(40, Math.max(2, Number(args[0]) || 12));
      try {
        const raw = await target.download();
        const out = await sharp(raw).blur(sigma).jpeg({ quality: 88 }).toBuffer();
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { image: out, caption: `🫧 *Blurred* (radius: ${sigma}) • ${BRAND}` },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Blur failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "ship",
      category: "fun",
      react: "💘",
      usage: "<@user1> [@user2]",
      desc: "Calculate love compatibility percentage between two users.",
    },
    async (AnyaBotV3, msg) => {
      const u1 = msg.mentions?.[0] || msg.sender;
      const u2 = msg.mentions?.[1] || msg.quoted?.sender || msg.sender;
      if (u1 === u2) {
        return { executed: false, metadata: await msg.reply(`💘 Mention two users or reply to someone to ship!`) };
      }
      const seed = [jidNum(u1), jidNum(u2)].sort().join(":");
      let hash = 0;
      for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) % 101;
      const filled = Math.round(hash / 10);
      const bar = "❤️".repeat(filled) + "🖤".repeat(10 - filled);
      const verdict =
        hash >= 80 ? "Soulmates!" : hash >= 55 ? "Strong spark!" : hash >= 30 ? "Could work with effort." : "Just friends.";
      const text = `💘 *SHIP METER* • ${BRAND}\n\n@${jidNum(u1)} × @${jidNum(u2)}\n*Score:* ${hash}% — _${verdict}_\n${bar}`;
      const sent = await AnyaBotV3.sendMessage(msg.chat, { text, mentions: [u1, u2] }, { quoted: msg });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "character",
      category: "fun",
      react: "🔮",
      usage: "[@user or reply]",
      desc: "Analyze a user's personality traits and overall vibe rating.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      const traitsPool = [
        "Intelligent", "Creative", "Determined", "Ambitious", "Caring",
        "Charismatic", "Confident", "Empathetic", "Energetic", "Friendly",
        "Generous", "Honest", "Humorous", "Imaginative", "Loyal",
        "Optimistic", "Patient", "Reliable", "Resourceful", "Wise",
      ];
      const picked = [...traitsPool].sort(() => 0.5 - Math.random()).slice(0, 5);
      const traitLines = picked.map((tr) => `• *${tr}:* ${Math.floor(Math.random() * 36) + 65}%`);
      const rating = Math.floor(Math.random() * 21) + 80;
      const caption = [
        `🔮 *CHARACTER ANALYSIS* • ${BRAND}`,
        ``,
        `👤 *Subject:* @${jidNum(target)}`,
        ``,
        `✨ *Dominant Traits:*`,
        ...traitLines,
        ``,
        `🎯 *Overall Vibe Rating:* ${rating}%`,
        `> _For fun only!_`,
      ].join("\n");

      try {
        const ppUrl = await AnyaBotV3.profilePictureUrl(target, "image");
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { image: { url: ppUrl }, caption, mentions: [target] },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch {
        const sent = await AnyaBotV3.sendMessage(msg.chat, { text: caption, mentions: [target] }, { quoted: msg });
        return { executed: true, metadata: sent };
      }
    },
  ),

  cmd(
    {
      name: "simp",
      category: "fun",
      react: "🃏",
      usage: "[@user or reply]",
      desc: "Generate a Simp Card image using the user's profile picture.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      let avatar = "https://avatars.githubusercontent.com/u/1?v=4";
      try {
        avatar = (await AnyaBotV3.profilePictureUrl(target, "image")) || avatar;
      } catch {
        // fallback avatar
      }
      const res = await fetch(`https://some-random-api.com/canvas/misc/simpcard?avatar=${encodeURIComponent(avatar)}`, {
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`Canvas API HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { image: buf, caption: `🃏 *Simp Card* for @${jidNum(target)} • ${BRAND}`, mentions: [target] },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "stupid",
      category: "fun",
      react: "🐶",
      usage: "[text] [@user or reply]",
      desc: "Generate an 'It's so stupid' meme card with the user's avatar.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      const dogText = args.filter((a) => !a.startsWith("@")).join(" ").trim() || "im+stupid";
      let avatar = "https://avatars.githubusercontent.com/u/1?v=4";
      try {
        avatar = (await AnyaBotV3.profilePictureUrl(target, "image")) || avatar;
      } catch {
        // fallback avatar
      }
      const url = `https://some-random-api.com/canvas/misc/its-so-stupid?avatar=${encodeURIComponent(avatar)}&dog=${encodeURIComponent(dogText)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`Canvas API HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { image: buf, caption: `🐶 *@${jidNum(target)}* • ${BRAND}`, mentions: [target] },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "flirt",
      category: "fun",
      react: "💖",
      desc: "Send a charming flirt line.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args);
      const line = FLIRT_LINES[Math.floor(Math.random() * FLIRT_LINES.length)];
      const tag = target ? `@${jidNum(target)}, ` : "";
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { text: `💖 *FLIRT* • ${BRAND}\n\n${tag}${line}`, mentions: target ? [target] : undefined },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "compliment",
      category: "fun",
      react: "🌟",
      usage: "[@user or reply]",
      desc: "Send a genuine compliment to a friend.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      const line = COMPLIMENTS[Math.floor(Math.random() * COMPLIMENTS.length)];
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { text: `🌟 Hey @${jidNum(target)}, ${line}\n\n> ${BRAND}`, mentions: [target] },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "insult",
      category: "fun",
      react: "🔥",
      usage: "[@user or reply]",
      desc: "Send a playful roast line to someone.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args) || msg.sender;
      const line = INSULTS[Math.floor(Math.random() * INSULTS.length)];
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { text: `🔥 Hey @${jidNum(target)}, ${line}`, mentions: [target] },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "poet",
      category: "fun",
      react: "📜",
      desc: "Share a poetic quote or timeless verse.",
    },
    async (AnyaBotV3, msg) => {
      const line = POETIC_LINES[Math.floor(Math.random() * POETIC_LINES.length)];
      return { executed: true, metadata: await msg.reply(`📜 *POETIC VERSE* • ${BRAND}\n\n_${line}_`) };
    },
  ),

  cmd(
    {
      name: "roseday",
      category: "fun",
      react: "🌹",
      usage: "[@user or reply]",
      desc: "Send a Rose Day wish.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const target = resolveTargetJid(msg, args);
      const line = ROSE_LINES[Math.floor(Math.random() * ROSE_LINES.length)];
      const tag = target ? `For @${jidNum(target)}: ` : "";
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { text: `🌹 *ROSE DAY* • ${BRAND}\n\n${tag}${line}`, mentions: target ? [target] : undefined },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "hangman",
      category: "games",
      react: "🪢",
      desc: "Start a multi-turn Hangman word game in this chat.",
    },
    async (AnyaBotV3, msg, { prefix }) => {
      const word = HANGMAN_WORDS[Math.floor(Math.random() * HANGMAN_WORDS.length)];
      const game = { word, guessed: new Set(), wrong: 0, maxWrong: 6 };
      hangmanGames.set(msg.chat, game);
      const masked = word.split("").map(() => "_").join(" ");
      return {
        executed: true,
        metadata: await msg.reply(
          `🪢 *HANGMAN STARTED* • ${BRAND}\n\`\`\`\n${renderHangmanGallows(0)}\n\`\`\`\n*Word:* \`${masked}\` (${word.length} letters)\n> Guess a letter with \`${prefix}guess <letter>\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "guess",
      category: "games",
      react: "🔤",
      usage: "<letter or word>",
      desc: "Guess a letter or whole word in an active Hangman game.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const game = hangmanGames.get(msg.chat);
      if (!game) {
        return { executed: false, metadata: await msg.reply(`🪢 No active game! Start one with \`${prefix}hangman\`.`) };
      }
      const g = (args[0] || "").trim().toLowerCase();
      if (!/^[a-z]+$/.test(g)) {
        return { executed: false, metadata: await msg.reply(`🔤 Guess one letter (or the whole word): \`${prefix}guess e\``) };
      }
      if (g.length > 1) {
        if (g === game.word) {
          hangmanGames.delete(msg.chat);
          return { executed: true, metadata: await msg.reply(`🎉 *YOU WON!* The word was *${game.word.toUpperCase()}*!`) };
        }
        game.wrong++;
      } else {
        if (game.guessed.has(g)) {
          return { executed: false, metadata: await msg.reply(`⚠️ You already guessed *${g.toUpperCase()}*.`) };
        }
        game.guessed.add(g);
        if (!game.word.includes(g)) game.wrong++;
      }

      const maskedArr = game.word.split("").map((ch) => (game.guessed.has(ch) ? ch.toUpperCase() : "_"));
      const won = !maskedArr.includes("_");
      const lost = game.wrong >= game.maxWrong;

      if (won) {
        hangmanGames.delete(msg.chat);
        return { executed: true, metadata: await msg.reply(`🎉 *YOU WON!* Word: *${game.word.toUpperCase()}*`) };
      }
      if (lost) {
        hangmanGames.delete(msg.chat);
        return {
          executed: true,
          metadata: await msg.reply(
            `💀 *GAME OVER!*\n\`\`\`\n${renderHangmanGallows(game.wrong)}\n\`\`\`\nThe word was *${game.word.toUpperCase()}*.`,
          ),
        };
      }
      return {
        executed: true,
        metadata: await msg.reply(
          `\`\`\`\n${renderHangmanGallows(game.wrong)}\n\`\`\`\n*Word:* \`${maskedArr.join(" ")}\`\n*Tried:* ${[...game.guessed].join(", ").toUpperCase()} (${game.wrong}/${game.maxWrong} wrong)`,
        ),
      };
    },
  ),

  /* ── AUDIO FX STUDIO & DEVELOPER TOOLS ── */
  cmd(
    {
      name: "audiofx",
      category: "tools",
      react: "🎚️",
      usage: "<8d|nightcore|slowed|robot|underwater|reverse|karaoke|cleanvoice>",
      desc: "Apply studio FFmpeg audio effects to any song or voice note.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const key = (args[0] || "").trim().toLowerCase();
      if (!key || !AUDIO_FX_FILTERS[key]) {
        const list = Object.entries(AUDIO_FX_FILTERS)
          .map(([k, v]) => `• \`${prefix}${k}\` — ${v.desc}`)
          .join("\n");
        return {
          executed: true,
          metadata: await msg.reply(
            `🎚️ *AUDIO FX STUDIO* • ${BRAND}\n\nReply to any audio/voice note with:\n${list}\n\n> Or use \`${prefix}audiofx <effect>\``,
          ),
        };
      }
      return runAudioFxCmd(AnyaBotV3, msg, key, prefix);
    },
  ),

  cmd(
    { name: "8d", alias: ["8daudio"], category: "tools", react: "🎧", desc: "Convert replied audio into 8D spatial surround sound." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "8d", prefix),
  ),

  cmd(
    { name: "nightcore", category: "tools", react: "⚡", desc: "Apply Nightcore pitch & tempo boost to replied audio." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "nightcore", prefix),
  ),

  cmd(
    { name: "slowed", category: "tools", react: "🌙", desc: "Apply Slowed + Reverb effect to replied audio." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "slowed", prefix),
  ),

  cmd(
    { name: "robot", category: "tools", react: "🤖", desc: "Apply futuristic robot synthesizer modulation to audio." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "robot", prefix),
  ),

  cmd(
    { name: "underwater", category: "tools", react: "🌊", desc: "Apply deep underwater acoustics filter to audio." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "underwater", prefix),
  ),

  cmd(
    { name: "reverse", category: "tools", react: "⏪", desc: "Reverse replied audio or voice note." },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "reverse", prefix),
  ),

  cmd(
    {
      name: "vocalremover",
      alias: ["karaoke"],
      category: "tools",
      react: "🎤",
      desc: "Extract stereo backing instrumental (karaoke) locally via FFmpeg.",
    },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "karaoke", prefix),
  ),

  cmd(
    {
      name: "cleanvoice",
      alias: ["noiseremove"],
      category: "tools",
      react: "🎙️",
      desc: "Clean background noise and normalize vocal clarity on audio.",
    },
    async (AnyaBotV3, msg, { prefix }) => runAudioFxCmd(AnyaBotV3, msg, "cleanvoice", prefix),
  ),

  cmd(
    {
      name: "codeimg",
      alias: ["carbonimg", "codecard"],
      category: "tools",
      react: "💻",
      usage: "[--dark|--nord|--monokai|--rose] <code>",
      desc: "Render syntax-highlighted macOS code cards offline.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      let theme = "dark";
      const codeParts = [];
      for (const a of args) {
        const m = a.match(/^--?(dark|nord|monokai|rose)$/i);
        if (m) theme = m[1].toLowerCase();
        else codeParts.push(a);
      }
      const code = (codeParts.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "").trim();
      if (!code) {
        return {
          executed: false,
          metadata: await msg.reply(`💻 Usage: \`${prefix}codeimg --nord console.log("Hello ${BRAND}")\` or reply to code text.`),
        };
      }
      const img = renderCodeImage(code, theme);
      const sent = await AnyaBotV3.sendMessage(
        msg.chat,
        { image: img, caption: `💻 *Code Card* (${theme}) • ${BRAND}` },
        { quoted: msg },
      );
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "beautify",
      alias: ["jsbeautify"],
      category: "tools",
      react: "🪄",
      usage: "<code> or reply to code",
      desc: "Format/indent minified JS, JSON, CSS, or script text cleanly.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const code = (args.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "").trim();
      if (!code) {
        return { executed: false, metadata: await msg.reply(`🪄 Usage: \`${prefix}beautify const a=1;function f(){return a;}\``) };
      }
      const formatted = simpleBeautifyCode(code);
      if (formatted.length > 3500) {
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { document: Buffer.from(formatted, "utf8"), mimetype: "text/plain", fileName: "beautified.js", caption: `🪄 *Formatted Code* • ${BRAND}` },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      }
      return { executed: true, metadata: await msg.reply(`🪄 *Formatted Code*\n\`\`\`js\n${formatted}\n\`\`\``) };
    },
  ),

  cmd(
    {
      name: "npm",
      alias: ["npmjs"],
      category: "search",
      react: "📦",
      usage: "<package name>",
      desc: "Inspect live npm package metadata, latest version, and install command.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const pkg = args.join(" ").trim();
      if (!pkg) {
        return { executed: false, metadata: await msg.reply(`📦 Usage: \`${prefix}npm axios\``) };
      }
      try {
        const r = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, {
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          return { executed: false, metadata: await msg.reply(`❎ Package \`${pkg}\` not found on npm (HTTP ${r.status}).`) };
        }
        const d = await r.json();
        const depsCount = Object.keys(d.dependencies || {}).length;
        const text = [
          `📦 *NPM PACKAGE INFO* • ${BRAND}`,
          ``,
          `• *Name:* ${d.name}`,
          `• *Version:* \`${d.version}\``,
          `• *License:* ${d.license || "N/A"}`,
          `• *Dependencies:* ${depsCount}`,
          `• *Description:* ${d.description || "No description"}`,
          `• *Install:* \`npm i ${d.name}\``,
          `• *Link:* https://www.npmjs.com/package/${d.name}`,
        ].join("\n");
        return { executed: true, metadata: await msg.reply(text) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ npm lookup failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "quake",
      alias: ["gempa"],
      category: "search",
      react: "🌋",
      desc: "Show the latest global M4.5+ earthquakes from live USGS feed.",
    },
    async (AnyaBotV3, msg) => {
      try {
        const r = await fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson", {
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) throw new Error(`USGS HTTP ${r.status}`);
        const data = await r.json();
        const features = (data?.features || []).slice(0, 5);
        if (!features.length) {
          return { executed: true, metadata: await msg.reply(`🌋 No recent M4.5+ earthquakes reported in the past 24h.`) };
        }
        const rows = features.map((f, idx) => {
          const p = f.properties || {};
          const coords = f.geometry?.coordinates || [];
          const when = p.time ? new Date(p.time).toUTCString() : "N/A";
          return `${idx + 1}. *M${Number(p.mag || 0).toFixed(1)}* — ${p.place || "Unknown"}\n   Depth: ${coords[2] ?? "?"} km • ${when}`;
        });
        return {
          executed: true,
          metadata: await msg.reply(`🌋 *LIVE USGS EARTHQUAKES (M4.5+)*\n\n${rows.join("\n\n")}\n\n> ${BRAND}`),
        };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Quake feed error: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "countryinfo",
      alias: ["country"],
      category: "search",
      react: "🌍",
      usage: "<country name or code>",
      desc: "Look up country capital, region, currency, languages, and coordinates.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const q = args.join(" ").trim().toLowerCase();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🌍 Usage: \`${prefix}countryinfo Japan\``) };
      }
      try {
        if (!countryDatasetCache) {
          const r = await fetch("https://cdn.jsdelivr.net/npm/world-countries@5/countries.json", {
            signal: AbortSignal.timeout(15000),
          });
          if (!r.ok) throw new Error(`Dataset HTTP ${r.status}`);
          countryDatasetCache = await r.json();
        }
        const match =
          countryDatasetCache.find(
            (c) =>
              c.cca2?.toLowerCase() === q ||
              c.cca3?.toLowerCase() === q ||
              c.name?.common?.toLowerCase() === q ||
              c.name?.official?.toLowerCase() === q,
          ) ||
          countryDatasetCache.find(
            (c) =>
              c.name?.common?.toLowerCase().includes(q) ||
              c.name?.official?.toLowerCase().includes(q),
          );
        if (!match) {
          return { executed: false, metadata: await msg.reply(`❎ Country not found: *${args.join(" ")}*`) };
        }
        const langs = Object.values(match.languages || {}).join(", ") || "N/A";
        const currs = Object.entries(match.currencies || {})
          .map(([code, v]) => `${v.name} (${v.symbol || code})`)
          .join(", ") || "N/A";
        const text = [
          `${match.flag || "🌍"} *${match.name?.common || q}* (${match.name?.official || ""})`,
          ``,
          `• *ISO Code:* ${match.cca2} / ${match.cca3}`,
          `• *Capital:* ${(match.capital || []).join(", ") || "N/A"}`,
          `• *Region:* ${match.region || "N/A"}${match.subregion ? ` (${match.subregion})` : ""}`,
          `• *Languages:* ${langs}`,
          `• *Currencies:* ${currs}`,
          `• *Area:* ${Number(match.area || 0).toLocaleString()} km²`,
          `• *Borders:* ${(match.borders || []).join(", ") || "None / Island"}`,
          ``,
          `> ${BRAND}`,
        ].join("\n");
        return { executed: true, metadata: await msg.reply(text) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Country lookup failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "spotify",
      alias: ["spotifysearch"],
      category: "downloader",
      react: "🎧",
      usage: "<song name or artist>",
      desc: "Look up track metadata & cover art and immediately send MP3 audio.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const q = args.join(" ").trim();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🎧 Usage: \`${prefix}spotify Blinding Lights\``) };
      }
      const wait = await msg.reply(`🎧 *Searching track:* ${q}...`);
      try {
        const metaList = await searchItunesMeta(q, 3);
        const top = metaList[0] || null;
        const searchTitle = top?.title || q;
        await msg.edit(`⬇️ *Downloading MP3:* ${searchTitle}`, { key: wait?.key }).catch(() => {});
        const dl = await downloadYoutubeAudioSmart("", {
          query: searchTitle,
          title: searchTitle,
          channel: top?.artist,
          duration: top?.duration,
          thumbnail: top?.thumbnail,
          explicitUrl: false,
        });
        if (!dl.success || !dl.buffer?.length) {
          return {
            executed: false,
            metadata: await msg.edit(`❎ Could not fetch audio: ${dl.error || "Not found"}`, { key: wait?.key }),
          };
        }
        const thumbBuf = await fetchThumbnailBuffer(dl.thumbnail || top?.thumbnail);
        const fileName = `${searchTitle.replace(/[^\w\s-]/g, "").trim().slice(0, 60) || "track"}.mp3`;
        const metaCaption = `🎧 *${dl.title || searchTitle}*\n> ${dl.channel || BRAND}${top?.album ? ` • ${top.album}` : ""} • ${BRAND}`;
        if (thumbBuf) {
          await AnyaBotV3.sendMessage(
            msg.chat,
            { image: thumbBuf, caption: metaCaption },
            { quoted: msg },
          ).catch(() => {});
        }
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          {
            audio: dl.buffer,
            mimetype: "audio/mpeg",
            fileName,
            ptt: false,
          },
          { quoted: msg },
        );
        await msg.edit(`✅ *Sent:* ${dl.title || searchTitle}`, { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Track error: ${err?.message || err}`, { key: wait?.key }),
        };
      }
    },
  ),
];
