import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  downloadContentFromMessage,
  extractMessageContent,
  getContentType,
} from "@queenanya/baileys";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { TEMP_DIR } from "#core/paths.js";
import { makeStickerV2 } from "#services/sticker.js";

if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);

/* ─────────────────────────── SHARED HELPERS ─────────────────────────── */
async function gifBufferToMp4(gifBuffer) {
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const inGif = path.join(TEMP_DIR, `atlas_in_${id}.gif`);
  const outMp4 = path.join(TEMP_DIR, `atlas_out_${id}.mp4`);
  try {
    await fs.writeFile(inGif, gifBuffer);
    await new Promise((resolve, reject) => {
      ffmpeg(inGif)
        .outputOptions([
          "-movflags faststart",
          "-pix_fmt yuv420p",
          "-vf scale=trunc(iw/2)*2:trunc(ih/2)*2",
        ])
        .noAudio()
        .format("mp4")
        .on("end", resolve)
        .on("error", reject)
        .save(outMp4);
    });
    return await fs.readFile(outMp4);
  } finally {
    await fs.unlink(inGif).catch(() => {});
    await fs.unlink(outMp4).catch(() => {});
  }
}

async function fetchBufferStrict(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
      ...headers,
    },
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("Empty response body");
  return { buf, contentType: String(res.headers.get("content-type") || "") };
}

function safeEvaluateMath(expr) {
  const cleaned = String(expr || "")
    .replace(/\^/g, "**")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/π/gi, "Math.PI")
    .replace(/\bpi\b/gi, "Math.PI")
    .replace(/\bsqrt\b/gi, "Math.sqrt")
    .replace(/\babs\b/gi, "Math.abs")
    .replace(/\bpow\b/gi, "Math.pow")
    .replace(/\bsin\b/gi, "Math.sin")
    .replace(/\bcos\b/gi, "Math.cos")
    .replace(/\btan\b/gi, "Math.tan")
    .replace(/\blog\b/gi, "Math.log10")
    .replace(/\bln\b/gi, "Math.log")
    .replace(/\bround\b/gi, "Math.round")
    .replace(/\bfloor\b/gi, "Math.floor")
    .replace(/\bceil\b/gi, "Math.ceil")
    .trim();

  // Only permit numbers, operators, whitespace, parens, commas, decimals, and safe Math.* identifiers
  const stripped = cleaned.replace(/Math\.(PI|sqrt|abs|pow|sin|cos|tan|log10|log|round|floor|ceil)/g, "");
  if (!cleaned || !/^[0-9+\-*/%().,\s]+$/.test(stripped)) {
    throw new Error("Only arithmetic and Math functions (sqrt, sin, cos, tan, log, abs, pow, pi) are allowed.");
  }
  const fn = new Function(`"use strict"; return (${cleaned});`);
  const val = fn();
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new Error("Expression did not evaluate to a finite number.");
  }
  return val;
}

