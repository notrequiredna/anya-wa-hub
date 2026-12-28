import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import initSqlJs from "sql.js";

export const LOCAL_SESSION_ID = "AnyaBotV3_A_N_Y_A_3_LOCAL";

let sqlPromise = null;
async function getSQL() {
  if (!sqlPromise) sqlPromise = initSqlJs();
  return sqlPromise;
}

function getCategoryDbPath(slotDir, category) {
  const safe = String(category || "SYSTEM.WA").trim();
  return path.join(slotDir, "data", "db", "wa", `${safe}.db`);
}

function ensureSchema(db) {
  db.run(`
    CREATE TABLE IF NOT EXISTS store (
      id TEXT PRIMARY KEY,
      data JSON,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_accessed DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_last_accessed ON store(last_accessed);
  `);
}

export function encryptSessionText(plainText, timestampKey) {
  const matrix = crypto.createHash("sha256").update(String(timestampKey)).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", matrix, iv);
  let encrypted = cipher.update(plainText);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return `${iv.toString("hex")}:${encrypted.toString("hex")}`;
}

export async function saveLocalSessionBackup(slotDir, credsObj, sessionId = LOCAL_SESSION_ID) {
  const SQL = await getSQL();
  const dbPath = getCategoryDbPath(slotDir, "APIKEYS.WA");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let db;
  if (fs.existsSync(dbPath)) {
    db = new SQL.Database(fs.readFileSync(dbPath));
  } else {
    db = new SQL.Database();
  }
  try {
    ensureSchema(db);
    const stmt = db.prepare("SELECT data FROM store WHERE id = ?");
    stmt.bind(["single_instance"]);
    let existing = {};
    if (stmt.step()) {
      try { existing = JSON.parse(stmt.getAsObject().data || "{}"); } catch {}
    }
    stmt.free();

    const timestamp = Date.now();
    const credsJson = typeof credsObj === "string" ? credsObj : JSON.stringify(credsObj);
    const merged = {
      ...existing,
      BOT_SESSION_ID: {
        session_id: encryptSessionText(sessionId, timestamp),
        creds: encryptSessionText(credsJson, timestamp),
        timestamp,
      },
    };
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO store (id, data, updated_at, last_accessed)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         data = excluded.data,
         updated_at = excluded.updated_at,
         last_accessed = excluded.last_accessed`,
      ["single_instance", JSON.stringify(merged), now, now],
    );
    const tmp = `${dbPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, Buffer.from(db.export()));
    fs.renameSync(tmp, dbPath);
    return { sessionId, timestamp };
  } finally {
    db.close();
  }
}

export async function clearLocalSessionBackup(slotDir) {
  const dbPath = getCategoryDbPath(slotDir, "APIKEYS.WA");
  if (!fs.existsSync(dbPath)) return;
  try { fs.rmSync(dbPath, { force: true }); } catch {}
}
