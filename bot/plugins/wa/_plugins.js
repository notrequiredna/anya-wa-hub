import { cmd, loadActivePlugins, loadPlugins, fileTracker, commands, sourceCache } from "#core/plugins.js";
import { pluginManager } from "#core/plugins.external.js";
import func from "#core/utilities.js";
import Cg from "../../config.js";
import { getCurrentPlatform, getPluginDirectory } from "#core/platform.js";

const parseInputs = (args) => {
  return args
    .join(" ")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s);
};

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

function collectWaCommandsForFiles(filenames, fallbackSuccess = []) {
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
      if (key.startsWith("plugins/wa/") && key.endsWith(`/${filename}`)) {
        for (const c of cmdList || []) add(c);
      }
    }
  }

  for (const item of fallbackSuccess) {
    if (Array.isArray(item?.commands)) {
      for (const c of item.commands) add(c?.name || c);
    }
  }

  return names;
}

function formatWaNumberedCommands(headerLabel, cmdNames) {
  if (!cmdNames.length) return "";
  const list = cmdNames.map((name, idx) => `${idx + 1}. ${name}`).join("\n");
  return `\n\`${headerLabel} (${cmdNames.length}):\`\n${list}\n`;
}

function getLineChanges(oldText, newText) {
  if (!oldText) return ["(New File)"];
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);
  const changedLines = [];
  newLines.forEach((line, index) => {
    if (line !== oldLines[index]) {
      changedLines.push(index + 1);
    }
  });
  return changedLines;
}