/* ─────────────────────────── ATLAS AI CANVAS LOGO ENGINE ─────────────────────────── */
const LOGO_STYLES = {
  "3dneon": { q: "neon cyberpunk dark", colors: ["#00f5ff", "#7b2cbf", "#ff006e"] },
  "3dspace": { q: "galaxy cosmic nebula", colors: ["#4cc9f0", "#4361ee", "#f72585"] },
  "3dchristmas": { q: "christmas snow glow", colors: ["#ff4d6d", "#ffd166", "#06d6a0"] },
  "3dstone": { q: "dark stone texture", colors: ["#e5e5e5", "#a3a3a3", "#525252"] },
  blackpink: { q: "pink neon dark", colors: ["#ff4da6", "#ff85c1", "#1a1a2e"] },
  blood: { q: "dark red splash", colors: ["#ff002b", "#a1001c", "#ff5c77"] },
  bokeh: { q: "bokeh night lights", colors: ["#ffd166", "#ef476f", "#118ab2"] },
  candy: { q: "colorful candy pastel", colors: ["#ff70a6", "#ff9770", "#70d6ff"] },
  carbon: { q: "carbon fiber dark", colors: ["#f8fafc", "#94a3b8", "#38bdf8"] },
  chocolate: { q: "chocolate dark texture", colors: ["#f59e0b", "#b45309", "#fde68a"] },
  circuit: { q: "circuit board cyber", colors: ["#00ff87", "#00c9ff", "#60efff"] },
  deepsea: { q: "deep ocean underwater", colors: ["#00b4d8", "#0077b6", "#90e0ef"] },
  demon: { q: "devil fire dark", colors: ["#ff1e00", "#ff7b00", "#9e0059"] },
  dropwater: { q: "water droplets blue", colors: ["#38bdf8", "#0284c7", "#bae6fd"] },
  glitch2: { q: "glitch rgb cyber", colors: ["#00fff5", "#ff0055", "#ffffff"] },
  glitch3: { q: "cyberpunk matrix glitch", colors: ["#39ff14", "#00f5d4", "#f15bb5"] },
  graffiti: { q: "graffiti street wall", colors: ["#ffbe0b", "#fb5607", "#8338ec"] },
  holographic: { q: "holographic iridescent", colors: ["#ff99c8", "#a9def9", "#d0f4de"] },
  joker: { q: "dark neon purple green", colors: ["#a855f7", "#22c55e", "#f43f5e"] },
  lion: { q: "lion gold dark", colors: ["#fbbf24", "#f59e0b", "#fef08a"] },
  magma: { q: "lava fire volcano", colors: ["#ff4500", "#ff8c00", "#ffd700"] },
  matrix: { q: "matrix green code", colors: ["#00ff41", "#008f11", "#80ff72"] },
  neondevil: { q: "neon red dark", colors: ["#ff003c", "#ff5900", "#ff9e00"] },
  neongreen: { q: "neon green laser", colors: ["#22ff00", "#00e5a3", "#a3ffac"] },
  neonlight: { q: "neon light city", colors: ["#f72585", "#7209b7", "#4cc9f0"] },
  papercut: { q: "minimalist dark paper", colors: ["#f1f5f9", "#cbd5e1", "#64748b"] },
  pencil: { q: "sketch monochrome dark", colors: ["#e2e8f0", "#94a3b8", "#f8fafc"] },
  scifi: { q: "futuristic sci fi space", colors: ["#06b6d4", "#3b82f6", "#a855f7"] },
  thunder: { q: "thunder lightning storm", colors: ["#38bdf8", "#818cf8", "#facc15"] },
  wolf: { q: "dark wolf night", colors: ["#cbd5e1", "#60a5fa", "#f8fafc"] },
};

async function renderAtlasLogo(styleKey, rawText) {
  const cfg = LOGO_STYLES[styleKey] || LOGO_STYLES["3dneon"];
  const [mainRaw, subRaw = ""] = String(rawText).split("|");
  const mainText = (mainRaw || Cg.BOT_NAME).trim();
  const subText = subRaw.trim();

  const width = 1200;
  const height = 600;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  let bgLoaded = false;
  try {
    const api = "54164246-c83b8dee398b874d43650c040";
    const res = await fetch(
      `https://pixabay.com/api/?key=${api}&q=${encodeURIComponent(cfg.q)}&image_type=photo&orientation=horizontal&per_page=20`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (res.ok) {
      const json = await res.json();
      const hits = json?.hits || [];
      if (hits.length) {
        const pick = hits[Math.floor(Math.random() * hits.length)];
        const { buf } = await fetchBufferStrict(pick.largeImageURL);
        const img = await loadImage(buf);
        ctx.drawImage(img, 0, 0, width, height);
        bgLoaded = true;
      }
    }
  } catch {
    bgLoaded = false;
  }

  if (!bgLoaded) {
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, "#050507");
    bgGrad.addColorStop(0.5, "#0d0f14");
    bgGrad.addColorStop(1, "#030305");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.fillStyle = "rgba(0,0,0,0.58)";
  ctx.fillRect(0, 0, width, height);

  // Subtle iOS glassmorphic particle shimmer
  for (let i = 0; i < 45; i++) {
    ctx.beginPath();
    ctx.arc(Math.random() * width, Math.random() * height, Math.random() * 2.5 + 0.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fill();
  }

  const textGrad = ctx.createLinearGradient(0, 0, width, 0);
  textGrad.addColorStop(0, cfg.colors[0]);
  textGrad.addColorStop(0.5, cfg.colors[1]);
  textGrad.addColorStop(1, cfg.colors[2]);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  let fontSize = 112;
  if (mainText.length > 14) fontSize = 84;
  if (mainText.length > 22) fontSize = 60;

  ctx.font = `bold ${fontSize}px Arial`;
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 10;
  ctx.strokeText(mainText, width / 2, height / 2 - (subText ? 20 : 0));
  ctx.shadowColor = cfg.colors[0];
  ctx.shadowBlur = 42;
  ctx.fillStyle = textGrad;
  ctx.fillText(mainText, width / 2, height / 2 - (subText ? 20 : 0));
  ctx.shadowBlur = 0;

  if (subText) {
    ctx.font = "bold 38px Arial";
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillText(subText, width / 2, height / 2 + 88);
  }

  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, width - 36, height - 36);
  ctx.font = "22px Arial";
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.fillText(Cg.BOT_NAME, width - 160, height - 38);

  return canvas.toBuffer("image/png");
}

const handleLogoStyleCmd = (styleName) => async (AnyaBotV3, msg, { args, prefix, command }) => {
  const raw = args.join(" ").trim();
  if (!raw) {
    return {
      executed: false,
      metadata: await msg.reply(`🎨 Provide text!\n> Example: \`${prefix + command} ANYEN | AScloud\``),
    };
  }
  const wait = await msg.reply(`🎨 Rendering *${styleName.toUpperCase()}* logo...`);
  try {
    const buf = await renderAtlasLogo(styleName, raw);
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      { image: buf, caption: `🎨 *${styleName.toUpperCase()} LOGO* • ${Cg.BOT_NAME}` },
      { quoted: msg },
    );
    await msg.delete(wait?.key).catch(() => {});
    return { executed: true, metadata: sent };
  } catch (err) {
    return {
      executed: false,
      metadata: await msg.edit(`❎ Logo failed: ${err?.message || err}`, { key: wait?.key }),
    };
  }
};

