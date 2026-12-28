import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import pino from "pino";
import QRCode from "qrcode";
import { Boom } from "@hapi/boom";
import {
  makeWASocket,
  DisconnectReason,
  Browsers,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from "@queenanya/baileys";
import {
  LOCAL_SESSION_ID,
  saveLocalSessionBackup,
  clearLocalSessionBackup,
} from "./db-store.mjs";
import {
  packDirectoryFiles,
  unpackDirectoryFiles,
  saveEncryptedCheckpoint,
  loadEncryptedCheckpoint,
} from "./crypto-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const BOT_SRC_DIR = path.join(REPO_ROOT, "bot");
const SLOTS_ROOT = path.join(REPO_ROOT, "runtime", "slots");
const STATE_DIR = path.join(REPO_ROOT, "state");
const SESSIONS_ENC_FILE = path.join(STATE_DIR, "sessions.enc");
const RUNNER_SRC = path.join(__dirname, "slot-runner.mjs");

const PORT = Number(process.env.PORT) || 8095;
const MAX_SLOTS = Math.max(1, Math.min(25, Number(process.env.MAX_SLOTS) || 15));
const BASE_BOT_PORT = 9100;
const HUB_RELAY_SECRET = String(process.env.HUB_RELAY_SECRET || "").trim();
const HUB_SESSION_KEY = String(process.env.HUB_SESSION_KEY || "").trim();
const RESTART_INTERVAL_SEC = Number(process.env.RESTART_INTERVAL_SECONDS) || 17400;
const STARTED_AT = Date.now();

const CODE_COPY_ITEMS = ["core", "plugins", "services", "tg", "wa", "web", "python", "config.js", "main.js", "package.json"];
const SYMLINK_ITEMS = ["assets"];

fs.mkdirSync(SLOTS_ROOT, { recursive: true });
fs.mkdirSync(STATE_DIR, { recursive: true });

// ── Security helpers ────────────────────────────────────────────────────────
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hashValue(val) {
  return crypto.createHash("sha256").update(`anyahub::${String(val || "")}`).digest("hex");
}

function sanitizeText(v, maxLen = 40, fallback = "") {
  const s = String(v ?? "").replace(/[\r\n\t\x00-\x1f]/g, " ").trim();
  return s ? s.slice(0, maxLen) : fallback;
}

function sanitizePrefix(v) {
  const s = String(v ?? "/").replace(/[\s\r\n\x00-\x1f]/g, "").slice(0, 3);
  return s || "/";
}

function maskPhone(digits) {
  const d = String(digits || "").replace(/\D/g, "");
  if (d.length < 4) return d ? "••••" : "";
  return `•••• ${d.slice(-4)}`;
}

function sanitizeLogLine(line) {
  return String(line || "")
    .replace(/(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gsk_[A-Za-z0-9_-]{20,})/g, "[redacted]")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .slice(0, 260);
}

function formatEnvValue(val) {
  const s = String(val ?? "");
  if (s === "") return "";
  if (/[\s#"'`]/.test(s)) {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return s;
}

function defaultSlotRecord(num) {
  return {
    slot: num,
    paired: false,
    enabled: false,
    phone: "",
    waName: "",
    botName: "ANYEN",
    prefix: "/",
    ownerName: "Owner",
    stickerPack: "ANYEN",
    stickerAuthor: "AS Cloud",
    proMode: false,
    pinHash: "",
    ownerTokenHash: "",
    pairedAt: 0,
    updatedAt: 0,
  };
}

// ── In-memory slot registry & runtime objects ───────────────────────────────
const slots = new Map();
const runtimes = new Map();

for (let i = 1; i <= MAX_SLOTS; i++) {
  slots.set(i, defaultSlotRecord(i));
  runtimes.set(i, {
    status: "available", // available | initializing | waiting_qr | waiting_code | restarting | starting | connected | stopped | error
    pairingMode: null,   // "qr" | "code" | null
    pairingPhone: "",
    qrDataUrl: null,
    pairingCode: null,
    pairingSock: null,
    pairingCancelled: false,
    pairingCodeRequested: false,
    pairingRestarts: 0,
    pairingTimer: null,
    pairingStartedAt: 0,
    child: null,
    childStartedAt: 0,
    lastStatusAt: 0,
    memoryMb: 0,
    chatsCount: 0,
    waConnected: false,
    manualStop: false,
    crashCount: 0,
    restartTimer: null,
    error: null,
    logs: [],
  });
}

function slotDirOf(num) {
  return path.join(SLOTS_ROOT, `slot-${String(num).padStart(2, "0")}`);
}

function pushLog(num, line) {
  const rt = runtimes.get(num);
  if (!rt) return;
  const clean = sanitizeLogLine(line).trim();
  if (!clean) return;
  const ts = new Date().toISOString().slice(11, 19);
  rt.logs.push(`[${ts}] ${clean}`);
  if (rt.logs.length > 120) rt.logs.splice(0, rt.logs.length - 120);
}

// ── Provision isolated filesystem for a slot ────────────────────────────────
function ensureSlotProvisioned(num) {
  const dir = slotDirOf(num);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of ["session", "db/wa", "temp", "cache", "bin", "models"]) {
    fs.mkdirSync(path.join(dir, "data", d), { recursive: true });
  }
  const stampFile = path.join(dir, ".provisioned_v1");
  if (!fs.existsSync(stampFile)) {
    for (const item of CODE_COPY_ITEMS) {
      const src = path.join(BOT_SRC_DIR, item);
      const dst = path.join(dir, item);
      if (!fs.existsSync(src)) continue;
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(src, dst, { recursive: true, force: true });
    }
    fs.copyFileSync(RUNNER_SRC, path.join(dir, "slot-runner.mjs"));
    for (const item of SYMLINK_ITEMS) {
      const src = path.join(BOT_SRC_DIR, item);
      const dst = path.join(dir, item);
      if (!fs.existsSync(src)) continue;
      try {
        if (fs.existsSync(dst) || fs.lstatSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      } catch {}
      try {
        fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
      } catch {
        fs.cpSync(src, dst, { recursive: true, force: true });
      }
    }
    fs.writeFileSync(stampFile, String(Date.now()), "utf8");
  }
  return dir;
}

function writeSlotEnv(num) {
  const rec = slots.get(num);
  const dir = ensureSlotProvisioned(num);
  const envMap = {
    BOT_NAME: rec.botName || "ANYEN",
    FOOTER: rec.botName || "ANYEN",
    BOT_PREFIX: rec.prefix || "/",
    OWNER_NAME: rec.ownerName || "Owner",
    OWNER_NUMBER: rec.phone || "",
    STICKER_PACK_NAME: rec.stickerPack || rec.botName || "ANYEN",
    STICKER_AUTHOR_NAME: rec.stickerAuthor || "AS Cloud",
    SESSION_ID: rec.paired ? LOCAL_SESSION_ID : "",
    BTYPE_MODE: "WA",
    PORT: BASE_BOT_PORT + num,
    DATABASE_URL: "",
    PRO_MODE: rec.proMode ? "true" : "false",
    COOLDOWN_TIMER: 4,
    MAX_WARNS: 3,
    WA_THEME_EMOJI: "🍁",
    SKIP_BOOT_PYTHON_SETUP: "true",
    DOCKER_SINGLE_PROCESS: "true",
    LOW_MEMORY_MODE: "true",
    DB_WRITE_SHIELD: "true",
    DB_WRITE_SHIELD_RESYNC: "true",
    HEAVY_RAM_RESERVE_MB: 450,
    HEAVY_MAX_CONCURRENCY: 1,
    HEAVY_MAX_QUEUE: 10,
    TEMP_MAX_AGE_MIN: 20,
    PYTHON_TORCH_DEVICE: "cpu",
  };
  const lines = Object.entries(envMap).map(([k, v]) => `${k}=${formatEnvValue(v)}`);
  fs.writeFileSync(path.join(dir, ".env"), lines.join("\n") + "\n", "utf8");
}

// ── Encrypted checkpoint save / restore ─────────────────────────────────────
let checkpointTimer = null;
let checkpointDirty = false;

function buildCheckpointObject() {
  const meta = [];
  const data = {};
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const rec = slots.get(i);
    if (!rec?.paired) continue;
    meta.push(rec);
    const dir = slotDirOf(i);
    data[String(i)] = {
      session: packDirectoryFiles(path.join(dir, "data", "session"), 500000, 3000000),
      dbWa: packDirectoryFiles(path.join(dir, "data", "db", "wa"), 900000, 2500000),
    };
  }
  return { version: 1, savedAt: Date.now(), meta, data };
}

function flushCheckpointNow() {
  clearTimeout(checkpointTimer);
  checkpointTimer = null;
  if (!HUB_SESSION_KEY) return false;
  try {
    const ok = saveEncryptedCheckpoint(SESSIONS_ENC_FILE, buildCheckpointObject(), HUB_SESSION_KEY);
    if (ok) {
      checkpointDirty = false;
      console.log(`[checkpoint] Saved encrypted sessions.enc (${slotsCountPaired()} paired slots)`);
    }
    return ok;
  } catch (err) {
    console.error("[checkpoint] Failed to save:", err?.message || err);
    return false;
  }
}

function scheduleCheckpoint(delayMs = 4000) {
  checkpointDirty = true;
  if (checkpointTimer) clearTimeout(checkpointTimer);
  checkpointTimer = setTimeout(() => flushCheckpointNow(), delayMs);
}

function restoreCheckpoint() {
  if (!HUB_SESSION_KEY || !fs.existsSync(SESSIONS_ENC_FILE)) {
    console.log("[restore] No encrypted checkpoint found — starting fresh (15 slots free).");
    return [];
  }
  try {
    const bundle = loadEncryptedCheckpoint(SESSIONS_ENC_FILE, HUB_SESSION_KEY);
    if (!bundle || !Array.isArray(bundle.meta)) return [];
    const toStart = [];
    for (const saved of bundle.meta) {
      const num = Number(saved?.slot);
      if (!Number.isInteger(num) || num < 1 || num > MAX_SLOTS) continue;
      const merged = { ...defaultSlotRecord(num), ...saved, slot: num };
      slots.set(num, merged);
      const dir = ensureSlotProvisioned(num);
      const slotFiles = bundle.data?.[String(num)];
      if (slotFiles?.session) unpackDirectoryFiles(path.join(dir, "data", "session"), slotFiles.session);
      if (slotFiles?.dbWa) unpackDirectoryFiles(path.join(dir, "data", "db", "wa"), slotFiles.dbWa);
      writeSlotEnv(num);
      const rt = runtimes.get(num);
      if (merged.paired) {
        rt.status = merged.enabled ? "starting" : "stopped";
        rt.manualStop = !merged.enabled;
        if (merged.enabled) toStart.push(num);
      }
    }
    console.log(`[restore] Restored ${toStart.length} active paired slot(s) from encrypted state.`);
    return toStart;
  } catch (err) {
    console.error("[restore] Failed to decrypt sessions.enc:", err?.message || err);
    return [];
  }
}

function slotsCountPaired() {
  let n = 0;
  for (const r of slots.values()) if (r.paired) n++;
  return n;
}

// ── Access control (per-slot PIN or caller ownerToken) ──────────────────────
function hasSlotAccess(num, callerToken, suppliedPin) {
  const rec = slots.get(num);
  if (!rec?.paired && !isSlotActivelyPairing(num)) return true;
  if (callerToken && rec.ownerTokenHash && safeEqual(hashValue(callerToken), rec.ownerTokenHash)) {
    return true;
  }
  if (suppliedPin && rec.pinHash && safeEqual(hashValue(suppliedPin), rec.pinHash)) {
    return true;
  }
  return false;
}

function isOwnerTokenMatch(num, callerToken) {
  const rec = slots.get(num);
  return Boolean(callerToken && rec?.ownerTokenHash && safeEqual(hashValue(callerToken), rec.ownerTokenHash));
}

function isSlotActivelyPairing(num) {
  const rt = runtimes.get(num);
  return Boolean(rt && ["initializing", "waiting_qr", "waiting_code", "restarting"].includes(rt.status));
}

// ── Pairing Engine (QR + 8-Digit Code, simultaneous across slots) ───────────
function closePairingSocket(rt) {
  if (rt.pairingTimer) {
    clearTimeout(rt.pairingTimer);
    rt.pairingTimer = null;
  }
  if (rt.pairingSock) {
    try { rt.pairingSock.ev.removeAllListeners(); } catch {}
    try { rt.pairingSock.ws?.close?.(); } catch {}
    try { rt.pairingSock.end?.(undefined); } catch {}
    rt.pairingSock = null;
  }
}

function cancelPairing(num, resetReservation = true) {
  const rt = runtimes.get(num);
  const rec = slots.get(num);
  if (!rt || !rec) return;
  rt.pairingCancelled = true;
  closePairingSocket(rt);
  rt.pairingMode = null;
  rt.pairingPhone = "";
  rt.qrDataUrl = null;
  rt.pairingCode = null;
  rt.pairingStartedAt = 0;
  rt.pairingCodeRequested = false;
  if (!rec.paired) {
    rt.status = "available";
    rt.error = null;
    if (resetReservation) {
      rec.ownerTokenHash = "";
      rec.pinHash = "";
    }
  }
}

async function openPairingSocket(num) {
  const rt = runtimes.get(num);
  const rec = slots.get(num);
  if (!rt || !rec || rt.pairingCancelled) return;
  const dir = ensureSlotProvisioned(num);
  const sessionDir = path.join(dir, "data", "session");

  try {
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version } = await fetchLatestBaileysVersion();
    const logger = pino({ level: "silent" });

    const sock = makeWASocket({
      version,
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu("AS-AnyaBot"),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    rt.pairingSock = sock;
    sock.ev.on("creds.update", saveCreds);

    const requestCode = async () => {
      if (rt.pairingCancelled || rt.pairingMode !== "code" || rt.pairingCodeRequested || state.creds.registered) {
        return;
      }
      rt.pairingCodeRequested = true;
      try {
        const code = await sock.requestPairingCode(rt.pairingPhone);
        if (rt.pairingCancelled) return;
        const formatted = String(code || "").replace(/[^A-Z0-9]/gi, "").match(/.{1,4}/g)?.join("-") || code;
        rt.pairingCode = formatted;
        rt.status = "waiting_code";
        pushLog(num, "8-digit pairing code issued.");
      } catch (err) {
        rt.error = `Pairing code error: ${err?.message || err}`;
        rt.status = "error";
        closePairingSocket(rt);
        pushLog(num, rt.error);
      }
    };

    sock.ev.on("connection.update", async (update) => {
      if (rt.pairingCancelled) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (rt.pairingMode === "qr") {
          try {
            rt.qrDataUrl = await QRCode.toDataURL(qr, {
              width: 320,
              margin: 2,
              color: { dark: "#09090b", light: "#ffffff" },
            });
            rt.status = "waiting_qr";
            rt.error = null;
          } catch (err) {
            rt.error = `QR render error: ${err?.message || err}`;
            rt.status = "error";
          }
        } else if (rt.pairingMode === "code" && !rt.pairingCodeRequested) {
          setTimeout(requestCode, 900);
        }
      }

      if (connection === "open") {
        rt.pairingCancelled = true;
        closePairingSocket(rt);
        try { await saveCreds(); } catch {}
        await new Promise((r) => setTimeout(r, 700));

        const credsPath = path.join(sessionDir, "creds.json");
        let credsObj = null;
        if (fs.existsSync(credsPath)) {
          try { credsObj = JSON.parse(fs.readFileSync(credsPath, "utf8")); } catch {}
        } else if (sock.authState?.creds) {
          credsObj = sock.authState.creds;
        }
        if (credsObj) {
          await saveLocalSessionBackup(dir, credsObj, LOCAL_SESSION_ID);
        }

        const userId = sock.user?.id || credsObj?.me?.id || "";
        const digits = String(userId).split(":")[0].split("@")[0];
        rec.paired = true;
        rec.enabled = true;
        rec.phone = digits || rt.pairingPhone || "";
        rec.waName = sanitizeText(sock.user?.name || credsObj?.me?.name || "WhatsApp User", 40);
        rec.pairedAt = Date.now();
        rec.updatedAt = Date.now();
        rt.pairingMode = null;
        rt.qrDataUrl = null;
        rt.pairingCode = null;
        rt.error = null;
        rt.crashCount = 0;
        rt.manualStop = false;

        writeSlotEnv(num);
        pushLog(num, `Paired successfully (${maskPhone(rec.phone)}). Launching AnyaBotV3...`);
        await startBotSlot(num);
        scheduleCheckpoint(2500);
        return;
      }

      if (connection === "close") {
        const err = lastDisconnect?.error;
        const code = err instanceof Boom ? err.output?.statusCode : err?.output?.statusCode;
        if (rt.pairingCancelled) return;
        if ((code === DisconnectReason.restartRequired || code === 515) && rt.pairingRestarts < 4) {
          rt.pairingRestarts++;
          rt.status = "restarting";
          closePairingSocket(rt);
          setTimeout(() => openPairingSocket(num), 900);
          return;
        }
        closePairingSocket(rt);
        rt.error = code === DisconnectReason.loggedOut
          ? "WhatsApp rejected or logged out the pairing session. Try again."
          : `Connection closed (${code || err?.message || "unknown"}).`;
        rt.status = rec.paired ? "error" : "available";
        if (!rec.paired) {
          rec.ownerTokenHash = "";
          rec.pinHash = "";
        }
        pushLog(num, rt.error);
      }
    });

    if (rt.pairingMode === "code") {
      setTimeout(requestCode, 2600);
    }
  } catch (err) {
    closePairingSocket(rt);
    rt.error = err?.message || String(err);
    rt.status = rec.paired ? "error" : "available";
    if (!rec.paired) {
      rec.ownerTokenHash = "";
      rec.pinHash = "";
    }
    pushLog(num, `Pair init error: ${rt.error}`);
  }
}

async function beginPairing(num, { mode, phone, body, callerToken }) {
  const rec = slots.get(num);
  const rt = runtimes.get(num);
  if (!rec || !rt) throw new Error("Invalid slot number.");

  const pinInput = String(body?.pin || "").trim();
  if (rec.paired || isSlotActivelyPairing(num)) {
    if (!hasSlotAccess(num, callerToken, pinInput)) {
      const err = new Error("This slot is already occupied. Enter its PIN or choose another free slot.");
      err.statusCode = 403;
      throw err;
    }
  }

  let cleanPhone = "";
  if (mode === "code") {
    cleanPhone = String(phone || "").replace(/\D/g, "");
    if (cleanPhone.length < 7 || cleanPhone.length > 16) {
      const err = new Error("Enter a valid phone number with country code (7–16 digits, e.g. 919876543210).");
      err.statusCode = 400;
      throw err;
    }
  }

  // Stop any existing child process & pairing socket
  await stopBotSlot(num, true);
  cancelPairing(num, false);

  // Save bot customization & access hashes
  if (body?.botName !== undefined) rec.botName = sanitizeText(body.botName, 32, "ANYEN");
  if (body?.prefix !== undefined) rec.prefix = sanitizePrefix(body.prefix);
  if (body?.ownerName !== undefined) rec.ownerName = sanitizeText(body.ownerName, 32, "Owner");
  if (body?.stickerPack !== undefined) rec.stickerPack = sanitizeText(body.stickerPack, 32, rec.botName);
  if (body?.stickerAuthor !== undefined) rec.stickerAuthor = sanitizeText(body.stickerAuthor, 32, "AS Cloud");
  if (body?.proMode !== undefined) rec.proMode = Boolean(body.proMode);
  if (pinInput.length >= 4) rec.pinHash = hashValue(pinInput);
  if (callerToken) rec.ownerTokenHash = hashValue(callerToken);
  rec.updatedAt = Date.now();

  const dir = ensureSlotProvisioned(num);
  const sessionDir = path.join(dir, "data", "session");
  fs.rmSync(sessionDir, { recursive: true, force: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  await clearLocalSessionBackup(dir);

  rt.pairingCancelled = false;
  rt.pairingCodeRequested = false;
  rt.pairingRestarts = 0;
  rt.pairingMode = mode;
  rt.pairingPhone = cleanPhone;
  rt.qrDataUrl = null;
  rt.pairingCode = null;
  rt.error = null;
  rt.status = "initializing";
  rt.pairingStartedAt = Date.now();
  rt.logs = [];
  pushLog(num, mode === "qr" ? "Starting QR Code pairing..." : `Starting pairing code for ${maskPhone(cleanPhone)}...`);

  rt.pairingTimer = setTimeout(() => {
    if (isSlotActivelyPairing(num)) {
      rt.error = "Pairing timed out after 3 minutes. Please try again.";
      cancelPairing(num, !rec.paired);
      rt.status = rec.paired ? "stopped" : "available";
      pushLog(num, "Pairing session expired.");
    }
  }, 180_000);

  openPairingSocket(num);
  return { slot: num, status: rt.status, mode };
}

// ── Bot Child Process Lifecycle ─────────────────────────────────────────────
async function startBotSlot(num) {
  const rec = slots.get(num);
  const rt = runtimes.get(num);
  if (!rec?.paired) throw new Error("Slot is not paired yet.");

  if (rt.restartTimer) { clearTimeout(rt.restartTimer); rt.restartTimer = null; }
  if (rt.child && !rt.child.killed) return;

  const dir = ensureSlotProvisioned(num);
  writeSlotEnv(num);
  rt.manualStop = false;
  rt.status = "starting";
  rt.error = null;
  rt.childStartedAt = Date.now();
  rt.waConnected = false;

  const runnerPath = path.join(dir, "slot-runner.mjs");
  const childEnv = {
    ...process.env,
    NODE_OPTIONS: "--max-old-space-size=320 --dns-result-order=ipv4first",
    PORT: String(BASE_BOT_PORT + num),
    BTYPE_MODE: "WA",
    DOCKER_SINGLE_PROCESS: "true",
    LOW_MEMORY_MODE: "true",
    SKIP_BOOT_PYTHON_SETUP: "true",
  };
  // Prevent bot child processes from inheriting hub secrets!
  delete childEnv.HUB_RELAY_SECRET;
  delete childEnv.HUB_SESSION_KEY;
  delete childEnv.HUB_GH_PAT;
  delete childEnv.GITHUB_TOKEN;

  const child = fork(runnerPath, [], {
    cwd: dir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  rt.child = child;
  pushLog(num, `Booting AnyaBotV3 worker (PID ${child.pid})...`);

  const onLine = (buf) => {
    const lines = String(buf || "").split(/\r?\n/);
    for (const l of lines) if (l.trim()) pushLog(num, l);
  };
  child.stdout?.on("data", onLine);
  child.stderr?.on("data", onLine);

  child.on("message", (msg) => {
    if (!msg || msg.type !== "status") return;
    rt.lastStatusAt = Date.now();
    rt.memoryMb = Number(msg.memoryMb) || 0;
    rt.chatsCount = Number(msg.chatsCount) || 0;
    rt.waConnected = Boolean(msg.connected);
    if (msg.connected) {
      rt.status = "connected";
      rt.crashCount = 0;
      rt.error = null;
      if (msg.waUser?.name) rec.waName = sanitizeText(msg.waUser.name, 40);
    } else if (rt.status === "connected") {
      rt.status = "starting";
    }
  });

  child.on("exit", (code, signal) => {
    if (rt.child === child) rt.child = null;
    rt.waConnected = false;
    rt.memoryMb = 0;
    pushLog(num, `Worker exited (code=${code}, signal=${signal || "none"}).`);
    if (rt.manualStop || !rec.paired || !rec.enabled) {
      rt.status = rec.paired ? "stopped" : "available";
      return;
    }
    rt.crashCount++;
    if (rt.crashCount <= 6) {
      const waitMs = Math.min(30_000, 3500 * rt.crashCount);
      rt.status = "restarting";
      pushLog(num, `Auto-restarting slot in ${Math.round(waitMs / 1000)}s (attempt ${rt.crashCount}/6)...`);
      rt.restartTimer = setTimeout(() => {
        if (!rt.manualStop && rec.paired && rec.enabled) startBotSlot(num).catch(() => {});
      }, waitMs);
    } else {
      rt.status = "error";
      rt.error = `Bot stopped after repeated crashes (exit ${code}). Click Restart to retry.`;
    }
  });
}

async function stopBotSlot(num, keepEnabled = false) {
  const rec = slots.get(num);
  const rt = runtimes.get(num);
  if (!rec || !rt) return;
  if (rt.restartTimer) { clearTimeout(rt.restartTimer); rt.restartTimer = null; }
  rt.manualStop = true;
  if (!keepEnabled) rec.enabled = false;

  const child = rt.child;
  if (child) {
    try { child.send({ type: "shutdown" }); } catch {}
    await new Promise((resolve) => {
      const done = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch {}
        setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 1500);
      }, 3000);
      child.once("exit", () => { clearTimeout(done); resolve(); });
    });
    rt.child = null;
  }
  rt.waConnected = false;
  rt.memoryMb = 0;
  if (rec.paired && !isSlotActivelyPairing(num)) rt.status = "stopped";
}

async function unpairSlot(num) {
  const rec = slots.get(num);
  const rt = runtimes.get(num);
  if (!rec || !rt) return;
  await stopBotSlot(num, false);
  cancelPairing(num, true);
  const dir = slotDirOf(num);
  try { fs.rmSync(path.join(dir, "data", "session"), { recursive: true, force: true }); } catch {}
  try { fs.rmSync(path.join(dir, "data", "db", "wa"), { recursive: true, force: true }); } catch {}
  fs.mkdirSync(path.join(dir, "data", "session"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data", "db", "wa"), { recursive: true });
  slots.set(num, defaultSlotRecord(num));
  rt.status = "available";
  rt.error = null;
  rt.logs = [];
  rt.crashCount = 0;
  scheduleCheckpoint(1500);
}

// ── Public-safe serialization ───────────────────────────────────────────────
function serializeSlot(num, callerToken, includeSecrets = false) {
  const rec = slots.get(num);
  const rt = runtimes.get(num);
  const owned = isOwnerTokenMatch(num, callerToken);
  const reveal = includeSecrets || owned;

  const base = {
    slot: num,
    status: rt.status,
    paired: Boolean(rec.paired),
    enabled: Boolean(rec.enabled),
    hasPin: Boolean(rec.pinHash),
    ownedByCaller: owned,
    prefix: rec.paired ? rec.prefix : "/",
    proMode: Boolean(rec.proMode),
    uptimeSec: rt.child ? Math.floor((Date.now() - rt.childStartedAt) / 1000) : 0,
    memoryMb: rt.memoryMb || 0,
    pairedAt: rec.pairedAt || 0,
  };
  if (reveal) {
    base.botName = rec.botName;
    base.ownerName = rec.ownerName;
    base.stickerPack = rec.stickerPack;
    base.stickerAuthor = rec.stickerAuthor;
    base.maskedPhone = rec.phone ? maskPhone(rec.phone) : "";
    base.waName = rec.waName || "";
    base.pairingMode = rt.pairingMode;
    base.qrDataUrl = rt.qrDataUrl || null;
    base.pairingCode = rt.pairingCode || null;
    base.pairingStartedAt = rt.pairingStartedAt || 0;
    base.chatsCount = rt.chatsCount || 0;
    base.error = rt.error || null;
  } else {
    // Privacy-safe summary for other visitors (zero phone/JID/QR leakage!)
    base.botName = rec.paired ? "Private Bot Instance" : (isSlotActivelyPairing(num) ? "Pairing..." : "Available");
    base.maskedPhone = "";
    base.qrDataUrl = null;
    base.pairingCode = null;
  }
  return base;
}

function getHubStatus(callerToken) {
  let connectedCount = 0;
  let pairedCount = 0;
  let pairingCount = 0;
  let availableCount = 0;
  const list = [];
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const s = serializeSlot(i, callerToken, false);
    list.push(s);
    if (s.paired) pairedCount++;
    if (s.status === "connected") connectedCount++;
    else if (["initializing", "waiting_qr", "waiting_code", "restarting"].includes(s.status) && !s.paired) pairingCount++;
    else if (s.status === "available") availableCount++;
  }
  const totalMemMb = Math.round(os.totalmem() / 1024 / 1024);
  const freeMemMb = Math.round(os.freemem() / 1024 / 1024);
  const uptimeSec = Math.floor((Date.now() - STARTED_AT) / 1000);
  return {
    ok: true,
    hubOnline: true,
    version: "3.1.0",
    engine: "AnyaBotV3 Multi-Device Hub",
    maxSlots: MAX_SLOTS,
    pairedCount,
    connectedCount,
    pairingCount,
    availableCount,
    uptimeSec,
    cycleRemainingSec: Math.max(0, RESTART_INTERVAL_SEC - uptimeSec),
    memoryUsedMb: Math.max(0, totalMemMb - freeMemMb),
    memoryTotalMb: totalMemMb,
    slots: list,
  };
}

// ── HTTP Server ─────────────────────────────────────────────────────────────
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, x-hub-secret, x-owner-token, x-slot-pin",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limitBytes) {
        req.destroy();
        return reject(new Error("Request body too large"));
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function requireAuth(req, res) {
  if (!HUB_RELAY_SECRET) return true;
  const supplied = req.headers["x-hub-secret"] || "";
  if (!safeEqual(supplied, HUB_RELAY_SECRET)) {
    sendJson(res, 401, { ok: false, error: "Unauthorized hub request." });
    return false;
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    return sendJson(res, 200, { ok: true });
  }
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  // Lightweight local/health probe (no private data!)
  if (pathname === "/health") {
    let connected = 0;
    let paired = 0;
    for (let i = 1; i <= MAX_SLOTS; i++) {
      if (slots.get(i)?.paired) paired++;
      if (runtimes.get(i)?.status === "connected") connected++;
    }
    return sendJson(res, 200, {
      ok: true,
      maxSlots: MAX_SLOTS,
      pairedCount: paired,
      connectedCount: connected,
      uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  }

  if (!requireAuth(req, res)) return;

  const callerToken = String(req.headers["x-owner-token"] || url.searchParams.get("ownerToken") || "").trim();
  const headerPin = String(req.headers["x-slot-pin"] || url.searchParams.get("pin") || "").trim();

  try {
    if (pathname === "/api/status" && req.method === "GET") {
      return sendJson(res, 200, getHubStatus(callerToken));
    }

    if (pathname === "/api/checkpoint" && req.method === "POST") {
      const ok = flushCheckpointNow();
      return sendJson(res, 200, { ok });
    }

    const slotMatch = pathname.match(/^\/api\/slots\/(\d+)(?:\/(.*))?$/);
    if (slotMatch) {
      const num = Number(slotMatch[1]);
      const sub = slotMatch[2] || "";
      if (!Number.isInteger(num) || num < 1 || num > MAX_SLOTS) {
        return sendJson(res, 400, { ok: false, error: `Slot must be between 1 and ${MAX_SLOTS}.` });
      }
      const rec = slots.get(num);
      const rt = runtimes.get(num);

      if (!sub && req.method === "GET") {
        const canSee = !rec.paired && !isSlotActivelyPairing(num) ? true : hasSlotAccess(num, callerToken, headerPin);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, callerToken, canSee), authorized: canSee });
      }

      const body = req.method === "POST" || req.method === "DELETE" ? await readJsonBody(req) : {};
      const pin = String(body?.pin || headerPin || "").trim();
      const token = String(body?.ownerToken || callerToken || "").trim();

      if (sub === "pair/qr" && req.method === "POST") {
        const r = await beginPairing(num, { mode: "qr", phone: "", body, callerToken: token });
        return sendJson(res, 200, { ok: true, ...r, slot: serializeSlot(num, token, true) });
      }

      if (sub === "pair/code" && req.method === "POST") {
        const r = await beginPairing(num, { mode: "code", phone: body?.phone, body, callerToken: token });
        return sendJson(res, 200, { ok: true, ...r, slot: serializeSlot(num, token, true) });
      }

      if (sub === "auth" && req.method === "POST") {
        if (!hasSlotAccess(num, token, pin)) {
          return sendJson(res, 403, { ok: false, error: "Incorrect PIN for this slot." });
        }
        return sendJson(res, 200, { ok: true, authorized: true, slot: serializeSlot(num, token, true) });
      }

      // All remaining actions require slot ownership or PIN
      if (!hasSlotAccess(num, token, pin)) {
        return sendJson(res, 403, { ok: false, error: "Access denied. Unlock this slot with its PIN first." });
      }

      if (sub === "cancel" && req.method === "POST") {
        cancelPairing(num, !rec.paired);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }

      if (sub === "config" && req.method === "POST") {
        if (body?.botName !== undefined) rec.botName = sanitizeText(body.botName, 32, rec.botName || "ANYEN");
        if (body?.prefix !== undefined) rec.prefix = sanitizePrefix(body.prefix);
        if (body?.ownerName !== undefined) rec.ownerName = sanitizeText(body.ownerName, 32, rec.ownerName || "Owner");
        if (body?.stickerPack !== undefined) rec.stickerPack = sanitizeText(body.stickerPack, 32, rec.botName);
        if (body?.stickerAuthor !== undefined) rec.stickerAuthor = sanitizeText(body.stickerAuthor, 32, "AS Cloud");
        if (body?.proMode !== undefined) rec.proMode = Boolean(body.proMode);
        if (body?.newPin && String(body.newPin).trim().length >= 4) {
          rec.pinHash = hashValue(String(body.newPin).trim());
        }
        rec.updatedAt = Date.now();
        writeSlotEnv(num);
        if (rec.paired && rec.enabled) {
          await stopBotSlot(num, true);
          await startBotSlot(num);
        }
        scheduleCheckpoint(2000);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }

      if (sub === "start" && req.method === "POST") {
        if (!rec.paired) return sendJson(res, 400, { ok: false, error: "Pair this slot first." });
        rec.enabled = true;
        rt.crashCount = 0;
        await startBotSlot(num);
        scheduleCheckpoint(2000);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }

      if (sub === "stop" && req.method === "POST") {
        await stopBotSlot(num, false);
        scheduleCheckpoint(2000);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }

      if (sub === "restart" && req.method === "POST") {
        if (!rec.paired) return sendJson(res, 400, { ok: false, error: "Pair this slot first." });
        rec.enabled = true;
        rt.crashCount = 0;
        await stopBotSlot(num, true);
        await startBotSlot(num);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }

      if (sub === "logs" && req.method === "GET") {
        return sendJson(res, 200, { ok: true, slot: num, logs: rt.logs.slice(-80) });
      }

      if ((sub === "unpair" && req.method === "POST") || (!sub && req.method === "DELETE")) {
        await unpairSlot(num);
        return sendJson(res, 200, { ok: true, slot: serializeSlot(num, token, true) });
      }
    }

    return sendJson(res, 404, { ok: false, error: "Endpoint not found." });
  } catch (err) {
    const code = err?.statusCode || 500;
    return sendJson(res, code, { ok: false, error: err?.message || String(err) });
  }
});

// ── Graceful shutdown (flushes encrypted sessions before 5h cycle handoff!) ─
let shuttingDown = false;
async function gracefulShutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[hub] ${sig} received — stopping ${MAX_SLOTS} slot workers & flushing encrypted checkpoint...`);
  const stops = [];
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const rt = runtimes.get(i);
    if (rt.pairingSock) cancelPairing(i, false);
    if (rt.child) stops.push(stopBotSlot(i, true));
  }
  await Promise.allSettled(stops);
  flushCheckpointNow();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref?.();
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// Periodic safety checkpoint every 5 minutes if dirty
setInterval(() => {
  if (checkpointDirty) flushCheckpointNow();
}, 300_000).unref?.();

// Boot!
server.listen(PORT, "0.0.0.0", () => {
  console.log(`[hub] AS Cloud AnyaBotV3 15-Slot Hub listening on 0.0.0.0:${PORT}`);
  const toStart = restoreCheckpoint();
  // Stagger slot restarts by 1.5s so RAM & CPU spike smoothly on cycle boot
  toStart.forEach((slotNum, idx) => {
    setTimeout(() => {
      if (!shuttingDown && slots.get(slotNum)?.paired && slots.get(slotNum)?.enabled) {
        startBotSlot(slotNum).catch((e) => pushLog(slotNum, `Boot error: ${e?.message || e}`));
      }
    }, 1000 + idx * 1500);
  });
});