export default [

  cmd({
    on: "category",
    category: "plugins",
    category_symbol: "🔌",
    commands_symbol: "🪶",
    category_desc:
      "Various commands to manipulate external plugin's installation and deletion.",
  }),
  
  cmd(
    {
      name: "installp",
      alias: ["addplugin", "pinstall"],
      category: "plugins",
      usage: "url",
      desc: "Installs external plugins from GitHub Raw or Gist URLs (supports multiple urls separated by commas and spaces).",
      react: "📦",
      rule: 1,
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const rawInputs = parseInputs(args);
      if (rawInputs.length === 0)
        return {
          executed: false,
          metadata: await msg.reply(
            `ℹ️ Provide URLs.\n*Ex:* \`${prefix + command} url1, url2 ...\``,
          ),
        };

      const validUrls = rawInputs.filter((url) => isValidPluginUrl(url));
      if (validUrls.length === 0)
        return {
          executed: false,
          metadata: await msg.reply(
            "❌ No valid _GitHub/Gist Raw URLs_ found.",
          ),
        };

      const processingMsg = await msg.reply(Cg.RESPONSE.wait);
      const statusKey = processingMsg?.key;

      try {
        const report = await pluginManager.install(
          validUrls,
          false,
          async (status) => {
            if (status.status === "QUEUED" && status.position >= 5) {
              await func.delay(200);
              await msg.edit(
                `*⏳ System Busy...*\n\n*#️⃣ Queue Position:* #${status.position}\n\nPlease wait...`,
                { key: statusKey },
              );
            }
          },
          { platform: "WA" },
        );

        let txt = `*✅ Installation Summary*\n`;
        txt += `_⏱️ Time: ${report.duration_ms}ms | 📦 Batch: ${report.batches}_\n\n`;

        if (report.success.length > 0) {
          const installedFiles = report.success.filter((s) => s.url);
          txt += `\n\`🎉 Installed / Updated:\`\n\n`;
          report.success.forEach((s) => {
            const icon = s.status === "INSTALLED" ? "🆕" : "🔄";
            txt += `${icon} *${s.filename}* _(${(s.size / 1024).toFixed(1)}KB)_\n`;
            if (s.dependencies)
              txt += `   └ 🔗 Deps: ${s.dependencies.length}\n`;
          });
          txt += "\n";

          const dbData = await global.db.get({
            category: "PLUGINS.WA",
            id: "single_instance",
          });
          const currentPlugins = dbData?.external_plugins || [];

          report.success.forEach((item) => {
            if (!item.url) return;

            const existingIndex = currentPlugins.findIndex(
              (p) => p.url === item.url && String(p.platform || "WA").toUpperCase() === getCurrentPlatform(),
            );
            const now = Date.now();

            if (existingIndex !== -1) {
              currentPlugins[existingIndex].filename = item.filename;
              currentPlugins[existingIndex].supportedPlatforms = item.supportedPlatforms || ["WA"];
              currentPlugins[existingIndex].minVersion = item.minVersion || null;
              delete currentPlugins[existingIndex].paused;
              delete currentPlugins[existingIndex].pausedReason;
              currentPlugins[existingIndex].updateTimestamp = now;
            } else {
              currentPlugins.push({
                url: item.url,
                filename: item.filename,
                platform: "WA",
                supportedPlatforms: item.supportedPlatforms || ["WA"],
                minVersion: item.minVersion || null,
                installTimestamp: now,
                updateTimestamp: now,
              });
            }
          });

          await global.db.create({
            category: "PLUGINS.WA",
            id: "single_instance",
            data: { external_plugins: currentPlugins },
          });

          await loadPlugins(getPluginDirectory("WA"), true);

          const addedCommands = collectWaCommandsForFiles(
            installedFiles.map((s) => s.filename),
            installedFiles,
          );
          txt += formatWaNumberedCommands("⚡ Installed Command(s)", addedCommands);
        }

        if (report.failed.length > 0) {
          txt += `\n\`❌ Failed File(s):\`\n\n`;
          report.failed.forEach((f) => {
            txt += `⚠️ *${f.filename || "Unknown"}*\n   └ ${f.reason}\n`;
          });
          txt += "\n";
        }

        txt += `\n\n📊 *Total:* _${report.processed_count} file(s) processed._`;
        
        return {
          executed: true,
          metadata: await msg.edit(txt, { key: statusKey }),
        };
      } catch (e) {
        logIt.error(e);
        return {
          executed: false,
          metadata: await msg.edit(`❌ *Critical Error:*\n${e.message}`, {
            key: statusKey,
          }),
        };
      }
    },
  ),

  cmd(
    {
      name: "uninstallp",
      alias: ["removeplugin", "pdelete", "delplugin"],
      category: "plugins",
      usage: "url|filename|--deleteall",
      desc: "Uninstalls external plugins using filename or external plugin url. (supports multiple urls/filenames seperated by commas and spaces.)",
      react: "🗑️",
      rule: 1,
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const isDeleteAll = args.some((a) => a.toLowerCase() === "--deleteall");

      if (isDeleteAll) {
        const processingMsg = await msg.reply(Cg.RESPONSE.wait);
        try {
          const dbData = await global.db.get({
            category: "PLUGINS.WA",
            id: "single_instance",
          });
          const currentPlugins = dbData?.external_plugins || [];

          if (currentPlugins.length === 0) {
            return {
              executed: false,
              metadata: await msg.edit(
                "ℹ️ No external plugins are currently installed.",
                { key: processingMsg.key },
              ),
            };
          }

          const waPlugins = currentPlugins.filter(
            (p) => String(p.platform || "WA").toUpperCase() === getCurrentPlatform(),
          );
          const allUrls = waPlugins.map((p) => p.url);
          const allFilenames = waPlugins.map(
            (p) => p.filename || String(p.url || "").split("?")[0].split("/").pop(),
          );
          const removedCommands = collectWaCommandsForFiles(allFilenames);

          await pluginManager.uninstall(allUrls, () => {}, { platform: "WA" });

          const remainingPlugins = currentPlugins.filter(
            (plugin) => String(plugin.platform || "WA").toUpperCase() !== getCurrentPlatform(),
          );
          if (remainingPlugins.length === 0) {
            await global.db.delete({
              category: "PLUGINS.WA",
              key: "external_plugins",
              id: "single_instance",
            });
          } else {
            await global.db.create({
              category: "PLUGINS.WA",
              id: "single_instance",
              data: { external_plugins: remainingPlugins },
            });
          }

          await loadPlugins(getPluginDirectory("WA"), true);

          const delAllTxt =
            `✅ *Successfully uninstalled and deleted all external plugins.*` +
            formatWaNumberedCommands("⚡ Removed Command(s)", removedCommands);

          return {
            executed: true,
            metadata: await msg.edit(delAllTxt.trim(), { key: processingMsg.key }),
          };
        } catch (e) {
          logIt.error(e);
          return {
            executed: false,
            metadata: await msg.edit(`❌ *Error:*\n${e.message}`, {
              key: processingMsg.key,
            }),
          };
        }
      }

      const targets = parseInputs(args);
      if (targets.length === 0)
        return {
          executed: false,
          metadata: await msg.reply(
            `ℹ️ Provide filenames/urls.\n*Ex:* \`${prefix + command} test.js, url1 ...\``,
          ),
        };

      const processingMsg = await msg.reply(Cg.RESPONSE.wait);
      const statusKey = processingMsg?.key;

      try {
        // Snapshot commands registered by each WA external file BEFORE uninstall/reload
        const preUninstallCommands = new Map();
        for (const [key, cmdList] of fileTracker.entries()) {
          if (key.startsWith("plugins/wa/")) {
            preUninstallCommands.set(key.split("/").pop(), [...(cmdList || [])]);
          }
        }

        const report = await pluginManager.uninstall(
          targets,
          async (status) => {
            if (status.status === "QUEUED" && status.position >= 5) {
              await func.delay(200);
              await msg.edit(
                `*⏳ System Busy...*\n\n*#️⃣ Queue Position:* #${status.position}\n\nPlease wait...`,
                { key: statusKey },
              );
            }
          },
          { platform: "WA" },
        );

        let txt = `*🗑️ Uninstall Report*\n`;

        if (report.deleted.length > 0) {
          txt += `\n\`✅ Deleted File(s):\`\n`;
          const removedCommands = [];
          const seenCmds = new Set();
          report.deleted.forEach((d) => {
            txt += `🔷 *${d.filename}*\n`;
            if (d.dependencies_removed.length > 0) {
              txt += `   └ _🚮 Removed Dependencies: ${d.dependencies_removed.length}_\n`;
            }
            for (const c of preUninstallCommands.get(d.filename) || []) {
              if (!seenCmds.has(c)) {
                seenCmds.add(c);
                removedCommands.push(c);
              }
            }
          });
          txt += formatWaNumberedCommands("⚡ Removed Command(s)", removedCommands);
        }

        if (report.failed.length > 0) {
          txt += `\n\`❌ Failed / Not Found:\`\n`;
          report.failed.forEach((f) => {
            let cleanReason = f.reason.replace(
              "File not found in externalPlugins",
              "Not installed (External)",
            );
            txt += `✈️ *${f.name}*: _${cleanReason}_\n`;
          });
        }

        if (report.total_removed === 0 && report.failed.length === 0) {
          txt += "\n⚠️ No files were modified.";
        }

        if (report.total_removed > 0) {
          const dbData = await global.db.get({
            category: "PLUGINS.WA",
            id: "single_instance",
          });
          const currentPlugins = dbData?.external_plugins || [];

          const updatedPlugins = currentPlugins.filter((pluginObj) => {
            const isDeleted = String(pluginObj.platform || "WA").toUpperCase() === getCurrentPlatform() && report.deleted.some((d) => {
              if (d.url && d.url === pluginObj.url) return true;
              const dbFilename = pluginObj.url.split("/").pop();
              return dbFilename === d.filename;
            });
            return !isDeleted;
          });

          if (updatedPlugins.length === 0) {
            await global.db.delete({
              category: "PLUGINS.WA",
              key: "external_plugins",
              id: "single_instance",
            });
          } else {
            await global.db.create({
              category: "PLUGINS.WA",
              id: "single_instance",
              data: { external_plugins: updatedPlugins },
            });
          }
        }

        await loadPlugins(getPluginDirectory("WA"), true);

        return {
          executed: true,
          metadata: await msg.edit(txt, { key: statusKey }),
        };
      } catch (e) {
        logIt.error(e);
        return {
          executed: false,
          metadata: await msg.edit(`❌ *Error:*\n${e.message}`, {
            key: statusKey,
          }),
        };
      }
    },
  ),
  
    cmd(
    {
      name: "reloadp",
      alias: ["refreshp"],
      category: "plugins",
      react: "🔄",
      rule: 1,
      desc: "Reloads plugin(s) and shows line-by-line changes.",
    },
    async (AnyaBotV3, msg) => {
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
              const display =
                lines.length > 10
                  ? `${lines.slice(0, 5).join(", ")}...`
                  : lines.join(", ");
              changes.push(`${fileName}: ${display}`);
            }
          }
        }

        for (const [fileName] of oldCache) {
          if (!sourceCache.has(fileName)) {
            deletedFiles.push(fileName);
          }
        }

        let report = "";

        if (changes.length) {
          report +=
            "🎉CHANGES (line no.):\n\n" +
            changes.map((entry, i) => `${i + 1}. ${entry}`).join("\n") +
            "\n\n";
        }

        if (deletedFiles.length) {
          report +=
            "🗑️DELETED FILES:\n\n" +
            deletedFiles.map((entry, i) => `${i + 1}. ${entry}`).join("\n") +
            "\n\n";
        }

        if (r.failed.length) {
          report +=
            "⚠️ERRORED FILES:\n\n" +
            r.failed
              .map(({ file, error }, i) => `${i + 1}. ${file}\n└ ${error}`)
              .join("\n") +
            "\n\n";
        }

        if (!report) {
          return msg.reply(
            "*✅ " +
              r.loaded.length +
              " Plugins reloaded!* But no changes found.",
            {
              style: "italic",
            },
          );
        } else {
          return msg.reply(
            `*✅ _${r.loaded.length + (r.failed.length || 0)}_ Plugins Reloaded!* \n\n\`\`\`${report}\`\`\``.trim(),
          );
        }
      } catch (e) {
        logIt.error(e);
        msg.reply(`❌ Reload Failed: ${e.message}`);
      }
    },
  ),
  
  cmd(
    {
      name: "listp",
      alias: ["listplugins", "installedplugins", "externalplugins", "plugins", "pluginlist", "pluginslist"],
      category: "plugins",
      desc: "Lists all installed external plugins with their commands and categories.",
      react: "📋",
      //rule: 1,
    },
    async (AnyaBotV3, msg, { prefix, command }) => {
    //  try {
        const dbData = await global.db.get({
          category: "PLUGINS.WA",
          id: "single_instance",
        });
        const storedPlugins = dbData?.external_plugins || [];

        if (storedPlugins.length === 0) {
          return {
            executed: false,
            metadata: await msg.reply("ℹ️ No external plugin(s) are currently installed."),
          };
        }

        let totalCmds = 0;
        const allCategories = new Set();
        const pluginDetails = [];

        storedPlugins.forEach((p, index) => {
          const filename = p.url.split("/").pop();

          let matchedKey = null;
          for (const key of fileTracker.keys()) {
            if (key.startsWith("plugins/wa/") && key.endsWith(`/${filename}`)) {
              matchedKey = key;
              break;
            }
          }

          const cmdNames = matchedKey ? fileTracker.get(matchedKey) || [] : [];
          totalCmds += cmdNames.length;

          const fileCategories = new Set();
          cmdNames.forEach((cName) => {
            const cmdObj = commands.get(cName);
            if (cmdObj && cmdObj.category) {
              fileCategories.add(cmdObj.category);
              allCategories.add(cmdObj.category);
            }
          });

          pluginDetails.push({
            num: index + 1,
            filename: filename,
            cmdCount: cmdNames.length,
            categories: Array.from(fileCategories).join(", ") || "None",
            paused: Boolean(p.paused),
            pausedReason: p.pausedReason || null,
          });
        });
/**
* ⚠️ Highly recommend to not change this message's UI, or the number buttons may stop working.
*/
        let txt = `\`\`\`🔷» INSTALLED PLUGINS «🔷\`\`\`\n`;
        txt += `______________________________\n\n`;
        txt += `*↘️ Total Commands :* _${totalCmds} installed_\n`;
        txt += `*↘️ Total Plugins :* _${storedPlugins.length} installed_\n`;
        txt += `*🍁 Categories :* _${allCategories.size} categories_\n\n\n`;
        txt += `_*❗ Reply with 0 to delete all plugin(s), or reply with a specific number to delete that plugin.*_\n`;
        txt += `______________________________\n\n\n`;

        pluginDetails.forEach((p) => {
          txt += `*${p.num}. ${p.filename}:*\n`;
          if (p.paused) txt += `> ⏸️ _Paused: ${p.pausedReason || "Bot update required"}_\n`;
          txt += `> 🍂 Commands : ${p.cmdCount}\n`;
          txt += `> 🍁 Categories : _${p.categories}_\n\n`;
        });
        
        txt += "\n> _qa3#16_";

        return {
          executed: true,
          metadata: await msg.reply(txt.trim()),
        };
      /*} catch (e) {
        console.error(e);
        return {
          executed: false,
          metadata: await msg.reply(`❌ *Error:*\n${e.message}`),
        };
      }*/
    }
  ),
  
    cmd(
    {
      name: "storep",
      alias: ["pstore", "pluginstore", "pluginshop", "shopplugin"],
      category: "plugins",
      desc: "Shows the official store for available external plugin(s).",
      react: "🛍️",
      //rule: 1,
    },
    async (AnyaBotV3, msg, { args = [] } = {}) => {
      const showAll = args.some((a) => /^--?all$/i.test(a));
      const processingMsg = await msg.reply(Cg.RESPONSE.wait);
      const statusKey = processingMsg?.key;

      try {
        const storeRes = await pluginManager.fetchPluginStore({
          platform: "WA",
          onlyInstallable: !showAll,
        });

        if (!storeRes.status) {
          return {
            executed: false,
            metadata: await msg.edit(`❌ *Store Error:*\n${storeRes.message}`, {
              key: statusKey,
            }),
          };
        }

        const storeData = storeRes.json;

        const dbData = await global.db.get({
          category: "PLUGINS.WA",
          id: "single_instance",
        });
        const currentPlugins = dbData?.external_plugins || [];

/**
* ⚠️ Highly recommend to not change this message's UI, or the number buttons may stop working.
*/
        let txt = `\`🛍️ PLUGINS STORE!! 🛍️\`\n`;
        txt += `____________________________\n\n`;
        txt += `*✨ Download available :* _${storeData.length} plugin(s)_\n`;
        txt += `*✅ Downloaded :* _${currentPlugins.length} plugin(s)_\n\n\n`;
        txt += `_*❗ Reply with 0 to install all plugin(s), or reply with specific number to install that plugin.*_\n`;
        txt += `____________________________\n\n\n`;

        storeData.forEach((p, i) => {
          const minTag = p.minVersion ? `v${p.minVersion}+` : null;
          const metaTags = [p.type, p.platformBadge, minTag].filter(Boolean).join(" • ");
          txt += `*${i + 1}. ${p.filename}:* ${metaTags ? `_(${metaTags})_` : ""}\n`;
          if (!p.installable && p.incompatibilityReason) {
            txt += `> *🔒 :* _${p.incompatibilityReason}_\n`;
          }
          txt += `> *👤 :* _@${p.owner}_\n`;
          txt += `> *❓ :* _${p.desc}_\n`;
          if (p.installable) {
            txt += `> _*🔗 :* ${p.url}_\n\n\n`;
          } else {
            txt += `\n\n`;
          }
        });

        return {
          executed: true,
          metadata: await msg.edit(`${txt.trim()}\n\n\n> _qa3#17_`, { key: statusKey }),
        };
      } catch (e) {
        logIt.error(e);
        return {
          executed: false,
          metadata: await msg.edit(`❌ *Critical Error:*\n${e.message}`, {
            key: statusKey,
          }),
        };
      }
    }
  ),
  
];