/* ─────────────────────────── ATLAS ANIME REACTIONS ─────────────────────────── */
const REACTION_VERBS = {
  bite: "bit",
  blush: "blushed at",
  bonk: "bonked",
  bully: "is bullying",
  cringe: "cringed at",
  cry: "cried in front of",
  cuddle: "is cuddling",
  dance: "is dancing with",
  glomp: "glomped",
  handhold: "is holding hands with",
  happy: "is happy with",
  highfive: "high-fived",
  hug: "is hugging",
  kill: "wasted",
  kiss: "kissed",
  lick: "licked",
  nom: "is nomming on",
  pat: "is patting",
  poke: "poked",
  slap: "slapped",
  smile: "smiled at",
  smug: "smugged at",
  wave: "waved at",
  wink: "winked at",
  yeet: "yeeted",
};

async function runAtlasReaction(AnyaBotV3, msg, action) {
  const verb = REACTION_VERBS[action] || action;
  const senderNum = String(msg.sender || "").split(":")[0].split("@")[0];
  const targets = [...(msg.mentions || [])];
  if (msg.quoted?.sender && !targets.includes(msg.quoted.sender)) {
    targets.push(msg.quoted.sender);
  }
  const targetJid = targets[0];
  const caption = targetJid
    ? `*@${senderNum}* ${verb} *@${String(targetJid).split(":")[0].split("@")[0]}*`
    : `*@${senderNum}* ${verb} everyone!`;
  const mentions = targetJid ? [msg.sender, targetJid] : [msg.sender];

  try {
    const res = await fetch(`https://api.waifu.pics/sfw/${encodeURIComponent(action)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data?.url) throw new Error("No GIF URL");
    const { buf } = await fetchBufferStrict(data.url);
    const mp4 = await gifBufferToMp4(buf);
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      { video: mp4, gifPlayback: true, caption, mentions },
      { quoted: msg },
    );
    return { executed: true, metadata: sent };
  } catch {
    const sent = await msg.reply(caption, { mentions });
    return { executed: true, metadata: sent };
  }
}

// Reaction commands invoke runAtlasReaction directly so every trigger is statically discoverable.

/* ─────────────────────────── ATLAS MULTI-LANG TTS HELPER ─────────────────────────── */
async function sendGoogleTts(AnyaBotV3, msg, text, langCode, label) {
  const clean = String(text || "").trim().slice(0, 200);
  if (!clean) {
    return { executed: false, metadata: await msg.reply(`🗣️ Provide text (up to 200 chars) to speak in ${label}!`) };
  }
  try {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(clean)}&tl=${encodeURIComponent(langCode)}&client=tw-ob`;
    const { buf } = await fetchBufferStrict(url, { Referer: "https://translate.google.com/" });
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      { audio: buf, mimetype: "audio/mpeg", ptt: true },
      { quoted: msg },
    );
    return { executed: true, metadata: sent };
  } catch (err) {
    return { executed: false, metadata: await msg.reply(`❎ ${label} TTS failed: ${err?.message || err}`) };
  }
}

const handleTtsCmd = (langCode, label) => (AnyaBotV3, msg, { args }) => {
  const txt = args.join(" ").trim() || msg.quoted?.text || "";
  return sendGoogleTts(AnyaBotV3, msg, txt, langCode, label);
};

