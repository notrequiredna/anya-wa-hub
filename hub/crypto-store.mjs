import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";

const MAGIC = "ANYAHUB_ENC_V1:";

function deriveKey(secret) {
  return crypto.createHash("sha256").update(String(secret || "")).digest();
}

export function encryptBundle(obj, secret) {
  if (!secret) throw new Error("HUB_SESSION_KEY is required to encrypt state.");
  const key = deriveKey(secret);
  const raw = Buffer.from(JSON.stringify(obj), "utf8");
  const gz = zlib.gzipSync(raw, { level: 6 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return MAGIC + Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptBundle(text, secret) {
  if (!secret) throw new Error("HUB_SESSION_KEY is required to decrypt state.");
  const s = String(text || "").trim();
  if (!s.startsWith(MAGIC)) {
    throw new Error("Invalid sessions.enc header");
  }
  const blob = Buffer.from(s.slice(MAGIC.length), "base64");
  if (blob.length < 28) throw new Error("Corrupted sessions.enc payload");
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const key = deriveKey(secret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const gz = Buffer.concat([decipher.update(enc), decipher.final()]);
  const raw = zlib.gunzipSync(gz);
  return JSON.parse(raw.toString("utf8"));
}

export function packDirectoryFiles(dirPath, maxFileBytes = 1500000, maxTotalBytes = 12000000) {
  const out = {};
  if (!fs.existsSync(dirPath)) return out;
  let total = 0;
  const walk = (cur, relBase) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile()) {
        if (ent.name.endsWith(".tmp") || ent.name.includes(".tmp-")) continue;
        const st = fs.statSync(full);
        if (st.size > maxFileBytes || total + st.size > maxTotalBytes) continue;
        out[rel] = fs.readFileSync(full).toString("base64");
        total += st.size;
      }
    }
  };
  walk(dirPath, "");
  return out;
}

export function unpackDirectoryFiles(dirPath, filesMap) {
  if (!filesMap || typeof filesMap !== "object") return;
  fs.mkdirSync(dirPath, { recursive: true });
  for (const [rel, b64] of Object.entries(filesMap)) {
    const safeRel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!safeRel || safeRel.includes("..")) continue;
    const dest = path.join(dirPath, safeRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(String(b64), "base64"));
  }
}

export function saveEncryptedCheckpoint(filePath, payload, secret) {
  if (!secret) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const encoded = encryptBundle(payload, secret);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, encoded, "utf8");
  fs.renameSync(tmp, filePath);
  return true;
}

export function loadEncryptedCheckpoint(filePath, secret) {
  if (!secret || !fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return null;
  return decryptBundle(raw, secret);
}
