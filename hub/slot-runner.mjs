import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(__dirname);

const reportStatus = () => {
  if (!process.send) return;
  try {
    const user = global.AnyaBotV3?.user || null;
    process.send({
      type: "status",
      connected: Boolean(user?.id),
      waUser: user ? { id: user.id, name: user.name || null } : null,
      chatsCount: global.AnyaBotV3?.chats ? Object.keys(global.AnyaBotV3.chats).length : 0,
      uptime: Math.floor(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  } catch {}
};

const hb = setInterval(reportStatus, 8000);
hb.unref?.();

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ping") {
    reportStatus();
    return;
  }
  if (msg.type === "shutdown") {
    clearInterval(hb);
    try { await global.db?.flush?.({ force: true, reason: "hub-stop" }); } catch {}
    try { global.AnyaBotV3?.ev?.removeAllListeners?.(); } catch {}
    try { global.AnyaBotV3?.ws?.close?.(); } catch {}
    setTimeout(() => process.exit(0), 200);
  }
});

process.on("SIGTERM", async () => {
  clearInterval(hb);
  try { await global.db?.flush?.({ force: true, reason: "sigterm" }); } catch {}
  try { global.AnyaBotV3?.ev?.removeAllListeners?.(); } catch {}
  try { global.AnyaBotV3?.ws?.close?.(); } catch {}
  setTimeout(() => process.exit(0), 200);
});

process.on("uncaughtException", (err) => {
  console.error("[slot-uncaught]", err?.message || err);
});

process.on("unhandledRejection", (err) => {
  console.error("[slot-unhandled]", err?.message || err);
});

await import("./main.js");
setTimeout(reportStatus, 4000).unref?.();