export default [
  /* ─────────────────────────── VIEW-ONCE REVIVER ─────────────────────────── */
  cmd(
    {
      name: "revive",
      alias: ["vo", "antivo", "revealvo"],
      react: "👁️",
      category: "tools",
      exp: 25,
      desc: "Download and reveal any replied View-Once image, video, or audio.",
    },
    async (AnyaBotV3, msg) => {
      if (!msg.quoted) {
        return { executed: false, metadata: await msg.reply("👁️ Reply to a *view-once* photo, video, or voice note!") };
      }
      try {
        const rawMsg = msg.msg?.contextInfo?.quotedMessage || msg.quoted?.message || msg.quoted?.fakeObj?.message;
        let buffer = null;
        let mediaKind = msg.quoted.type;
        let origCaption = "";

        if (rawMsg) {
          const outerType = getContentType(rawMsg);
          const isWrapped =
            outerType === "viewOnceMessage" ||
            outerType === "viewOnceMessageV2" ||
            outerType === "viewOnceMessageV2Extension";
          const unwrapped = isWrapped ? extractMessageContent(rawMsg) : rawMsg;
          const innerType = getContentType(unwrapped);
          const innerNode = unwrapped?.[innerType];
          origCaption = innerNode?.caption || "";
          if (innerNode?.url && /image|video|audio/.test(innerType || "")) {
            const dlKind = innerType.includes("image") ? "image" : innerType.includes("video") ? "video" : "audio";
            mediaKind = dlKind;
            const stream = await downloadContentFromMessage(innerNode, dlKind);
            const chunks = [];
            for await (const ch of stream) chunks.push(ch);
            buffer = Buffer.concat(chunks);
          }
        }

        if (!buffer?.length && typeof msg.quoted.download === "function") {
          buffer = await msg.quoted.download();
        }
        if (!buffer?.length) {
          return { executed: false, metadata: await msg.reply("❌ Could not download view-once media (it may have expired).") };
        }

        const cap = `👁️ *View Once Revived*${origCaption ? `\n\n${origCaption}` : ""}\n\n> ${Cg.BOT_NAME}`;
        const payload =
          mediaKind === "video"
            ? { video: buffer, caption: cap }
            : mediaKind === "audio"
              ? { audio: buffer, mimetype: "audio/mpeg", ptt: false }
              : { image: buffer, caption: cap };

        const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted: msg });
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Revive failed: ${err?.message || err}`) };
      }
    },
  ),

  /* ─────────────────────────── UNIFIED LOGO & STYLE COMMANDS ─────────────────────────── */
  cmd(
    {
      name: "logo",
      alias: ["makelogo", "gfx"],
      react: "🎨",
      category: "maker",
      exp: 30,
      usage: "<style> <text> | [tagline]",
      desc: "Generate 30+ Atlas-MD styled HD canvas logos (e.g. logo 3dneon ANYEN | AScloud).",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      if (args.length < 2 || !LOGO_STYLES[args[0]?.toLowerCase()]) {
        const stylesList = Object.keys(LOGO_STYLES).map((s) => `\`${s}\``).join(", ");
        return {
          executed: false,
          metadata: await msg.reply(
            `🎨 *${Cg.BOT_NAME} • ATLAS LOGO MAKER*\n\n` +
              `*Usage:* \`${prefix + command} <style> <text> | [tagline]\`\n` +
              `*Example:* \`${prefix + command} 3dneon ANYEN | AScloud\`\n\n` +
              `*Available Styles (${Object.keys(LOGO_STYLES).length}):*\n${stylesList}`,
          ),
        };
      }
      const style = args[0].toLowerCase();
      const raw = args.slice(1).join(" ").trim();
      const wait = await msg.reply(`🎨 Rendering *${style.toUpperCase()}* logo...`);
      try {
        const buf = await renderAtlasLogo(style, raw);
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { image: buf, caption: `🎨 *${style.toUpperCase()} LOGO* • ${Cg.BOT_NAME}` },
          { quoted: msg },
        );
        await msg.delete(wait?.key).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Logo failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd({ name: "3dneon", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a 3D neon canvas logo." }, handleLogoStyleCmd("3dneon")),
  cmd({ name: "3dspace", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a 3D space canvas logo." }, handleLogoStyleCmd("3dspace")),
  cmd({ name: "blackpink", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a Blackpink neon canvas logo." }, handleLogoStyleCmd("blackpink")),
  cmd({ name: "carbon", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a dark carbon fiber canvas logo." }, handleLogoStyleCmd("carbon")),
  cmd({ name: "circuit", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a cyber circuit board canvas logo." }, handleLogoStyleCmd("circuit")),
  cmd({ name: "demon", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a dark demon fire canvas logo." }, handleLogoStyleCmd("demon")),
  cmd({ name: "glitch2", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate an RGB glitch canvas logo." }, handleLogoStyleCmd("glitch2")),
  cmd({ name: "graffiti", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a street graffiti canvas logo." }, handleLogoStyleCmd("graffiti")),
  cmd({ name: "holographic", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a holographic canvas logo." }, handleLogoStyleCmd("holographic")),
  cmd({ name: "joker", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a dark Joker neon canvas logo." }, handleLogoStyleCmd("joker")),
  cmd({ name: "lion", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a golden lion canvas logo." }, handleLogoStyleCmd("lion")),
  cmd({ name: "magma", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a molten magma canvas logo." }, handleLogoStyleCmd("magma")),
  cmd({ name: "matrix", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a Matrix code canvas logo." }, handleLogoStyleCmd("matrix")),
  cmd({ name: "neondevil", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a neon devil canvas logo." }, handleLogoStyleCmd("neondevil")),
  cmd({ name: "neongreen", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a neon green laser canvas logo." }, handleLogoStyleCmd("neongreen")),
  cmd({ name: "neonlight", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a neon light city canvas logo." }, handleLogoStyleCmd("neonlight")),
  cmd({ name: "scifi", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a futuristic sci-fi canvas logo." }, handleLogoStyleCmd("scifi")),
  cmd({ name: "thunder", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a lightning thunder canvas logo." }, handleLogoStyleCmd("thunder")),
  cmd({ name: "wolf", react: "🎨", category: "maker", exp: 30, usage: "<text> | [tag]", desc: "Generate a night wolf canvas logo." }, handleLogoStyleCmd("wolf")),

  /* ─────────────────────────── REACTION COMMANDS ─────────────────────────── */
  cmd(
    {
      name: "reaction",
      react: "🎭",
      category: "fun",
      exp: 10,
      usage: "<action> [@user]",
      desc: "List or trigger 25 anime reaction GIFs from Atlas-MD.",
    },
    async (AnyaBotV3, msg, { args, prefix }) => {
      const action = String(args[0] || "").toLowerCase();
      if (!action || !REACTION_VERBS[action]) {
        const list = Object.keys(REACTION_VERBS).map((k) => `\`${prefix}${k}\``).join(", ");
        return {
          executed: false,
          metadata: await msg.reply(`🎭 *${Cg.BOT_NAME} • ANIME REACTIONS*\n\n${list}\n\n> _Tag or reply to someone to target them._`),
        };
      }
      return runAtlasReaction(AnyaBotV3, msg, action);
    },
  ),

  cmd({ name: "bite", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime bite GIF reaction." }, (b, m) => runAtlasReaction(b, m, "bite")),
  cmd({ name: "blush", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime blush GIF reaction." }, (b, m) => runAtlasReaction(b, m, "blush")),
  cmd({ name: "bonk", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime bonk GIF reaction." }, (b, m) => runAtlasReaction(b, m, "bonk")),
  cmd({ name: "bully", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime bully GIF reaction." }, (b, m) => runAtlasReaction(b, m, "bully")),
  cmd({ name: "cringe", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime cringe GIF reaction." }, (b, m) => runAtlasReaction(b, m, "cringe")),
  cmd({ name: "cry", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime cry GIF reaction." }, (b, m) => runAtlasReaction(b, m, "cry")),
  cmd({ name: "cuddle", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime cuddle GIF reaction." }, (b, m) => runAtlasReaction(b, m, "cuddle")),
  cmd({ name: "dance", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime dance GIF reaction." }, (b, m) => runAtlasReaction(b, m, "dance")),
  cmd({ name: "glomp", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime glomp GIF reaction." }, (b, m) => runAtlasReaction(b, m, "glomp")),
  cmd({ name: "handhold", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime handhold GIF reaction." }, (b, m) => runAtlasReaction(b, m, "handhold")),
  cmd({ name: "happy", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime happy GIF reaction." }, (b, m) => runAtlasReaction(b, m, "happy")),
  cmd({ name: "highfive", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime highfive GIF reaction." }, (b, m) => runAtlasReaction(b, m, "highfive")),
  cmd({ name: "hug", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime hug GIF reaction." }, (b, m) => runAtlasReaction(b, m, "hug")),
  cmd({ name: "kill", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime wasted/kill GIF reaction." }, (b, m) => runAtlasReaction(b, m, "kill")),
  cmd({ name: "kiss", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime kiss GIF reaction." }, (b, m) => runAtlasReaction(b, m, "kiss")),
  cmd({ name: "lick", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime lick GIF reaction." }, (b, m) => runAtlasReaction(b, m, "lick")),
  cmd({ name: "nom", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime nom GIF reaction." }, (b, m) => runAtlasReaction(b, m, "nom")),
  cmd({ name: "pat", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime pat GIF reaction." }, (b, m) => runAtlasReaction(b, m, "pat")),
  cmd({ name: "poke", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime poke GIF reaction." }, (b, m) => runAtlasReaction(b, m, "poke")),
  cmd({ name: "slap", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime slap GIF reaction." }, (b, m) => runAtlasReaction(b, m, "slap")),
  cmd({ name: "smile", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime smile GIF reaction." }, (b, m) => runAtlasReaction(b, m, "smile")),
  cmd({ name: "smug", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime smug GIF reaction." }, (b, m) => runAtlasReaction(b, m, "smug")),
  cmd({ name: "wave", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime wave GIF reaction." }, (b, m) => runAtlasReaction(b, m, "wave")),
  cmd({ name: "wink", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime wink GIF reaction." }, (b, m) => runAtlasReaction(b, m, "wink")),
  cmd({ name: "yeet", react: "🎭", category: "fun", exp: 15, usage: "[@user]", desc: "Anime yeet GIF reaction." }, (b, m) => runAtlasReaction(b, m, "yeet")),

  /* ─────────────────────────── PICTURES & SEARCHES ─────────────────────────── */
  cmd(
    {
      name: "ppcouple",
      alias: ["couplepp"],
      react: "💞",
      category: "search",
      exp: 20,
      desc: "Fetch a matching couple profile picture pair (for Him & Her).",
    },
    async (AnyaBotV3, msg) => {
      try {
        const res = await fetch("https://couple-pfp-api.vercel.app/api/v1/couplepfp", {
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data?.male || !data?.female) throw new Error("Incomplete couple data");
        const mBuf = (await fetchBufferStrict(data.male)).buf;
        const fBuf = (await fetchBufferStrict(data.female)).buf;
        await AnyaBotV3.sendMessage(msg.chat, { image: mBuf, caption: `💞 *For Him* • ${Cg.BOT_NAME}` }, { quoted: msg });
        const sent = await AnyaBotV3.sendMessage(msg.chat, { image: fBuf, caption: `💞 *For Her* • ${Cg.BOT_NAME}` }, { quoted: msg });
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Couple PP unavailable right now: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "gig",
      react: "🖼️",
      category: "search",
      exp: 20,
      usage: "<search query>",
      desc: "Fast Bing web image search (Atlas-MD pictures engine).",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const q = args.join(" ").trim();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🖼️ Provide a search query!\n> Example: \`${prefix + command} minimalist black car\``) };
      }
      try {
        const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&first=1&count=15&tsc=ImageBasicHover`;
        const res = await fetch(bingUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36" },
          signal: AbortSignal.timeout(10000),
        });
        const html = await res.text();
        const urls = [...html.matchAll(/&quot;murl&quot;:&quot;(https?:\/\/[^&]+)&quot;/g)].map((m) => m[1]);
        if (!urls.length) return { executed: false, metadata: await msg.reply(`❌ No images found for *${q}*.`) };
        for (const u of urls.slice(0, 6)) {
          try {
            const { buf } = await fetchBufferStrict(u);
            const sent = await AnyaBotV3.sendMessage(msg.chat, { image: buf, caption: `🖼️ *${q}* • ${Cg.BOT_NAME}` }, { quoted: msg });
            return { executed: true, metadata: sent };
          } catch {
            // try next candidate
          }
        }
        return { executed: false, metadata: await msg.reply("❌ Found image URLs but none were reachable.") };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Image search failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "wallpaper",
      alias: ["wall"],
      react: "🌆",
      category: "search",
      exp: 20,
      usage: "<topic>",
      desc: "Search crisp HD wallpapers.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const q = args.join(" ").trim();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🌆 Provide a topic!\n> Example: \`${prefix + command} amoled black\``) };
      }
      try {
        const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(`${q} 4k wallpaper hd`)}&first=1&count=15&qft=+filterui:imagesize-wallpaper`;
        const res = await fetch(bingUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36" },
          signal: AbortSignal.timeout(10000),
        });
        const html = await res.text();
        const urls = [...html.matchAll(/&quot;murl&quot;:&quot;(https?:\/\/[^&]+)&quot;/g)].map((m) => m[1]);
        if (!urls.length) return { executed: false, metadata: await msg.reply(`❌ No wallpapers found for *${q}*.`) };
        for (const u of urls.slice(0, 6)) {
          try {
            const { buf } = await fetchBufferStrict(u);
            const sent = await AnyaBotV3.sendMessage(msg.chat, { image: buf, caption: `🌆 *HD Wallpaper:* ${q}\n> ${Cg.BOT_NAME}` }, { quoted: msg });
            return { executed: true, metadata: sent };
          } catch {
            // next
          }
        }
        return { executed: false, metadata: await msg.reply("❌ Could not download any wallpaper right now.") };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Wallpaper search failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "stickersearch",
      alias: ["getsticker"],
      react: "🧧",
      category: "sticker",
      exp: 25,
      usage: "<keyword>",
      desc: "Search a meme/character image and instantly turn it into a WhatsApp sticker.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const q = args.join(" ").trim();
      if (!q) {
        return { executed: false, metadata: await msg.reply(`🧧 Provide a sticker search term!\n> Example: \`${prefix + command} cat meme\``) };
      }
      try {
        const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(`${q} sticker png`)}&first=1&count=12`;
        const res = await fetch(bingUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36" },
          signal: AbortSignal.timeout(10000),
        });
        const html = await res.text();
        const urls = [...html.matchAll(/&quot;murl&quot;:&quot;(https?:\/\/[^&]+)&quot;/g)].map((m) => m[1]);
        for (const u of urls.slice(0, 5)) {
          try {
            const { buf } = await fetchBufferStrict(u);
            const stickerBuf = await makeStickerV2(buf, {
              packname: Cg.STICKER_PACK_NAME || Cg.BOT_NAME,
              author: Cg.STICKER_AUTHOR_NAME || Cg.BOT_NAME,
              resizeMode: "full",
              quality: 80,
            });
            const sent = await AnyaBotV3.sendMessage(msg.chat, { sticker: stickerBuf }, { quoted: msg });
            return { executed: true, metadata: sent };
          } catch {
            // try next
          }
        }
        return { executed: false, metadata: await msg.reply(`❌ No usable stickers found for *${q}*.`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Sticker search failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "github",
      alias: ["gh", "ghuser"],
      react: "🐙",
      category: "search",
      exp: 15,
      usage: "<username>",
      desc: "Look up any GitHub user profile, bio, followers, and repo count.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const user = String(args[0] || "").replace(/^@/, "").trim();
      if (!user) {
        return { executed: false, metadata: await msg.reply(`🐙 Provide a GitHub username!\n> Example: \`${prefix + command} FantoX\``) };
      }
      try {
        const res = await fetch(`https://api.github.com/users/${encodeURIComponent(user)}`, {
          headers: { "User-Agent": "ANYEN-Bot" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ GitHub user *${user}* not found (HTTP ${res.status}).`) };
        const d = await res.json();
        const caption = [
          `╭━━━〔 *GITHUB PROFILE* 〕━━━╮`,
          `┃ 👤 *Username:* ${d.login}`,
          `┃ 🏷️ *Name:* ${d.name || "—"}`,
          `┃ 👥 *Followers:* ${d.followers}  •  *Following:* ${d.following}`,
          `┃ 📦 *Public Repos:* ${d.public_repos}`,
          `┃ 📝 *Bio:* ${d.bio || "—"}`,
          `┃ 🔗 *URL:* ${d.html_url}`,
          `╰━━━━━━━━━━━━━━━━━━━━╯`,
        ].join("\n");
        if (d.avatar_url) {
          const { buf } = await fetchBufferStrict(d.avatar_url);
          const sent = await AnyaBotV3.sendMessage(msg.chat, { image: buf, caption }, { quoted: msg });
          return { executed: true, metadata: sent };
        }
        return { executed: true, metadata: await msg.reply(caption) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ GitHub lookup failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "hotwheels",
      alias: ["hw"],
      react: "🏎️",
      category: "fun",
      exp: 20,
      desc: "Fetch a random Hot Wheels collector car card.",
    },
    async (AnyaBotV3, msg) => {
      try {
        const res = await fetch("https://hot-wheels-rugs.onrender.com/api/random", {
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        const cap = [
          `🏎️ *HOT WHEELS COLLECTOR*`,
          ``,
          `▸ *Name:* ${d.name || "Unknown"}`,
          `▸ *Model:* ${d.model || "—"}`,
          `▸ *Series:* ${d.series || "—"}`,
          `▸ *Year:* ${d.year || "—"}`,
        ].join("\n");
        if (d.imgUrl) {
          const { buf } = await fetchBufferStrict(d.imgUrl);
          const sent = await AnyaBotV3.sendMessage(msg.chat, { image: buf, caption: cap }, { quoted: msg });
          return { executed: true, metadata: sent };
        }
        return { executed: true, metadata: await msg.reply(cap) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Hot Wheels API unavailable: ${err?.message || err}`) };
      }
    },
  ),

  /* ─────────────────────────── ATLAS FUN & UTILITIES ─────────────────────────── */
  cmd(
    {
      name: "coinflip",
      alias: ["flipcoin", "toss"],
      react: "🪙",
      category: "fun",
      exp: 10,
      desc: "Flip a virtual coin (Heads or Tails).",
    },
    async (_AnyaBotV3, msg) => {
      const side = Math.random() < 0.5 ? "HEADS" : "TAILS";
      return { executed: true, metadata: await msg.reply(`🪙 *Coin Flip:* *${side}*!`) };
    },
  ),

  cmd(
    {
      name: "dice",
      alias: ["roll"],
      react: "🎲",
      category: "fun",
      exp: 10,
      usage: "[sides]",
      desc: "Roll a fair die (default 6 sides, or up to 1000).",
    },
    async (_AnyaBotV3, msg, { args }) => {
      const sides = Math.min(1000, Math.max(2, Number.parseInt(args[0], 10) || 6));
      const rolled = Math.floor(Math.random() * sides) + 1;
      return { executed: true, metadata: await msg.reply(`🎲 Rolled a *${sides}-sided die* → *${rolled}*!`) };
    },
  ),

  cmd(
    {
      name: "randomfact",
      react: "💡",
      category: "fun",
      exp: 15,
      desc: "Get a random verified interesting fact.",
    },
    async (_AnyaBotV3, msg) => {
      try {
        const res = await fetch("https://uselessfacts.jsph.pl/api/v2/facts/random?language=en", {
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        return { executed: true, metadata: await msg.reply(`💡 *Random Fact:*\n\n${d.text}`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Fact API failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "calc",
      alias: ["calculate"],
      react: "🧮",
      category: "tools",
      exp: 10,
      usage: "<expression>",
      desc: "Safely evaluate arithmetic and scientific math expressions.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const expr = args.join(" ").trim() || msg.quoted?.text || "";
      if (!expr) {
        return {
          executed: false,
          metadata: await msg.reply(`🧮 Provide a math expression!\n> Example: \`${prefix + command} (125 * 4) + sqrt(144)\``),
        };
      }
      try {
        const val = safeEvaluateMath(expr);
        return { executed: true, metadata: await msg.reply(`🧮 *Calculator*\n\n\`${expr}\` = *${val}*`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Invalid math expression: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "gethtml",
      alias: ["fetchhtml"],
      react: "🌐",
      category: "tools",
      exp: 20,
      usage: "[--txt] <url>",
      desc: "Fetch the raw HTML (or plain .txt) source code of any website as a file.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const asTxt = args.some((a) => /^--?txt$/i.test(a));
      const rawUrl = args.find((a) => !/^--?txt$/i.test(a)) || msg.quoted?.text || "";
      if (!rawUrl) {
        return {
          executed: false,
          metadata: await msg.reply(`🌐 Provide a website URL!\n> Example: \`${prefix + command} https://example.com\``),
        };
      }
      const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      try {
        const parsed = new URL(url);
        const res = await fetch(parsed.href, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0" },
          signal: AbortSignal.timeout(12000),
        });
        const html = await res.text();
        const ext = asTxt ? "txt" : "html";
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          {
            document: Buffer.from(html, "utf8"),
            mimetype: asTxt ? "text/plain" : "text/html",
            fileName: `${parsed.hostname}.${ext}`,
            caption: `🌐 *Source fetched:* ${parsed.href}`,
          },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ HTML fetch failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "shorten",
      react: "🔗",
      category: "tools",
      exp: 10,
      usage: "<url>",
      desc: "Shorten any long URL using TinyURL.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const raw = args[0] || msg.quoted?.text || "";
      if (!raw) {
        return { executed: false, metadata: await msg.reply(`🔗 Provide a URL!\n> Example: \`${prefix + command} https://github.com/PikaBotz/AnyaBotV3\``) };
      }
      const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      try {
        const res = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(target)}`, {
          signal: AbortSignal.timeout(8000),
        });
        const shortUrl = await res.text();
        return { executed: true, metadata: await msg.reply(`🔗 *Shortened URL*\n\n▸ *Original:* ${target}\n▸ *Short:* ${shortUrl}`) };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Shorten failed: ${err?.message || err}`) };
      }
    },
  ),

  /* ─────────────────────────── ATLAS MULTI-LANGUAGE TTS ─────────────────────────── */
  cmd({ name: "sayhindi", react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as a Hindi voice note." }, handleTtsCmd("hi", "Hindi")),
  cmd({ name: "sayjapanese", alias: ["sayja"], react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as a Japanese voice note." }, handleTtsCmd("ja", "Japanese")),
  cmd({ name: "saykorean", react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as a Korean voice note." }, handleTtsCmd("ko", "Korean")),
  cmd({ name: "saychinese", react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as a Chinese voice note." }, handleTtsCmd("zh-TW", "Chinese")),
  cmd({ name: "saybangla", alias: ["saybengali"], react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as a Bengali voice note." }, handleTtsCmd("bn", "Bengali")),
  cmd({ name: "sayindo", react: "🗣️", category: "tools", exp: 15, usage: "<text>", desc: "Speak text as an Indonesian voice note." }, handleTtsCmd("id", "Indonesian")),
];
