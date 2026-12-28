import Cg from "../../config.js";
import { cmd, loadActivePlugins, loadPlugins, fileTracker, commands, sourceCache } from "#core/plugins.js";
import { pluginManager } from "#core/plugins.external.js";
import { getActivePlatforms, getPluginDirectory } from "#core/platform.js";
import { runWithPlatform } from "#core/platform-db.js";
import { b, i, code, esc } from "#tg/utils.js";

const PLATFORM = "TG";
const PAGE_SIZE = 6;
const STORE_CACHE_TTL_MS = 60_000;

let storeCache = { at: 0, all: [] };
const locks = new Map();

async function withLock(key, fn) {
  while (locks.get(key)) await new Promise((r) => setTimeout(r, 50));
  locks.set(key, true);
  try {
    return await fn();
  } finally {
    locks.set(key, false);
  }
}

const parseInputs = (args) =>
  args
    .join(" ")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("--"));

const isValidPluginUrl = (url) => {
  try {
    const u = new URL(url);
    return (
      u.hostname === "raw.githubusercontent.com" ||
      u.hostname === "gist.githubusercontent.com"
    );
  } catch {
    return false;
  }
};

function formatCategoryLabel(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^(nsfw|ai|wa|tg|rpg|ui)$/i.test(s)) return s.toUpperCase();
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function formatPlatformsPlain(platforms = ["TG"]) {
  const list = Array.isArray(platforms) && platforms.length ? platforms : ["TG"];
  if (list.includes("ALL")) return "All Platforms";
  return list.join(" • ");
}

function getLineChanges(oldText, newText) {
  if (!oldText) return ["(New File)"];
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);
  const changed = [];
  newLines.forEach((line, idx) => {
    if (line !== oldLines[idx]) changed.push(idx + 1);
  });
  return changed;
}

async function isOwnerOrMod(userId) {
  const owner = String(process.env.TELEGRAM_OWNER_ID || "").replace(/^@/, "");
  if (owner && String(userId) === owner) return true;
  const bot = await global.db.get({ category: "SYSTEM.TG", id: "single_instance" });
  return Boolean(
    bot?.modlist?.some(
      (item) => String(item.id) === String(userId) && (!item.validity || item.validity >= Date.now()),
    ),
  );
}

async function getInstalledRecords(platform = PLATFORM) {
  const dbData = await runWithPlatform(platform, () =>
    global.db.get({ category: `PLUGINS.${platform}`, id: "single_instance" }),
  );
  return Array.isArray(dbData?.external_plugins) ? dbData.external_plugins : [];
}

async function saveInstalledRecords(platform, records) {
  return runWithPlatform(platform, async () => {
    if (records.length === 0) {
      await global.db.delete({
        category: `PLUGINS.${platform}`,
        key: "external_plugins",
        id: "single_instance",
      });
    } else {
      await global.db.create({
        category: `PLUGINS.${platform}`,
        id: "single_instance",
        data: { external_plugins: records },
      });
    }
  });
}

function recordMatchesPlugin(rec, { url, filename }) {
  if (!rec) return false;
  if (url && rec.url === url) return true;
  const recFile = rec.filename || String(rec.url || "").split("?")[0].split("/").pop();
  return Boolean(filename && recFile === filename);
}

async function persistInstalledSuccess(platform, successItems) {
  const current = await getInstalledRecords(platform);
  const now = Date.now();
  let changed = false;

  for (const item of successItems) {
    if (!item.url) continue;
    const idx = current.findIndex(
      (p) =>
        String(p.platform || platform).toUpperCase() === platform &&
        recordMatchesPlugin(p, item),
    );
    if (idx !== -1) {
      current[idx].url = item.url;
      current[idx].filename = item.filename;
      current[idx].supportedPlatforms = item.supportedPlatforms || current[idx].supportedPlatforms || [platform];
      current[idx].minVersion = item.minVersion || null;
      delete current[idx].paused;
      delete current[idx].pausedReason;
      delete current[idx].requiredMinVersion;
      delete current[idx].requiredMaxVersion;
      current[idx].updateTimestamp = now;
    } else {
      current.push({
        url: item.url,
        filename: item.filename,
        platform,
        supportedPlatforms: item.supportedPlatforms || [platform],
        minVersion: item.minVersion || null,
        installTimestamp: now,
        updateTimestamp: now,
      });
    }
    changed = true;
  }

  if (changed) await saveInstalledRecords(platform, current);
}

async function removeInstalledFromDb(platform, deletedItems) {
  if (!deletedItems.length) return;
  const current = await getInstalledRecords(platform);
  const updated = current.filter((rec) => {
    if (String(rec.platform || platform).toUpperCase() !== platform) return true;
    return !deletedItems.some((d) => recordMatchesPlugin(rec, d));
  });
  await saveInstalledRecords(platform, updated);
}

async function getStoreCatalog(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && storeCache.all.length > 0 && now - storeCache.at < STORE_CACHE_TTL_MS) {
    return { status: true, all: storeCache.all };
  }
  const res = await pluginManager.fetchPluginStore({ platform: PLATFORM, onlyInstallable: false });
  if (!res.status) return res;
  storeCache = { at: now, all: res.all || res.json || [] };
  return { status: true, all: storeCache.all };
}

async function safeEditHtml(telegram, chatId, messageId, text, replyMarkup) {
  try {
    await telegram.editMessageText(chatId, messageId, undefined, text, {
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } catch (err) {
    const desc = err?.response?.description || err?.message || "";
    if (!/not modified|message to edit not found|message can't be edited/i.test(desc)) throw err;
  }
}

function collectCommandsForPlatformFiles(platform, filenames, fallbackItems = []) {
  const prefix = `plugins/${String(platform || "TG").toLowerCase()}/`;
  const names = [];
  const seen = new Set();
  const add = (n) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    names.push(n);
  };

  for (const filename of filenames) {
    if (!filename) continue;
    for (const [key, cmdList] of fileTracker.entries()) {
      if (key.startsWith(prefix) && key.endsWith(`/${filename}`)) {
        for (const c of cmdList || []) add(c);
      }
    }
  }

  for (const item of fallbackItems) {
    if (Array.isArray(item?.commands)) {
      for (const c of item.commands) add(c?.name || c);
    }
  }

  return names;
}

function snapshotPlatformCommands(platform = PLATFORM) {
  const prefix = `plugins/${String(platform).toLowerCase()}/`;
  const snap = new Map();
  for (const [key, cmdList] of fileTracker.entries()) {
    if (key.startsWith(prefix)) {
      snap.set(key.split("/").pop(), [...(cmdList || [])]);
    }
  }
  return snap;
}

function formatNumberedCommandsHtml(headerLabel, cmdNames, { maxItems = 60 } = {}) {
  if (!cmdNames.length) return "";
  const shown = cmdNames.slice(0, maxItems);
  const rows = shown.map((name, idx) => `${idx + 1}. ${code(name)}`);
  if (cmdNames.length > maxItems) {
    rows.push(i(`... and ${cmdNames.length - maxItems} more`));
  }
  return `${b(`${headerLabel} (${cmdNames.length}):`)}\n${rows.join("\n")}`;
}

function formatFailureReason(reason, maxLen = 260) {
  const clean = String(reason || "Unknown error").replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Classifies a `pluginManager.install()` report into actual top-level plugins
 * (`item.url` present) vs. shared dependencies (`item.url` absent) and formats
 * clean success/failure notes so a passing dependency NEVER masks a failed plugin.
 */
export function summarizeStoreInstallReport(rep, platformLabel, { loadFailures = [], maxErrors = 4 } = {}) {
  const topSuccess = (rep?.success || []).filter((s) => Boolean(s?.url));
  const rawFailures = [
    ...(rep?.failed || []).map((f) => ({
      filename: f?.filename || f?.name || "Unknown",
      reason: f?.reason || "Unknown error",
    })),
    ...(loadFailures || []).map((f) => ({
      filename: f?.file ? String(f.file).split("/").pop() : "Unknown",
      reason: `Load Error: ${f?.error || "Unknown error"}`,
    })),
  ];

  const errorLines = [];
  if (rawFailures.length > 0) {
    const shown = rawFailures.slice(0, maxErrors);
    errorLines.push(`❌ ${b(`${platformLabel} install failed:`)}`);
    for (const f of shown) {
      errorLines.push(`• ${code(f.filename)}: ${esc(formatFailureReason(f.reason))}`);
    }
    if (rawFailures.length > maxErrors) {
      errorLines.push(i(`... and ${rawFailures.length - maxErrors} more error(s)`));
    }
  }

  return {
    topSuccess,
    failures: rawFailures,
    ok: topSuccess.length > 0 && rawFailures.length === 0,
    errorLines,
  };
}

/* ───────────────────── App-Store Style UI Builders ───────────────────── */

/**
 * Screen 1: Clean Store Home — compact summary + one tappable button per plugin.
 */
async function buildStoreHomeView({ ownerId, page = 0, showAll = false, forceRefresh = false, note = "" }) {
  const res = await getStoreCatalog(forceRefresh);
  if (!res.status) {
    return {
      ok: false,
      text: `❌ ${b("Store Error")}\n\n${esc(res.message)}`,
      markup: { inline_keyboard: [] },
    };
  }

  const allEntries = res.all;
  const entries = showAll ? allEntries : allEntries.filter((p) => p.installable);
  const installedTg = await getInstalledRecords("TG");
  const totalPages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = entries.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const pageSuffix = totalPages > 1 ? `  ${code(`${safePage + 1}/${totalPages}`)}` : "";
  const countLabel = showAll ? `${entries.length} total` : `${entries.length} available`;

  const lines = [
    `🛍️ ${b("Plugin Store")}${pageSuffix}`,
    "",
    `${code(`${countLabel} • ${installedTg.length} installed • v${Cg.VERSION}`)}`,
    slice.length > 0
      ? i("Tap a plugin below to view details or install.")
      : i("No compatible external plugins available right now."),
  ];

  if (note) lines.push("", note);

  const rows = [];

  for (const p of slice) {
    const allIdx = allEntries.indexOf(p);
    const isInstalled = installedTg.some((rec) => recordMatchesPlugin(rec, p));
    const statusIcon = !p.compatible ? "⛔" : !p.versionCompatible ? "🔒" : isInstalled ? "✅" : "📦";
    const rightTag = !p.compatible
      ? p.supportedPlatforms.join("/")
      : !p.versionCompatible && p.minVersion
        ? `v${p.minVersion}+`
        : formatCategoryLabel(p.category || p.type);
    const label = rightTag ? `${statusIcon} ${p.name}  •  ${rightTag}` : `${statusIcon} ${p.name}`;
    rows.push([{ text: label, callback_data: `ep:${ownerId}:dt:${allIdx}:${safePage}:${showAll ? 1 : 0}` }]);
  }

  if (totalPages > 1) {
    const nav = [];
    if (safePage > 0) nav.push({ text: "⬅️ Prev", callback_data: `ep:${ownerId}:st:${safePage - 1}:${showAll ? 1 : 0}` });
    nav.push({ text: `${safePage + 1} / ${totalPages}`, callback_data: `ep:${ownerId}:noop` });
    if (safePage < totalPages - 1) nav.push({ text: "Next ➡️", callback_data: `ep:${ownerId}:st:${safePage + 1}:${showAll ? 1 : 0}` });
    rows.push(nav);
  }

  rows.push([
    { text: `📋 Installed (${installedTg.length})`, callback_data: `ep:${ownerId}:ls:0` },
    { text: showAll ? "🔵 Compatible" : "👁️ All", callback_data: `ep:${ownerId}:st:0:${showAll ? 0 : 1}` },
  ]);

  if (allEntries.some((p) => p.installable)) {
    rows.push([
      { text: "📥 Install All", callback_data: `ep:${ownerId}:instAll:${safePage}:${showAll ? 1 : 0}` },
      { text: "🔄 Refresh", callback_data: `ep:${ownerId}:ref:${safePage}:${showAll ? 1 : 0}` },
    ]);
  } else {
    rows.push([{ text: "🔄 Refresh", callback_data: `ep:${ownerId}:ref:${safePage}:${showAll ? 1 : 0}` }]);
  }

  return { ok: true, text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

/**
 * Screen 2: Focused Plugin Detail Card — clean metadata + contextual install/update/remove buttons.
 */
async function buildPluginDetailView({ ownerId, allIdx, page = 0, showAll = false, note = "" }) {
  const cat = await getStoreCatalog(false);
  if (!cat.status) {
    return { ok: false, text: `❌ ${b("Store Unavailable")}\n\n${esc(cat.message)}`, markup: { inline_keyboard: [] } };
  }

  const p = cat.all[allIdx];
  if (!p) {
    return buildStoreHomeView({ ownerId, page, showAll, note: "⚠️ Plugin entry expired. Store refreshed." });
  }

  const installedTg = await getInstalledRecords("TG");
  const installedRec = installedTg.find((rec) => recordMatchesPlugin(rec, p));
  const isInstalled = Boolean(installedRec);
  const isPaused = Boolean(installedRec?.paused);
  const icon = !p.compatible ? "⛔" : !p.versionCompatible ? "🔒" : isPaused ? "⏸️" : isInstalled ? "✅" : "📦";

  const catLabel = formatCategoryLabel(p.category);
  const categoryValue =
    catLabel && p.type
      ? `${catLabel} (${p.type})`
      : catLabel || formatCategoryLabel(p.type) || "General";
  const reqValue = p.minVersion
    ? p.maxVersion
      ? `v${p.minVersion} – v${p.maxVersion}`
      : `v${p.minVersion}+`
    : "Any v3";
  const statusValue = !p.installable
    ? `🔒 ${p.incompatibilityReason || "Incompatible"}`
    : isPaused
      ? `⏸️ Paused (${installedRec.pausedReason || "Bot update required"})`
      : isInstalled
        ? "Installed ✅"
        : "Not installed";

  const lines = [
    `${icon} ${b(p.name)}`,
    "",
    i(p.desc),
    "",
    `• ${b("Category :")} ${esc(categoryValue)}`,
    `• ${b("Platforms :")} ${esc(formatPlatformsPlain(p.supportedPlatforms))}`,
    `• ${b("Requires :")} ${code(reqValue)}`,
    `• ${b("Author :")} ${esc(p.owner)}`,
    `• ${b("File :")} ${code(p.filename)}`,
    `• ${b("Status :")} ${esc(statusValue)}`,
  ];

  if (isInstalled && !isPaused) {
    const cmds = collectCommandsForPlatformFiles("TG", [p.filename]);
    if (cmds.length > 0) {
      const preview = cmds.length <= 4 ? ` (${cmds.join(", ")})` : "";
      lines.push(`• ${b("Commands :")} ${cmds.length}${esc(preview)}`);
    }
  }

  if (note) lines.push("", note);

  const rows = [];
  const activePlatforms = getActivePlatforms();
  const bothActive = activePlatforms.includes("WA") && activePlatforms.includes("TG");
  const waTarget = p.platformTargets?.WA || p.platformTargets?.ALL;
  const waInstallable = Boolean(waTarget && waTarget.ok);

  if (p.installable) {
    if (isInstalled) {
      rows.push([
        { text: "🔄 Update", callback_data: `ep:${ownerId}:inst:${allIdx}:tg:${page}:${showAll ? 1 : 0}` },
        { text: "🗑️ Remove", callback_data: `ep:${ownerId}:rmdt:${allIdx}:${page}:${showAll ? 1 : 0}` },
      ]);
    } else if (bothActive && waInstallable) {
      rows.push([
        { text: "📥 Install (TG)", callback_data: `ep:${ownerId}:inst:${allIdx}:tg:${page}:${showAll ? 1 : 0}` },
        { text: "🌐 Install Both", callback_data: `ep:${ownerId}:inst:${allIdx}:both:${page}:${showAll ? 1 : 0}` },
      ]);
    } else {
      rows.push([
        { text: "📥 Install (TG)", callback_data: `ep:${ownerId}:inst:${allIdx}:tg:${page}:${showAll ? 1 : 0}` },
      ]);
    }
  } else if (isInstalled) {
    rows.push([
      { text: "🗑️ Remove", callback_data: `ep:${ownerId}:rmdt:${allIdx}:${page}:${showAll ? 1 : 0}` },
    ]);
  }

  rows.push([{ text: "⬅️ Back to Store", callback_data: `ep:${ownerId}:st:${page}:${showAll ? 1 : 0}` }]);

  return { ok: true, text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

/**
 * Clean App-Store Style Installed Plugins Home (/listp).
 */
async function buildInstalledHomeView({ ownerId, page = 0, note = "" }) {
  const stored = await getInstalledRecords(PLATFORM);
  if (stored.length === 0) {
    const lines = [
      `📋 ${b("Installed Plugins")}`,
      "",
      i("No external Telegram plugins are currently installed."),
    ];
    if (note) lines.push("", note);
    return {
      text: lines.join("\n").trim(),
      markup: {
        inline_keyboard: [[{ text: "🛍️ Open Plugin Store", callback_data: `ep:${ownerId}:st:0:0` }]],
      },
    };
  }

  let totalCmds = 0;
  const allCategories = new Set();
  const details = stored.map((p, idx) => {
    const filename = p.filename || String(p.url || "").split("?")[0].split("/").pop() || "unknown.js";
    const cmdNames = collectCommandsForPlatformFiles("TG", [filename]);
    totalCmds += cmdNames.length;
    const cats = new Set();
    for (const cName of cmdNames) {
      const cmdObj = commands.getForPlatform("TG", cName);
      if (cmdObj?.category) {
        cats.add(cmdObj.category);
        allCategories.add(cmdObj.category);
      }
    }
    return {
      idx,
      filename,
      cmdNames,
      cmdCount: cmdNames.length,
      categories: [...cats],
      supportedPlatforms: p.supportedPlatforms || ["TG"],
      paused: Boolean(p.paused),
      pausedReason: p.pausedReason || null,
    };
  });

  const totalPages = Math.max(1, Math.ceil(details.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = details.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const pageSuffix = totalPages > 1 ? `  ${code(`${safePage + 1}/${totalPages}`)}` : "";

  const lines = [
    `📋 ${b("Installed Plugins")}${pageSuffix}`,
    "",
    `${code(`${stored.length} installed • ${totalCmds} commands • ${allCategories.size} categories`)}`,
    i("Tap a plugin below to inspect commands or remove it."),
  ];
  if (note) lines.push("", note);

  const rows = slice.map((d) => {
    const icon = d.paused ? "⏸️" : "✅";
    const tag = d.paused ? "Paused" : `${d.cmdCount} ${d.cmdCount === 1 ? "cmd" : "cmds"}`;
    return [{ text: `${icon} ${d.filename}  •  ${tag}`, callback_data: `ep:${ownerId}:lsd:${d.idx}:${safePage}` }];
  });

  if (totalPages > 1) {
    const nav = [];
    if (safePage > 0) nav.push({ text: "⬅️ Prev", callback_data: `ep:${ownerId}:ls:${safePage - 1}` });
    nav.push({ text: `${safePage + 1} / ${totalPages}`, callback_data: `ep:${ownerId}:noop` });
    if (safePage < totalPages - 1) nav.push({ text: "Next ➡️", callback_data: `ep:${ownerId}:ls:${safePage + 1}` });
    rows.push(nav);
  }

  rows.push([
    { text: "🗑️ Remove All", callback_data: `ep:${ownerId}:rmAll` },
    { text: "🛍️ Store", callback_data: `ep:${ownerId}:st:0:0` },
  ]);

  return { text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

/**
 * Clean Detail Card for an Installed Plugin (tapped from /listp).
 */
async function buildInstalledDetailView({ ownerId, idx, page = 0 }) {
  const stored = await getInstalledRecords(PLATFORM);
  const rec = stored[idx];
  if (!rec) {
    return buildInstalledHomeView({ ownerId, page: 0, note: "ℹ️ Plugin already removed." });
  }

  const filename = rec.filename || String(rec.url || "").split("?")[0].split("/").pop() || "unknown.js";
  const cmdNames = collectCommandsForPlatformFiles("TG", [filename]);
  const cats = new Set();
  for (const cName of cmdNames) {
    const cmdObj = commands.getForPlatform("TG", cName);
    if (cmdObj?.category) cats.add(formatCategoryLabel(cmdObj.category));
  }

  const paused = Boolean(rec.paused);
  const lines = [
    `${paused ? "⏸️" : "✅"} ${b(filename)}`,
    "",
    `• ${b("Platforms :")} ${esc(formatPlatformsPlain(rec.supportedPlatforms || ["TG"]))}`,
    `• ${b("Categories :")} ${esc([...cats].join(", ") || "None")}`,
    `• ${b("Status :")} ${esc(paused ? `Paused (${rec.pausedReason || "Bot update required"})` : "Active ✅")}`,
  ];

  if (!paused && cmdNames.length > 0) {
    lines.push("", formatNumberedCommandsHtml("⚡ Commands", cmdNames, { maxItems: 25 }));
  }

  const rows = [
    [{ text: "🗑️ Remove Plugin", callback_data: `ep:${ownerId}:rm:${idx}:${page}` }],
    [
      { text: "⬅️ Back to Installed", callback_data: `ep:${ownerId}:ls:${page}` },
      { text: "🛍️ Store", callback_data: `ep:${ownerId}:st:0:0` },
    ],
  ];

  return { text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

function formatInstallSummary(report, targetLabel, addedCommands = []) {
  const topSuccess = (report.success || []).filter((s) => Boolean(s?.url));
  const hasFailures = (report.failed || []).length > 0;
  const heading =
    topSuccess.length === 0 && hasFailures
      ? `❌ ${b(`Installation Failed (${targetLabel})`)}`
      : hasFailures
        ? `⚠️ ${b(`Partial Installation (${targetLabel})`)}`
        : `✅ ${b(`Installation Summary (${targetLabel})`)}`;

  const lines = [
    heading,
    i(`⏱️ Time: ${report.duration_ms}ms | 📦 Batch: ${report.batches}`),
    "",
  ];
  if (report.success.length > 0) {
    lines.push(b("🎉 Installed / Updated:"));
    for (const s of report.success) {
      const icon = s.status === "INSTALLED" ? "🆕" : "🔄";
      const badge = s.supportedPlatforms ? ` ${code(pluginManager.formatPlatformBadge(s.supportedPlatforms))}` : "";
      lines.push(`${icon} ${b(s.filename)} ${i(`(${(s.size / 1024).toFixed(1)} KB)`)}${badge}`);
      if (s.dependencies) lines.push(`   └ 🔗 Deps: ${s.dependencies.length}`);
    }
    if (addedCommands.length > 0) {
      lines.push("", formatNumberedCommandsHtml("⚡ Installed Command(s)", addedCommands));
    }
    lines.push("");
  }
  if (report.failed.length > 0) {
    lines.push(b("❌ Failed:"));
    for (const f of report.failed) {
      lines.push(`⚠️ ${b(f.filename || "Unknown")}\n   └ ${esc(f.reason || "Unknown error")}`);
    }
    lines.push("");
  }
  lines.push(`📊 ${b("Total:")} ${i(`${report.processed_count} file(s) processed.`)}`);
  return lines.join("\n").trim();
}

export default [
  cmd(
    {
      name: "installp",
      alias: ["addplugin", "pinstall"],
      category: "plugins",
      platform: PLATFORM,
      usage: "url [--both]",
      desc: "Install external Telegram plugins from GitHub Raw or Gist URLs (supports --both in WA+TG mode).",
      react: "📦",
      rule: 1,
    },
    async (_bot, msg, { args, prefix, command }) => {
      const rawInputs = parseInputs(args);
      if (rawInputs.length === 0) {
        return {
          executed: false,
          metadata: await msg.html(`ℹ️ Provide GitHub/Gist Raw URL(s).\n${b("Ex:")} ${code(`${prefix + command} url1, url2`)}`),
        };
      }

      const validUrls = rawInputs.filter((u) => isValidPluginUrl(u));
      if (validUrls.length === 0) {
        return {
          executed: false,
          metadata: await msg.html(`❌ No valid ${i("GitHub/Gist Raw URLs")} found.`),
        };
      }

      const installBoth =
        args.some((a) => /^--?both$/i.test(a)) &&
        getActivePlatforms().includes("WA");

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      try {
        const tgReport = await pluginManager.install(validUrls, true, () => {}, { platform: "TG" });
        let tgAdded = [];
        if (tgReport.success.length > 0) {
          await persistInstalledSuccess("TG", tgReport.success);
          await loadPlugins(getPluginDirectory("TG"), true);
          const tgFiles = tgReport.success.filter((s) => s.url);
          tgAdded = collectCommandsForPlatformFiles("TG", tgFiles.map((s) => s.filename), tgFiles);
        }

        let finalText = formatInstallSummary(tgReport, "TG", tgAdded);

        if (installBoth) {
          const waReport = await pluginManager.install(validUrls, true, () => {}, { platform: "WA" });
          let waAdded = [];
          if (waReport.success.length > 0) {
            await persistInstalledSuccess("WA", waReport.success);
            await loadPlugins(getPluginDirectory("WA"), true);
            const waFiles = waReport.success.filter((s) => s.url);
            waAdded = collectCommandsForPlatformFiles("WA", waFiles.map((s) => s.filename), waFiles);
          }
          finalText += `\n\n${formatInstallSummary(waReport, "WA", waAdded)}`;
        }

        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, finalText);
        return { executed: true, metadata: waiting };
      } catch (e) {
        logIt.error(e, { label: "[TG]" });
        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, `❌ ${b("Critical Error:")}\n${esc(e.message)}`);
        return { executed: false, metadata: waiting };
      }
    },
  ),

  cmd(
    {
      name: "uninstallp",
      alias: ["removeplugin", "pdelete", "delplugin"],
      category: "plugins",
      platform: PLATFORM,
      usage: "url|filename|--deleteall",
      desc: "Uninstall Telegram external plugins (never deletes WhatsApp plugins; preserves shared helpers still used by WA).",
      react: "🗑️",
      rule: 1,
    },
    async (_bot, msg, { args, prefix, command }) => {
      const isDeleteAll = args.some((a) => a.toLowerCase() === "--deleteall");

      if (isDeleteAll) {
        const waiting = await msg.wa(Cg.RESPONSE.wait);
        try {
          const current = await getInstalledRecords("TG");
          if (current.length === 0) {
            await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, "ℹ️ No Telegram external plugins are currently installed.");
            return { executed: false, metadata: waiting };
          }
          const targets = current.map((p) => p.filename || p.url);
          const removedCommands = collectCommandsForPlatformFiles(
            "TG",
            current.map((p) => p.filename || String(p.url || "").split("?")[0].split("/").pop()),
          );
          await pluginManager.uninstall(targets, () => {}, { platform: "TG" });
          await saveInstalledRecords("TG", []);
          await loadPlugins(getPluginDirectory("TG"), true);

          const delAllMsg = [
            `✅ ${b("Successfully uninstalled all Telegram external plugins.")}`,
            removedCommands.length ? formatNumberedCommandsHtml("⚡ Removed Command(s)", removedCommands) : "",
          ].filter(Boolean).join("\n\n");

          await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, delAllMsg);
          return { executed: true, metadata: waiting };
        } catch (e) {
          logIt.error(e, { label: "[TG]" });
          await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, `❌ ${b("Error:")}\n${esc(e.message)}`);
          return { executed: false, metadata: waiting };
        }
      }

      const targets = parseInputs(args);
      if (targets.length === 0) {
        return {
          executed: false,
          metadata: await msg.html(`ℹ️ Provide filename(s) or URL(s).\n${b("Ex:")} ${code(`${prefix + command} towers.js`)}`),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      try {
        const preSnap = snapshotPlatformCommands("TG");
        const report = await pluginManager.uninstall(targets, () => {}, { platform: "TG" });
        const removedItems = [...report.deleted];

        const current = await getInstalledRecords("TG");
        for (const t of targets) {
          const cleanName = String(t).split(/[\\/]/).pop().split("?")[0];
          const pausedMatch = current.find(
            (rec) => rec.paused && (rec.url === t || rec.filename === cleanName || rec.filename === `${cleanName}.js`),
          );
          if (pausedMatch && !removedItems.some((r) => r.filename === pausedMatch.filename)) {
            removedItems.push({ filename: pausedMatch.filename, url: pausedMatch.url, dependencies_removed: [] });
          }
        }

        if (removedItems.length > 0) {
          await removeInstalledFromDb("TG", removedItems);
          await loadPlugins(getPluginDirectory("TG"), true);
        }

        const removedCommands = [];
        const seenCmds = new Set();
        for (const d of removedItems) {
          for (const c of preSnap.get(d.filename) || []) {
            if (!seenCmds.has(c)) {
              seenCmds.add(c);
              removedCommands.push(c);
            }
          }
        }

        const lines = [`🗑️ ${b("Uninstall Report (TG)")}`, ""];
        if (removedItems.length > 0) {
          lines.push(b("✅ Deleted Plugin(s):"));
          for (const d of removedItems) {
            lines.push(`🔷 ${b(d.filename)}`);
            if (d.dependencies_removed?.length > 0) {
              lines.push(`   └ 🚮 Removed unused deps: ${d.dependencies_removed.length}`);
            }
          }
          if (removedCommands.length > 0) {
            lines.push("", formatNumberedCommandsHtml("⚡ Removed Command(s)", removedCommands));
          }
          lines.push("");
        }
        const remainingFailed = report.failed.filter(
          (f) => !removedItems.some((d) => d.filename === f.name),
        );
        if (remainingFailed.length > 0) {
          lines.push(b("❌ Failed / Not Found:"));
          for (const f of remainingFailed) {
            const cleanReason = f.reason.replace("File not found in externalPlugins", "Not installed (TG External)");
            lines.push(`⚠️ ${b(f.name)}: ${i(cleanReason)}`);
          }
        }
        if (removedItems.length === 0 && remainingFailed.length === 0) {
          lines.push("⚠️ No files were modified.");
        }

        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, lines.join("\n").trim());
        return { executed: true, metadata: waiting };
      } catch (e) {
        logIt.error(e, { label: "[TG]" });
        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, `❌ ${b("Error:")}\n${esc(e.message)}`);
        return { executed: false, metadata: waiting };
      }
    },
  ),

  cmd(
    {
      name: "reloadp",
      alias: ["refreshp"],
      category: "plugins",
      platform: PLATFORM,
      react: "🔄",
      rule: 1,
      desc: "Reloads active plugins and shows line-by-line changes.",
    },
    async (_bot, msg) => {
      try {
        const oldCache = new Map(sourceCache);
        const r = await loadActivePlugins(true);

        const changes = [];
        const deletedFiles = [];
        for (const [fileName, newContent] of sourceCache) {
          const oldContent = oldCache.get(fileName);
          if (oldContent !== newContent) {
            const lines = getLineChanges(oldContent, newContent);
            if (lines.length > 0) {
              const display = lines.length > 10 ? `${lines.slice(0, 5).join(", ")}...` : lines.join(", ");
              changes.push(`${fileName}: ${display}`);
            }
          }
        }
        for (const [fileName] of oldCache) {
          if (!sourceCache.has(fileName)) deletedFiles.push(fileName);
        }

        const sections = [];
        if (changes.length) {
          sections.push(`🎉 CHANGES (line no.):\n${changes.map((e, idx) => `${idx + 1}. ${e}`).join("\n")}`);
        }
        if (deletedFiles.length) {
          sections.push(`🗑️ DELETED FILES:\n${deletedFiles.map((e, idx) => `${idx + 1}. ${e}`).join("\n")}`);
        }
        if (r.failed.length) {
          sections.push(`⚠️ ERRORED FILES:\n${r.failed.map((f, idx) => `${idx + 1}. ${f.file}\n└ ${f.error}`).join("\n")}`);
        }

        if (sections.length === 0) {
          return {
            executed: true,
            metadata: await msg.html(`✅ ${b(`${r.loaded.length} plugins reloaded!`)} ${i("No file changes detected.")}`),
          };
        }
        return {
          executed: true,
          metadata: await msg.html(
            `✅ ${b(`${r.loaded.length + r.failed.length} plugins reloaded!`)}\n\n<pre>${esc(sections.join("\n\n"))}</pre>`,
          ),
        };
      } catch (e) {
        logIt.error(e, { label: "[TG]" });
        return { executed: false, metadata: await msg.html(`❌ ${b("Reload Failed:")} ${esc(e.message)}`) };
      }
    },
  ),

  cmd(
    {
      name: "listp",
      alias: ["listplugins", "installedplugins", "externalplugins", "plugins", "pluginlist", "pluginslist"],
      category: "plugins",
      platform: PLATFORM,
      desc: "Lists all installed Telegram external plugins with tap-to-inspect details.",
      react: "📋",
      rule: 0,
    },
    async (_bot, msg) => {
      const view = await buildInstalledHomeView({ ownerId: msg.sender, page: 0 });
      return {
        executed: true,
        metadata: await msg.reply(view.text, {
          parse_mode: "HTML",
          reply_markup: view.markup,
        }),
      };
    },
  ),

  cmd(
    {
      name: "storep",
      alias: ["pstore", "pluginstore", "pluginshop", "shopplugin"],
      category: "plugins",
      platform: PLATFORM,
      desc: "Browse and install external plugins from the official multi-platform store.",
      react: "🛍️",
      rule: 0,
    },
    async (_bot, msg, { args = [] }) => {
      const showAll = args.some((a) => /^--?all$/i.test(a));
      const waiting = await msg.wa(Cg.RESPONSE.wait);
      try {
        const view = await buildStoreHomeView({ ownerId: msg.sender, page: 0, showAll, forceRefresh: true });
        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, view.text, view.markup);
        return { executed: view.ok, metadata: waiting };
      } catch (e) {
        logIt.error(e, { label: "[TG]" });
        await safeEditHtml(msg.telegram, msg.chat, waiting.message_id, `❌ ${b("Store Error:")}\n${esc(e.message)}`);
        return { executed: false, metadata: waiting };
      }
    },
  ),

  cmd({ on: "callback_query", platform: PLATFORM }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("ep:")) return;

    const parts = data.split(":");
    const owner = parts[1];
    const action = parts[2];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (action === "noop") return answer();
    if (!owner || tapperId !== owner) {
      return answer("⛔ Open your own plugin menu with /storep or /listp.", false);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    const telegram = ctx.telegram;

    if (action === "st" || action === "ref") {
      const page = Number.parseInt(parts[3], 10) || 0;
      const showAll = parts[4] === "1";
      await answer(action === "ref" ? "🔄 Refreshing store..." : undefined);
      const view = await buildStoreHomeView({
        ownerId: owner,
        page,
        showAll,
        forceRefresh: action === "ref",
      });
      await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
      return;
    }

    if (action === "dt") {
      const allIdx = Number.parseInt(parts[3], 10);
      const page = Number.parseInt(parts[4], 10) || 0;
      const showAll = parts[5] === "1";
      await answer();
      const view = await buildPluginDetailView({ ownerId: owner, allIdx, page, showAll });
      await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
      return;
    }

    if (action === "ls") {
      const page = Number.parseInt(parts[3], 10) || 0;
      await answer();
      const view = await buildInstalledHomeView({ ownerId: owner, page });
      await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
      return;
    }

    if (action === "lsd") {
      const idx = Number.parseInt(parts[3], 10);
      const page = Number.parseInt(parts[4], 10) || 0;
      await answer();
      const view = await buildInstalledDetailView({ ownerId: owner, idx, page });
      await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
      return;
    }

    // Mutating actions require owner/mod privileges (rule 1 parity)
    const allowed = await isOwnerOrMod(tapperId);
    if (!allowed) {
      return answer("⛔ Only bot owners & mods can install or uninstall plugins.", true);
    }

    try {
      await withLock("tg_ext_plugins", async () => {
      if (action === "inst") {
        const allIdx = Number.parseInt(parts[3], 10);
        const mode = parts[4] || "tg";
        const page = Number.parseInt(parts[5], 10) || 0;
        const showAll = parts[6] === "1";

        const cat = await getStoreCatalog(false);
        const entry = cat.status ? cat.all[allIdx] : null;
        if (!entry) return answer("❌ Plugin entry expired. Tap Refresh.", true);
        if (!entry.installable) {
          return answer(`🔒 ${entry.incompatibilityReason || "Incompatible plugin"}`, true);
        }

        await answer(`📦 Installing ${entry.name}...`);
        const notes = [];

        const tgUrl = entry.platforms?.TG || entry.platforms?.ALL;
        if (tgUrl) {
          const rep = await pluginManager.install(
            [{ url: tgUrl, filename: entry.filename, platform: "TG" }],
            true,
            () => {},
            { platform: "TG" },
          );
          const tgFiles = rep.success.filter((s) => Boolean(s?.url));
          let loadFailures = [];
          if (tgFiles.length > 0) {
            const loadRes = await loadPlugins(getPluginDirectory("TG"), true);
            loadFailures = (loadRes?.failed || []).filter((f) =>
              String(f?.file || "").endsWith(`/${entry.filename}`),
            );
            if (loadFailures.length === 0) {
              await persistInstalledSuccess("TG", tgFiles);
              const addedCmds = collectCommandsForPlatformFiles("TG", [entry.filename], tgFiles);
              notes.push(`✅ Installed on ${b("TG")}`);
              if (addedCmds.length > 0) {
                notes.push(formatNumberedCommandsHtml("⚡ Installed Command(s)", addedCmds, { maxItems: 25 }));
              }
            }
          }
          const tgSummary = summarizeStoreInstallReport(rep, "TG", { loadFailures });
          if (tgSummary.errorLines.length > 0) {
            notes.push(...tgSummary.errorLines);
          } else if (tgFiles.length === 0) {
            notes.push(`❌ ${b("TG install failed:")} No plugin file was installed.`);
          }
        } else {
          notes.push(`❌ ${b("TG install failed:")} No Telegram download URL configured for this entry.`);
        }

        if (mode === "both" && getActivePlatforms().includes("WA")) {
          const waUrl = entry.platforms?.WA || entry.platforms?.ALL;
          if (waUrl) {
            const repWa = await pluginManager.install(
              [{ url: waUrl, filename: entry.filename, platform: "WA" }],
              true,
              () => {},
              { platform: "WA" },
            );
            const waFiles = repWa.success.filter((s) => Boolean(s?.url));
            let waLoadFailures = [];
            if (waFiles.length > 0) {
              const waLoadRes = await loadPlugins(getPluginDirectory("WA"), true);
              waLoadFailures = (waLoadRes?.failed || []).filter((f) =>
                String(f?.file || "").endsWith(`/${entry.filename}`),
              );
              if (waLoadFailures.length === 0) {
                await persistInstalledSuccess("WA", waFiles);
                notes.push(`✅ Also installed on ${b("WA")}`);
              }
            }
            const waSummary = summarizeStoreInstallReport(repWa, "WA", { loadFailures: waLoadFailures });
            if (waSummary.errorLines.length > 0) {
              notes.push(...waSummary.errorLines);
            } else if (waFiles.length === 0) {
              notes.push(`❌ ${b("WA install failed:")} No plugin file was installed.`);
            }
          }
        }

        const view = await buildPluginDetailView({ ownerId: owner, allIdx, page, showAll, note: notes.join("\n") });
        await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
        return;
      }

      if (action === "rmdt") {
        const allIdx = Number.parseInt(parts[3], 10);
        const page = Number.parseInt(parts[4], 10) || 0;
        const showAll = parts[5] === "1";
        const cat = await getStoreCatalog(false);
        const entry = cat.status ? cat.all[allIdx] : null;
        if (!entry) return answer("❌ Plugin entry expired. Tap Refresh.", true);

        await answer(`🗑️ Removing ${entry.filename}...`);
        const removedCmds = collectCommandsForPlatformFiles("TG", [entry.filename]);
        const rep = await pluginManager.uninstall([entry.filename], () => {}, { platform: "TG" });
        await removeInstalledFromDb("TG", [{ filename: entry.filename, url: entry.url }]);
        if (rep.deleted.length > 0) {
          await loadPlugins(getPluginDirectory("TG"), true);
        }
        const note = [
          `🗑️ Removed from ${b("TG")}.`,
          removedCmds.length ? formatNumberedCommandsHtml("⚡ Removed Command(s)", removedCmds, { maxItems: 25 }) : "",
        ].filter(Boolean).join("\n");
        const view = await buildPluginDetailView({ ownerId: owner, allIdx, page, showAll, note });
        await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
        return;
      }

      if (action === "instAll") {
        const page = Number.parseInt(parts[3], 10) || 0;
        const showAll = parts[4] === "1";
        const cat = await getStoreCatalog(false);
        if (!cat.status) return answer("❌ Store unavailable.", true);
        const compat = cat.all.filter((p) => p.installable);
        if (compat.length === 0) return answer("ℹ️ No compatible TG plugins available.", true);

        await answer(`📦 Installing ${compat.length} plugin(s)...`);
        const items = compat.map((p) => ({
          url: p.platforms?.TG || p.platforms?.ALL || p.url,
          filename: p.filename,
          platform: "TG",
        }));
        const rep = await pluginManager.install(items, true, () => {}, { platform: "TG" });
        const okFiles = rep.success.filter((s) => Boolean(s?.url));
        let addedCmds = [];
        if (okFiles.length > 0) {
          await persistInstalledSuccess("TG", okFiles);
          await loadPlugins(getPluginDirectory("TG"), true);
          addedCmds = collectCommandsForPlatformFiles("TG", okFiles.map((s) => s.filename), okFiles);
        }
        const summary = summarizeStoreInstallReport(rep, "TG", { maxErrors: 5 });
        const noteLines = [];
        if (okFiles.length > 0) {
          noteLines.push(
            `✅ Installed ${okFiles.length} plugin(s) on TG${summary.failures.length ? ` (${summary.failures.length} failed)` : ""}.`,
          );
        }
        if (summary.errorLines.length > 0) {
          noteLines.push(...summary.errorLines);
        } else if (okFiles.length === 0) {
          noteLines.push(`❌ ${b("TG install failed:")} No plugins were installed.`);
        }
        if (addedCmds.length > 0) {
          noteLines.push(formatNumberedCommandsHtml("⚡ Installed Command(s)", addedCmds, { maxItems: 25 }));
        }
        const view = await buildStoreHomeView({ ownerId: owner, page, showAll, note: noteLines.join("\n") });
        await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
        return;
      }

      if (action === "rm") {
        const idx = Number.parseInt(parts[3], 10);
        const page = Number.parseInt(parts[4], 10) || 0;
        const stored = await getInstalledRecords("TG");
        const rec = stored[idx];
        if (!rec) {
          await answer("ℹ️ Already removed.");
          const view = await buildInstalledHomeView({ ownerId: owner, page: 0 });
          await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
          return;
        }
        const targetName = rec.filename || String(rec.url || "").split("?")[0].split("/").pop();
        const removedCmds = collectCommandsForPlatformFiles("TG", [targetName]);
        await answer(`🗑️ Removing ${targetName}...`);
        const rep = await pluginManager.uninstall([targetName], () => {}, { platform: "TG" });
        await removeInstalledFromDb("TG", [{ filename: targetName, url: rec.url }]);
        if (rep.deleted.length > 0) {
          await loadPlugins(getPluginDirectory("TG"), true);
        }
        const note = [
          `🗑️ Removed ${code(targetName)} from ${b("TG")}.`,
          removedCmds.length ? formatNumberedCommandsHtml("⚡ Removed Command(s)", removedCmds, { maxItems: 25 }) : "",
        ].filter(Boolean).join("\n");
        const view = await buildInstalledHomeView({ ownerId: owner, page, note });
        await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
        return;
      }

      if (action === "rmAll") {
        const stored = await getInstalledRecords("TG");
        if (stored.length === 0) return answer("ℹ️ Nothing to remove.");
        await answer("🗑️ Removing all TG external plugins...");
        const targets = stored.map((p) => p.filename || p.url);
        const removedCmds = collectCommandsForPlatformFiles(
          "TG",
          stored.map((p) => p.filename || String(p.url || "").split("?")[0].split("/").pop()),
        );
        await pluginManager.uninstall(targets, () => {}, { platform: "TG" });
        await saveInstalledRecords("TG", []);
        await loadPlugins(getPluginDirectory("TG"), true);
        const note = [
          "✅ Removed all Telegram external plugins (WhatsApp plugins untouched).",
          removedCmds.length ? formatNumberedCommandsHtml("⚡ Removed Command(s)", removedCmds, { maxItems: 25 }) : "",
        ].filter(Boolean).join("\n");
        const view = await buildInstalledHomeView({ ownerId: owner, page: 0, note });
        await safeEditHtml(telegram, chatId, msgId, view.text, view.markup);
      }
      });
    } catch (err) {
      logIt.error(`Telegram storep callback (${action}) failed:`, err, { label: "[TG]" });
      await safeEditHtml(
        telegram,
        chatId,
        msgId,
        `❌ ${b("Plugin Store Error:")}\n${esc(formatFailureReason(err?.message || String(err)))}`,
        { inline_keyboard: [[{ text: "⬅️ Back to Store", callback_data: `ep:${owner}:st:0:0` }]] },
      ).catch(() => {});
    }
  }),
];
