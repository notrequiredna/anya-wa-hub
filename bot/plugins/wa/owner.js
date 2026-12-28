import fs from "node:fs";
import Cg from "../../config.js";
import { cmd, commands } from "#core/plugins.js";
import func from "#core/utilities.js";
import PhoneNumber from "awesome-phonenumber";
import { resolveProMode, evaluateProModeHardware } from "#core/premium.js";
import { detectUpdateStrategy, fetchLatestReleaseInfo, triggerPlatformUpdate } from "#core/updater.js";
import { getSecbotPausedSummary, formatSecbotSettingNotice } from "#core/platform.js";

const wrapSecbotReply = (msg, bot, featureName, getEnabled) => {
  if (bot?.worktype !== "secbot") return msg;
  const origReply = msg.reply;
  return Object.assign(Object.create(msg), {
    reply: async (params, options = {}) => {
      const notice = `\n\n> _ℹ️ ${formatSecbotSettingNotice(featureName, Boolean(getEnabled()))}_`;
      if (typeof params === "string") return origReply(params + notice, options);
      if (params && typeof params === "object" && typeof params.text === "string") {
        return origReply({ ...params, text: params.text + notice }, options);
      }
      return origReply(params, options);
    },
  });
};

const activeOptions = ["on", "enable", "active", "activate"];
const deactiveOptions = ["off", "disable", "deactive", "deactivate"];

export default [
  cmd({
    on: "category",
    category: "owner",
    category_symbol: "👑",
    commands_symbol: "👤",
    category_desc:
      "The Owner category includes commands for managing the bot's configuration and crucial operations, accessible only to authorized user(s).",
  }),

  cmd(
    {
      name: "apikey",
      alias: ["setkey", "setapi"],
      react: "🔑",
      rule: 7,
      category: "owner",
      desc: "Upload api-keys using this command.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const option = args[0]?.toLowerCase() || null;
      const keyInput = args[1];

      const providers = {
        "--gemini": {
          dbKey: "gemini",
          validate: (key) => /^AIza[A-Za-z0-9_-]{35}$/.test(key),
          invalidMsg: "Invalid Gemini API key! It must start with 'AIza' and be 39 characters long.",
        },
        "--mistral": {
          dbKey: "mistral",
          validate: (key) => /^[A-Za-z0-9]{32}$/.test(key),
          invalidMsg: "Invalid Mistral API key format!",
        },
        "--ascloud": {
          dbKey: "ascloud",
          validate: (key) => /^gsk_[A-Za-z0-9_-]{20,}$/.test(key),
          invalidMsg: "Invalid AScloud API key format!",
        },
      };

      if (!option || !providers[option]) {
        return msg.reply(`\`\`\`OPTIONS :\`\`\`\n\n\`\`\`--gemini :\`\`\`\n> Upload Google Gemini API key.\n\n\`\`\`--mistral :\`\`\`\n> Upload Mistral AI API key.\n\n\`\`\`--ascloud :\`\`\`\n> Upload AScloud API key.`);
      }

      if (!keyInput) {
        return msg.reply("Where's the API key?", { style: "monospace" });
      }

      const providerConfig = providers[option];

      if (!providerConfig.validate(keyInput)) {
        return msg.reply(providerConfig.invalidMsg, { style: "monospace" });
      }

      const currentData = await global.db.get({ category: "APIKEYS.WA", id: "single_instance" }) || {};
      
      if (currentData[providerConfig.dbKey] === keyInput) {
        return msg.reply("This key is already in use!", { style: "monospace" });
      }

      await global.db.create({
        id: "single_instance",
        data: {
          ...currentData,
          [providerConfig.dbKey]: keyInput
        },
        category: "APIKEYS.WA"
      });

      const isUpdate = !!currentData[providerConfig.dbKey];
      const actionText = isUpdate ? "Replaced" : "Saved new";
      
      msg.reply(`${actionText} ${providerConfig.dbKey} API key successfully!`, { style: "monospace" });
    },
  ),

  cmd(
    {
      name: "reboot",
      alias: ["restart", "reload"],
      react: "💻",
      rule: 1,
      category: "owner",
      desc: "Restart this bot remotely.",
    },
    async (AnyaBotV3, msg) => {
      await msg.reply("Restarting...", { style: "monospace" });
      await global.db?.flush?.({ force: true, reason: "wa-reboot" }).catch(() => {});
      process.send([
        "reset",
        Cg.OWNER_NUMBER + "@s.whatsapp.net" === msg.chat ? "" : msg.chat,
      ]);
    },
  ),

  cmd(
    {
      name: "update",
      alias: ["upgrade", "pull"], 
      react: "✨",
      rule: 1,
      category: "owner",
      desc: "Check for and apply the latest bot updates.",
    },
    async (AnyaBotV3, msg, { text, prefix }) => {
      const isConfirming = /(--confirm|--confirmedtoupdate|^update$)/i.test(text || msg.body || "");

      if (isConfirming) {
        const res = await triggerPlatformUpdate({ platform: "WA", reason: "wa-update" });
        await msg.reply(
          res.ok
            ? `*✨ Update Initiated (${res.host})*\n\n_${res.message}_`
            : `*⚠️ Update Not Started (${res.host})*\n\n_${res.message}_`,
        );
        return { executed: res.ok };
      }

      const [latest, plan] = await Promise.all([
        fetchLatestReleaseInfo(),
        Promise.resolve(detectUpdateStrategy()),
      ]);
      const latestVersion = latest.version || "Unknown";

      let updateAvailable =
        Cg.VERSION !== latestVersion && latestVersion !== "Unknown"
          ? `*🔥 A new update is available!*\n\n• *Current :* \`v${Cg.VERSION}\`\n• *Latest :* \`v${latestVersion}\`\n• *Host :* \`${plan.host}\`\n• *Mode :* _${plan.label}_\n\n`
          : `*✅ Up to date (v${Cg.VERSION})*\n\n• *Host :* \`${plan.host}\`\n• *Mode :* _${plan.label}_\n\n`;

      if (plan.hint) {
        updateAvailable += `> ℹ️ _${plan.hint}_\n\n`;
      }

      updateAvailable += `_*Reply with \`update\` or run \`${prefix || "/"}update --confirm\` to proceed.*_\n\n> _qa3#21_`;

      return {
        executed: false,
        metadata: await msg.reply(updateAvailable),
      };
    },
  ),

  cmd(
    {
      name: "chatbot",
      alias: ["chatgpt"],
      react: "🤖",
      category: "owner",
      rule: 1,
      desc: "Enable to talk to ai bots.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      let enabledState = Boolean(bot.chatbot);
      const rawArg = args[0]?.toLowerCase()?.replace(/^--/, "") || "";
      if (["on", "enable", "true", "gemini", "geminianya", "mistral", "mistralanya", "text", "voicef", "voicem"].includes(rawArg)) enabledState = true;
      if (["off", "disable", "false"].includes(rawArg)) enabledState = false;
      msg = wrapSecbotReply(msg, bot, "Chatbot", () => enabledState);

      const option = args[0]?.toLowerCase() || null;
      const cleanOption = option ? option.replace(/^--/, "") : null;
      
      const logIt = bot.chatbot?.engine || "mistralanya";
      const currentType = bot.chatbot?.type || "text";

      const activeOptions = ["on", "enable", "true"];
      const deactiveOptions = ["off", "disable", "false"];
      
      const validEngines = ["gemini", "geminianya", "mistral", "mistralanya"];
      const validTypes = ["text", "voicef", "voicem"];

      const apiKeys = await global.db.get({ category: "APIKEYS.WA", id: "single_instance" }) || {};
      const hasGeminiKey = !!apiKeys.gemini;

      if (cleanOption && activeOptions.includes(cleanOption)) {
        const engineToUse = bot.chatbot?.engine || "mistralanya";
        if (["gemini", "geminianya"].includes(engineToUse) && !hasGeminiKey) {
          return {
            executed: false,
            metadata: await msg.reply("⚠️ Gemini API key is missing. Please configure it first to use the chatbot.", { style: "italic" }),
          };
        }

        if (bot.chatbot) {
          return {
            executed: false,
            metadata: await msg.reply(`*Chatbot is already activated.* _(model: ${logIt})_`),
          };
        }
        
        await global.db.create({
          id: "single_instance",
          data: {
            chatbot: { engine: "mistralanya", type: currentType }
          },
          category: "SYSTEM.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(Cg.RESPONSE.success),
        };
      }

      if (cleanOption && deactiveOptions.includes(cleanOption)) {
        if (!bot.chatbot) {
          return {
            executed: false,
            metadata: await msg.reply("Chatbot is already disabled.", { style: "bold" }),
          };
        }
        
        await global.db.delete({ id: "single_instance", key: "chatbot", category: "SYSTEM.WA" });
        
        return {
          executed: true,
          metadata: await msg.reply(Cg.RESPONSE.success),
        };
      }

      if (cleanOption && validEngines.includes(cleanOption)) {
        // Only require Gemini key when selecting a Gemini-based engine
        if (["gemini", "geminianya"].includes(cleanOption) && !hasGeminiKey) {
          return {
            executed: false,
            metadata: await msg.reply(`⚠️ Gemini API key is missing. Cannot set the *${cleanOption}* engine.`, { style: "italic" }),
          };
        }

        if (bot.chatbot?.engine === cleanOption) {
          return {
            executed: false,
            metadata: await msg.reply(`Model *${logIt}* is already activated.`),
          };
        }
        
        await global.db.create({
          id: "single_instance",
          data: {
            chatbot: { engine: cleanOption, type: currentType }
          },
          category: "SYSTEM.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(
            bot.chatbot ? `✅ Changed settings, *now using: '${cleanOption}'*` : Cg.RESPONSE.success,
          ),
        };
      }

      if (cleanOption && validTypes.includes(cleanOption)) {
        if (currentType === cleanOption) {
          return {
            executed: false,
            metadata: await msg.reply(`✅ Already set response type as : *'${currentType}'*`),
          };
        }
        
        await global.db.create({
          id: "single_instance",
          data: {
            chatbot: { engine: logIt, type: cleanOption }
          },
          category: "SYSTEM.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(
            bot.chatbot ? `✅ Changed settings to response type : *'${cleanOption}'*` : Cg.RESPONSE.success,
          ),
        };
      }

      return {
        executed: false,
        metadata: await msg.reply(
          `*🤖 CHATBOT (WhatsApp)*\n\n` +
          `• *Status :* \`${bot.chatbot ? `ON (${logIt})` : "OFF"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Enable AI private chats.\n` +
          `\`2️⃣ OFF\` — Disable chatbot.\n` +
          `\`3️⃣ GEMINIANYA\` — Anya persona (Gemini, media).\n` +
          `\`4️⃣ GEMINI\` — Standard Gemini Flash (media).\n` +
          `\`5️⃣ MISTRAL\` — Standard Mistral (image/sticker).\n` +
          `\`6️⃣ MISTRALANYA\` — Anya persona (Mistral).\n\n` +
          `> _qa3#33_`,
        ),
      };
    }
  ),

  cmd(
    {
      name: "chatbotgc",
      alias: ["gcchatbot"],
      react: "🤖",
      category: "owner",
      rule: 6,
      desc: "Enable to talk to ai bots in group chats.",
    },
    async (AnyaBotV3, msg, { args, group, bot }) => {
      let enabledState = Boolean(group?.chatbot);
      const rawArg = args[0]?.toLowerCase()?.replace(/^--/, "") || "";
      if (["on", "enable", "true", "gemini", "geminianya", "mistral", "mistralanya", "text", "voicef", "voicem"].includes(rawArg)) enabledState = true;
      if (["off", "disable", "false"].includes(rawArg)) enabledState = false;
      msg = wrapSecbotReply(msg, bot, "Group Chatbot", () => enabledState);

      const option = args[0]?.toLowerCase() || null;
      const cleanOption = option ? option.replace(/^--/, "") : null;
      
      const currentEngine = group.chatbot?.engine || "mistralanya";
      const currentType = group.chatbot?.type || "text";

      const activeOptions = ["on", "enable", "true"];
      const deactiveOptions = ["off", "disable", "false"];
      
      const validEngines = ["gemini", "geminianya", "mistral", "mistralanya"];
      const validTypes = ["text", "voicef", "voicem"];

      const apiKeys = await global.db.get({ category: "APIKEYS.WA", id: "single_instance" }) || {};
      const hasGeminiKey = !!apiKeys.gemini;

      if (cleanOption && activeOptions.includes(cleanOption)) {
        // Only require Gemini key if the engine that will be used is Gemini-based
        const engineToUse = group.chatbot?.engine || "mistralanya";
        if (["gemini", "geminianya"].includes(engineToUse) && !hasGeminiKey) {
          return {
            executed: false,
            metadata: await msg.reply("⚠️ Gemini API key is missing. Please configure it first to use the chatbot.", { style: "italic" }),
          };
        }

        if (group.chatbot) {
          return {
            executed: false,
            metadata: await msg.reply(`*Chatbot is already activated in this group.* _(engine: ${currentEngine})_`),
          };
        }
        
        await global.db.create({
          id: msg.chatNum,
          data: {
            chatbot: { engine: "mistralanya", type: currentType }
          },
          category: "GROUP.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(Cg.RESPONSE.success),
        };
      }

      if (cleanOption && deactiveOptions.includes(cleanOption)) {
        if (!group.chatbot) {
          return {
            executed: false,
            metadata: await msg.reply("Chatbot is already disabled in this group.", { style: "bold" }),
          };
        }
        
        await global.db.delete({ id: msg.chatNum, key: "chatbot", category: "GROUP.WA" });
        
        return {
          executed: true,
          metadata: await msg.reply(Cg.RESPONSE.success),
        };
      }

      if (cleanOption && validEngines.includes(cleanOption)) {
        if (["gemini", "geminianya"].includes(cleanOption) && !hasGeminiKey) {
          return {
            executed: false,
            metadata: await msg.reply(`⚠️ Gemini API key is missing. Cannot set the *${cleanOption}* engine.`, { style: "italic" }),
          };
        }

        if (group.chatbot?.engine === cleanOption) {
          return {
            executed: false,
            metadata: await msg.reply(`Engine *${currentEngine}* is already activated.`),
          };
        }
        
        await global.db.create({
          id: msg.chatNum,
          data: {
            chatbot: { engine: cleanOption, type: currentType }
          },
          category: "GROUP.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(
            group.chatbot ? `✅ Changed settings, *now using: '${cleanOption}'*` : Cg.RESPONSE.success,
          ),
        };
      }

      if (cleanOption && validTypes.includes(cleanOption)) {
        if (currentType === cleanOption) {
          return {
            executed: false,
            metadata: await msg.reply(`✅ Already set response type as : *'${currentType}'*`),
          };
        }
        
        await global.db.create({
          id: msg.chatNum,
          data: {
            chatbot: { engine: currentEngine, type: cleanOption }
          },
          category: "GROUP.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(
            group.chatbot ? `✅ Changed settings to response type : *'${cleanOption}'*` : Cg.RESPONSE.success,
          ),
        };
      }

      return {
        executed: false,
        metadata: await msg.reply(`\`\`\`OPTIONS :\`\`\`

\`ON :\`
> Turn on to talk to AI in this group.

\`OFF :\`
> Turn off if you don't want a chatbot here.
` + /*
\`TEXT :\`
> Only text responses from chatbot.

\`VOICEF :\`
> Get female voice note responses from chatbot.

\`VOICEM :\`
> Get male voice note responses from chatbot.
*/`
\`GEMINIANYA :\`
> Use Anya persona powered by Gemini AI _(default)_.
> *Supports interaction with medias.*

\`GEMINI :\`
> Use standard Gemini Flash AI model.
> *Supports interaction with medias.*

\`MISTRAL :\`
> Use mistral enhanced version AI model.
> *Supports interaction with image|stickers.*

\`MISTRALANYA :\`
> Use Anya persona powered by Mistral Enhanced version AI model.
> *Supports interaction with image|stickers.*`),
      };
    }
  ),

  cmd(
    {
      name: "leveling",
      react: "📈",
      category: "owner",
      rule: 1,
      desc: "Enable leveling system, ranks, exp system in the bot.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      if (activeOptions.includes(option)) {
        if (bot.leveling)
          return msg.reply("Already Enabled!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: {
            leveling: true
          },
          category: "SYSTEM.WA"
        });
        if (global.db.type === "LOCAL") {
          await msg.reply(
            "⚠️ You're using Local Storage for database saving. Local storage is not reliable on cloud servers like Heroku, Koyeb, or Render. Use a database URL to prevent data loss.",
            { style: "italic" },
          );
        }
        await msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.leveling)
          return msg.reply("Already Deactivated!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "leveling",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(
          `*📈 LEVELING*\n\n` +
          `• *Status :* \`${bot.leveling ? "ON" : "OFF"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Enable ranking and EXP system.\n` +
          `\`2️⃣ OFF\` — Disable ranking system.\n\n` +
          `> _qa3#34_`,
        );
        return;
      }
    },
  ),

  cmd(
    {
      name: "autojoingc",
      alias: ["autojoin"],
      react: "👥",
      category: "owner",
      rule: 1,
      desc: "Automatically join groups using bot number.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = deactiveOptions.includes(option) ? false : (option ? true : Boolean(bot.autoJoinGc));
      msg = wrapSecbotReply(msg, bot, "AutoJoinGC", () => enabledState);
      if (activeOptions.includes(option)) {
        if (bot.autoJoinGc)
          return msg.reply(`Already On and set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "all"
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--owner") {
        if (bot.autoJoinGc === "owner")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "owner"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'owner'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--admin" || option === "--admins") {
        if (bot.autoJoinGc === "admin")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "admin"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'admin'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--all") {
        if (bot.autoJoinGc === "all")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "all"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'all'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--ownergc") {
        if (bot.autoJoinGc === "ownergc")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "ownergc"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'ownergc'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--allgc") {
        if (bot.autoJoinGc === "allgc")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "allgc"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'allgc'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--ownerdm") {
        if (bot.autoJoinGc === "ownerdm")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "ownerdm"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'ownerdm'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--alldm") {
        if (bot.autoJoinGc === "alldm")
          return msg.reply(`Already set as : '${bot.autoJoinGc}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            autoJoinGc: "ownerdm"
          },
          category: "SYSTEM.WA"
        });
        bot.autoJoinGc
          ? msg.reply(`Changed settings to AutoJoinGc : 'alldm'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.autoJoinGc)
          return msg.reply("Already Off!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "autoJoinGc",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`OPTIONS :\`\`\`

\`\`\`ON :\`\`\`
> Turn on to automatically join every group using given invitation url.

\`\`\`OFF :\`\`\`
> Turn off to not join any group automatically.

\`\`\`--OWNER :\`\`\`
> Join group invites only sent by mod(s) anywhere.

\`\`\`--ADMIN :\`\`\`
> Join group invites only sent by owner & admins of the current group.

\`\`\`--ALL :\`\`\`
> Join group invites sent by anyone anywhere.

\`\`\`--OWNERGC :\`\`\`
> Join group invites sent by mod(s) only in group chats.

\`\`\`--ALLGC :\`\`\`
> Join group invites sent by anyone only in group chats.

\`\`\`--OWNERDM :\`\`\`
> Join group invites sent by mod(s) only in private chats.

\`\`\`--ALLDM :\`\`\`
> Join group invites sent by anyone only in private chats.`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "mod",
      alias: ["owner"],
      react: "👤",
      category: "system",
      desc: "Get bot's owner name and number",
    },
    async (AnyaBotV3, msg) => {
      const ownerNum = String(Cg.OWNER_NUMBER || "").replace(/\D/g, "");
      const number = new PhoneNumber("+" + ownerNum);
      const regionCode = number.getRegionCode();
      const countryName = regionCode
        ? new Intl.DisplayNames(["en"], { type: "region" }).of(regionCode)
        : "Global";
      const text = [
        `👤 *OWNER CONTACT DETAILS*`,
        ``,
        `• *Name:* ${Cg.OWNER_NAME}`,
        `• *Number:* +${ownerNum}`,
        `• *Region:* ${countryName}`,
        `• *Bot:* ${Cg.BOT_NAME}`,
        `• *WhatsApp:* https://wa.me/${ownerNum}`,
      ].join("\n");
      await msg.reply(text);
    },
  ),

  cmd(
    {
      name: "anticall",
      react: "📵",
      category: "owner",
      rule: 1,
      desc: "Reject/block callers",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      if (activeOptions.includes(option)) {
        if (bot.anticall)
          return msg.reply(`Already On and set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "block"
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--block") {
        if (bot.anticall === "block")
          return msg.reply(`Already set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "block"
          },
          category: "SYSTEM.WA"
        });
        bot.anticall
          ? msg.reply(`Changed settings to Anticall : 'block'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--reject") {
        if (bot.anticall === "reject")
          return msg.reply(`Already set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "reject"
          },
          category: "SYSTEM.WA"
        });
        bot.anticall
          ? msg.reply(`Changed settings to Anticall : 'reject'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--warn") {
        if (bot.anticall === "warn")
          return msg.reply(`Already set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "warn"
          },
          category: "SYSTEM.WA"
        });
        bot.anticall
          ? msg.reply(`Changed settings to Anticall : 'warn'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--video") {
        if (bot.anticall === "video")
          return msg.reply(`Already set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "video"
          },
          category: "SYSTEM.WA"
        });
        bot.anticall
          ? msg.reply(`Changed settings to Anticall : 'video'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--voice") {
        if (bot.anticall === "voice")
          return msg.reply(`Already set as : '${bot.anticall}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            anticall: "voice"
          },
          category: "SYSTEM.WA"
        });
        bot.anticall
          ? msg.reply(`Changed settings to Anticall : 'voice'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.anticall)
          return msg.reply("Already Off!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "anticall",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`OPTIONS :\`\`\`

\`\`\`ON :\`\`\`
> Turn on to avoid callers to bot number.

\`\`\`OFF :\`\`\`
> Turn off to allow callers to call.

\`\`\`--REJECT :\`\`\`
> Only reject the incoming calls.

\`\`\`--BLOCK :\`\`\`
> Directly block the incoming callers. (default)

\`\`\`--WARN :\`\`\`
> Warn incoming callers ${Cg.MAX_WARNS} times before blocking.

\`\`\`--VIDEO :\`\`\`
> Allow only video callers, decline if someone is voice calling.

\`\`\`--VOICE :\`\`\`
> Allow only voice callers, decline if someone is video calling.`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "blockcmdlist",
      alias: [
        "listblockcmd",
        "listblockcommand",
        "blockcommandlist",
        "listblockcommands",
        "blockcommandslist",
        "listblockcmds",
        "blockcmdslist",
      ],
      react: "🧾",
      category: "owner",
      desc: "List of public usage blocked commands.",
    },
    async (AnyaBotV3, msg, { bot }) => {
      const list = bot.blockCmds || [];
      const size = list.length;
      if (size > 0) {
        msg.reply(
          `_*There ${size > 1 ? "are" : "is only"} ${size} ${size > 1 ? "commands" : "command"} ${size > 1 ? "are" : "is"} blocked!*_\n\n${list.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\n> ${Cg.FOOTER}`,
        );
        return;
      } else {
        msg.reply("There's no command blocked.", { style: "monospace" });
        return;
      }
    },
  ),

  cmd(
    {
      name: "blockcmd",
      alias: ["blockcommand", "blockcommands", "blockcmds"],
      react: "✋🏻",
      category: "owner",
      rule: 1,
      desc: "No one except the owners will be able to use banned commands.",
    },
    async (c, msg, { args, bot, prefix, command }) => {
      if (!args.length) {
        return msg.reply(
          `\`Enter some commands to block.\`\n\n_Example: ${prefix + command} ping sticker attp ..._`,
        );
      }
      const blocked = [],
        alreadyBlocked = [],
        notExists = [],
        reserved = [];
      const reservedCmds = ["menu", "allmenu", "ping"];
      let update = [];
      for (const arg of args) {
        const cmdName = arg.toLowerCase();
        const _cmd = commands.get(cmdName);
        if (!_cmd) {
          notExists.push(cmdName);
          continue;
        }
        if (reservedCmds.includes(_cmd.name)) {
          reserved.push(cmdName);
          continue;
        }
        if (bot.blockCmds?.includes(_cmd.name)) {
          alreadyBlocked.push(cmdName);
        } else {
          update.push(_cmd.name);
          blocked.push(cmdName);
        }
      }
      if (update.length) {
        await global.db.create({
          id: "single_instance",
          data: {
            blockCmds: [...new Set([...update, ...(bot.blockCmds || [])])]
          },
          category: "SYSTEM.WA"
        });
      }
      let response = [];
      if (blocked.length)
        response.push(
          `> _*✅ Blocked*_\n${blocked.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (alreadyBlocked.length)
        response.push(
          `> _*☑️ Already Blocked*_\n${alreadyBlocked.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (notExists.length)
        response.push(
          `> _*❌ Don't exist*_\n${notExists.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (reserved.length)
        response.push(
          `> _*📌 Reserved Commands can't be blocked*_\n${reserved.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (response.length) {
        msg.reply(response.join("\n\n"));
      }
    },
  ),

  cmd(
    {
      name: "unblockcmd",
      alias: ["unblockcommand", "unblockcommands", "unblockcmds"],
      react: "💓",
      category: "owner",
      rule: 1,
      desc: "Unblocked the public usage blocked commands.",
    },
    async (c, msg, { args, bot, prefix, command }) => {
      if (!args.length) {
        return msg.reply(
          `\`Enter blocked commands to unblock.\`\n\n_Example: ${prefix + command} ping sticker attp ..._\n\n> See blocked cmds using *${prefix}blockcmdlist*`,
        );
      }
      const unblocked = [],
        alreadyUnblocked = [],
        notExists = [],
        update = [];
      for (const arg of args) {
        const cmdName = arg.toLowerCase();
        const _cmd = commands.get(cmdName);
        if (!_cmd) {
          notExists.push(cmdName);
          continue;
        }
        if (!bot.blockCmds?.includes(_cmd.name)) {
          alreadyUnblocked.push(cmdName);
        } else {
          update.push(_cmd.name);
          unblocked.push(cmdName);
        }
      }
      if (update.length) {
        bot.blockCmds = bot.blockCmds.filter((c) => !update.includes(c));
        if (bot.blockCmds.length === 0) {
          await global.db.delete({ id: "single_instance", key: "blockCmds", category: "SYSTEM.WA" });
        } else {
          await global.db.create({
            id: "single_instance",
            data: { blockCmds: bot.blockCmds },
            category: "SYSTEM.WA"
          });
        }
      }
      let response = [];
      if (unblocked.length)
        response.push(
          `> _*✅ Unblocked*_\n${unblocked.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (alreadyUnblocked.length)
        response.push(
          `> _*☑️ Already Unblocked*_\n${alreadyUnblocked.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (notExists.length)
        response.push(
          `> _*❌ Don't exist*_\n${notExists.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
        );
      if (response.length) {
        msg.reply(response.join("\n\n"));
      }
    },
  ),

  cmd(
    {
      name: "msgread",
      alias: ["readmsg", "msgseen", "seenmsg"],
      react: "📝",
      category: "owner",
      rule: 1,
      desc: "This command marks messages as seen if turned on.",
    },
    async (AnyaBotV3, msg, { bot, args }) => {
      const option = args[0]?.toLowerCase();
      const enabledState = deactiveOptions.includes(option) ? false : (option ? true : Boolean(bot.readMsg && bot.readMsg !== "off"));
      msg = wrapSecbotReply(msg, bot, "MsgRead", () => enabledState);
      const modes = {
        all: "All Chats",
        pm: "Only Private Chats",
        gc: "Only Group Chats",
        cmd: "Only Command Messages",
      };
      const updateDB = async (value) =>
        global.db.create({
          id: "single_instance",
          data: { readMsg: value },
          category: "SYSTEM.WA"
        });
      if (activeOptions.includes(option)) {
        if (bot.readMsg)
          return msg.reply(
            `Marking messages as seen already Enabled! _(mode: ${modes[bot.readMsg]})_`,
          );
        await updateDB("all");
        return msg.reply(Cg.RESPONSE.success);
      }
      if (deactiveOptions.includes(option)) {
        if (!bot.readMsg)
          return msg.reply("Already Off!", { style: "monospace" });
        await global.db.delete({ id: "single_instance", key: "readMsg", category: "SYSTEM.WA" });
        return msg.reply(Cg.RESPONSE.success);
      }
      const modeMatch = option?.match(/^(--)?(all|pm|gc|cmd)$/);
      if (modeMatch) {
        const selected = modeMatch[1];
        if (bot.readMsg === selected)
          return msg.reply(`Already set as : '${bot.readMsg}'`, {
            style: "monospace",
          });
        await updateDB(selected);
        return msg.reply(
          bot.readMsg
            ? `Changed settings to *${selected}*, now bot will read messages of ${modes[selected]}!`
            : Cg.RESPONSE.success,
        );
      }
      msg.reply(
        `\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> Turn on reading messages.

\`\`\`2️⃣ OFF\`\`\`
> Turn off reading messages.

\`\`\`3️⃣ --ALL\`\`\`
> Read all chat messages. (default)

\`\`\`4️⃣ --CMD\`\`\`
> Read only command messages.

\`\`\`5️⃣ --PM\`\`\`
> Read only private chat messages.

\`\`\`6️⃣ --GC\`\`\`
> Read only group chat messages.

> _qa3#05_`,
      );
    },
  ),

  cmd(
    {
      name: "reactcmd",
      alias: ["cmdreact"],
      react: "❤️",
      category: "owner",
      rule: 1,
      desc: "Using this command owner can change reaction on commands settings.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      if (option === "on") {
        if (bot.reactCmd !== "off")
          return msg.reply(`Already On and set as : '${bot.reactCmd}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            reactCmd: "cmd"
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--cmd") {
        if (bot.reactCmd === "cmd")
          return msg.reply(`Already set as : '${bot.reactCmd}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            reactCmd: "cmd"
          },
          category: "SYSTEM.WA"
        });
        bot.reactCmd !== "off"
          ? msg.reply(`Changed settings to ReactCmd : 'cmd'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--theme") {
        if (bot.reactCmd === "theme")
          return msg.reply(`Already set as : '${bot.reactCmd}'`, {
            style: "monospace",
          });
        await global.db.create({
          id: "single_instance",
          data: {
            reactCmd: "theme"
          },
          category: "SYSTEM.WA"
        });
        bot.reactCmd !== "off"
          ? msg.reply(`Changed settings to ReactCmd : 'theme'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "--set") {
        const isEmojiSet = /[\p{Emoji}]/u.test(bot.reactCmd);
        //if (isEmojiSet) return msg.reply(`Already set as : '${bot.reactCmd}'`, { style: "monospace" });
        if (!args[1])
          return msg.reply(
            `\`\`\`Example : ${prefix + command} ${option} 🦋\`\`\`${isEmojiSet ? `\n> Current emoji : ${bot.reactCmd}` : ""}`,
          );
        if (!/[\p{Emoji}]/u.test(args[1]))
          return msg.reply(
            `Hmm... "${args[1]}" is not looking like an emoji.`,
            {
              style: "monospace",
            },
          );
        await global.db.create({
          id: "single_instance",
          data: {
            reactCmd: args[1]
          },
          category: "SYSTEM.WA"
        });
        bot.reactCmd !== "off"
          ? msg.reply(`Changed settings to ReactCmd : '${args[1]}'`, {
              style: "monospace",
            })
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "off") {
        if (bot.reactCmd === "off")
          return msg.reply("Already Off!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: {
            reactCmd: "off"
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(
          `*❤️ COMMAND REACTIONS*\n\n` +
          `• *Current :* \`${bot.reactCmd || "off"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Enable command reactions.\n` +
          `\`2️⃣ OFF\` — Disable command reactions.\n` +
          `\`3️⃣ --CMD\` — React using each command's emoji.\n` +
          `\`4️⃣ --THEME\` — React with ${Cg.WA_THEME_EMOJI} on every command.\n\n` +
          `> _Custom emoji: \`${prefix + command} --set 🦋\`_\n> _qa3#38_`,
        );
        return;
      }
    },
  ),

  cmd(
    {
      name: "prefix",
      react: "🧩",
      category: "owner",
      rule: 1,
      desc: "Using this command owner can set/change prefix symbols and settings.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      const currentMode = String(bot?.prefix || "multi").split("+")[0] === "single" ? "single" : "multi";
      const currentSymbol = bot?.singlePrefixSymbol || Cg.BOT_PREFIX;

      if (["multi", "single"].includes(option)) {
        if (currentMode === option) {
          return {
          executed: false,
          metadata: await msg.reply(`Already using ${option.charAt(0).toUpperCase() + option.slice(1)} Prefix Mode.`, { style: "monospace" })
          }
        }
        
        await global.db.create({
          id: "single_instance",
          data: { prefix: option },
          category: "SYSTEM.WA"
        });
        
        return {
          executed: true,
          metadata: await msg.reply(Cg.RESPONSE.success)
          }
      } 
      
      if (option === "--set") {
        const newSymbol = args[1];
        
        if (!newSymbol) {
          return {
          executed: false,
          metadata: await msg.reply(`\`\`\`Example : ${prefix + command} --set #\`\`\`\n> Current prefix : "${currentSymbol}"`)
          }
        }
        
        if (newSymbol.includes("@") || !/^[^\w\d\s]$/.test(newSymbol)) {
          return {
          executed: false,
          metadata: await msg.reply(`"${newSymbol}" is not a valid prefix to set.`, { style: "monospace" })
          }
        }
        
        if (newSymbol === currentSymbol) {
          return {
          executed: false,
          metadata: await msg.reply("This prefix is already in use.", { style: "monospace" })
          }
        }

        await global.db.create({
          id: "single_instance",
          data: { singlePrefixSymbol: newSymbol },
          category: "SYSTEM.WA"
        });
        
        process.env.BOT_PREFIX = newSymbol;

        return {
          executed: true,
          metadata: await msg.reply(`${Cg.RESPONSE.success}\n> ℹ️ Symbol changed to '${newSymbol}'. Only strictly enforced in 'single' mode.`)
          }
      } 
      
      return {
        executed: false,
        metadata: await msg.reply(
          `*🧩 PREFIX SETTINGS*\n\n` +
          `• *Mode :* \`${currentMode.toUpperCase()}\`   • *Symbol :* \`${currentSymbol}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ MULTI\` — Any symbol prefix (default).\n` +
          `\`2️⃣ SINGLE\` — Only the set symbol.\n\n` +
          `> _Change symbol: \`${prefix + command} --set #\`_\n> _qa3#39_`,
        ),
      };
    }
  ),
  
  cmd(
    {
      name: "worktype",
      react: "🌟",
      category: "owner",
      rule: 1,
      desc: "Set the bot's operational mode (Public, Private, OnlyAdmin, SecBot).",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const input = args[0]?.toLowerCase();

      const modes = {
        public: {
          value: "public",
          desc: "Accessible by everyone.",
        },
        private: {
          value: "private",
          aliases: ["self"],
          desc: "Only listens to Bot Owners and Co-owners.",
        },
        onlyadmin: {
          value: "onlyadmin",
          aliases: ["onlyadmins"],
          desc: "Accessible by Owners, Co-owners, and Group Admins.",
        },
        secbot: {
          value: "secbot",
          desc: "Hidden mode. Only accessible by Main Owner. Pauses auto-reply features without deleting settings.",
          onSwitch: async () => {
            const lowerArgs = args.map(i => i.toLowerCase());

            if (!lowerArgs.includes("--confirm")) {
              return {
                executed: false,
                metadata: await msg.reply(`
\`\`\`${Cg.WA_THEME_EMOJI} Confirmation needed!\`\`\`

*Switching to SecBot mode will pause auto-reply & access-list features _(e.g.: antilink, chatbot, welcome/goodbye, suggestcmd, whitelist, modlist)_ while keeping them saved in your database so they auto-resume when you switch back. Do you want to continue?*

> _(reply a number to select)_
\`\`\`1️⃣ CONFIRM\`\`\`

> _qa3#08_
`.trim())
              };
            }
            return null;
          },
        },
      };

      const selectedKey = Object.keys(modes).find(
        (key) => key === input || modes[key].aliases?.includes(input),
      );
      const targetMode = modes[selectedKey];

      if (!targetMode) {
        let helpText =
          "```OPTIONS :```\n> _(reply a number to use these features!)_\n\n";
        helpText += "```1️⃣ PUBLIC```\n> Accessible by everyone.\n\n";
        helpText +=
          "```2️⃣ PRIVATE```\n> Only listens to Bot Owners and Co-owners.\n\n";
        helpText +=
          "```3️⃣ ONLYADMIN```\n> Accessible by Owners, Co-owners, and Group Admins.\n\n";
        helpText +=
          "```4️⃣ SECBOT```\n> Secret bot mode. Accessible ONLY by the Main Owner makes the bot hidden. \n> _(⏸️ Pauses AutoJoin, Chatbot, Welcome/Goodbye, etc. without deleting your saved settings.)_\n\n";
        helpText += "> _qa3#07_";

        const helpMsg = await msg.reply(helpText);

        return {
          executed: false,
          metadata: helpMsg,
        };
      }

      if (bot.worktype === targetMode.value) {
        const alreadyActiveMsg = await msg.reply(
          `*${targetMode.value.toUpperCase()}* mode is already enabled!`,
          { style: "monospace" },
        );

        return {
          executed: false,
          metadata: alreadyActiveMsg,
        };
      }

      let statusKey = null;
      if (targetMode.onSwitch) {
        const switchResult = await targetMode.onSwitch();

        if (switchResult && typeof switchResult === 'object' && switchResult.executed === false) {
          return switchResult; 
        }

        statusKey = switchResult;
      }

      const wasSecbot = bot.worktype === "secbot";
      await global.db.create({
        id: "single_instance",
        data: { worktype: targetMode.value },
        category: "SYSTEM.WA"
      });

      let extraNote = "";
      if (targetMode.value === "secbot" || wasSecbot) {
        const allGroups = (await global.db.get({ category: "GROUP.WA" })) || [];
        const summary = getSecbotPausedSummary(bot, allGroups);
        const parts = [...summary.systemNames];
        if (summary.groupCount > 0) {
          parts.push(`${summary.groupFeatures.join("/")} in ${summary.groupCount} group(s)`);
        }
        if (parts.length > 0) {
          extraNote = targetMode.value === "secbot"
            ? `\n\n> ⏸️ _Paused (saved in DB): ${parts.join(", ")}. They will auto-resume when you leave SecBot mode._`
            : `\n\n> ♻️ _Auto-resumed preserved settings: ${parts.join(", ")}._`;
        }
      }

      const successText = `✅ Switched to *${targetMode.value.toUpperCase()}* mode.${extraNote}`;
      let finalMsg;

      if (statusKey) {
        finalMsg = await msg.edit(successText, { key: statusKey });
      } else {
        finalMsg = await msg.reply(extraNote ? successText : Cg.RESPONSE.success);
      }

      return {
        executed: true,
        metadata: finalMsg,
      };
    },
  ),

cmd(
  {
    name: "whitelist",
    alias: ["wlist"],
    react: "🏳️",
    category: "owner",
    rule: 1,
    desc: "Manage allowed user(s) to use the bot in private mode.",
  },
  async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
    msg = wrapSecbotReply(msg, bot, "Whitelist", () => Array.isArray(bot.whitelist) && bot.whitelist.length > 0);
    const listRegex = /^--?l(ist)?$/i;           
    const validFlagRegex = /^--?v(alidity)?$/i;  
    const timeRegex = /^(\d+)\s*(d|days?|h|hrs?|hours?)$/i; 
    const strictContactFlag = "--useProvidedContacts"; 
    let dbData = bot.whitelist || [];

    if (args[0] && listRegex.test(args[0])) {
      if (dbData.length === 0) {
        return {
          executed: true,
          metadata: await msg.reply("📂 *The whitelist is currently empty.*"),
        };
      }

      let txt = `📄 *Whitelisted user(s) (${dbData.length}):*\n> And their validity status.\n\n----------------\n`;
      let mentionList = [];

      for (let i = 0; i < dbData.length; i++) {
        const u = dbData[i];
        const num = u.id.split("@")[0];
        let expiry = "✨ Unlimited";

        if (u.validity) {
          const timeLeft = u.validity - Date.now();
          if (timeLeft <= 0) expiry = "⚠️ Expired";
          else expiry = `⏳ ${new Date(u.validity).toLocaleString("en-IN")}`;
        }

        txt += `${i + 1}. @${num}\n   └ ${expiry}\n\n`;
        mentionList.push(u.id); 

      }

    const numButtonsGuide = `\n----------------\n\n*\`👇🏻 Reply with followings to take actions :\`*

\`RA   :\` _Remove All contacts from the list._

\`RAE  :\` _Remove All Expired contacts from the list._

\`</>  :\` _Reply to a specific number to the corresponding contact to remove._`;
      return {
        executed: true,
        metadata: await msg.reply(txt.trim() + numButtonsGuide + `\n\n> _qa3#14_`, {
          mentions: mentionList,
        }),
      };
    }

    let validityTimestamp = null;
    let validityMsg = "✨ Lifetime";
    let cleanArgs = [...args]; 
    let hasValidityFlag = false;
    let timeInputMissing = false; 

    const strictFlagIndex = cleanArgs.indexOf(strictContactFlag);
    const forceArgsOnly = strictFlagIndex !== -1;

    if (forceArgsOnly) {
        cleanArgs.splice(strictFlagIndex, 1); 

    }

    const flagIndex = cleanArgs.findIndex((arg) => validFlagRegex.test(arg));

    if (flagIndex !== -1) {
      hasValidityFlag = true;

      const timeArg = cleanArgs[flagIndex + 1];

      if (!timeArg || !timeRegex.test(timeArg)) {

          timeInputMissing = true; 
          cleanArgs.splice(flagIndex, 1); 
      } else {

          const [, amount, unit] = timeArg.match(timeRegex);
          const val = parseInt(amount);
          const multiplier = unit.toLowerCase().startsWith("d")
            ? 86400000 
            : 3600000; 
          validityTimestamp = Date.now() + val * multiplier;
          validityMsg = `⏳ ${timeArg}`;
          cleanArgs.splice(flagIndex, 2);
      }
    }

    const users = 
        !forceArgsOnly && msg.quoted?.sender ? [msg.quoted.sender] :
        !forceArgsOnly && msg.mentions.length > 0 ? msg.mentions :
        cleanArgs
            .join(" ")
            .split(",")
            .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;

                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
            })
            .filter(Boolean);

    if (!users || users.length === 0) {

        if (hasValidityFlag) {
             return {
                executed: false,
                metadata: await msg.reply(`‼️ *Contact not provided!*\n\nExample: \`${prefix + command} --v 1d @user\``)
             };
        }

        return {
            executed: false,
            metadata: await msg.reply(`\`❗Tag or mention one or more contacts to continue!\`

_e.g.: *${prefix + command} @user1, @user2 ...*_

\`Options :\`

\`\`\`--list\`\`\`
> Get the list of the current whitelisted contacts.

\`\`\`--v\`\`\`
> Whitelist someone for only a specific period of time.

_e.g.: *${prefix + command} --v @user*_`
            )
        };
    }

    if (timeInputMissing) {

        const userExampleStr = users.map(u => '@' + u.split('@')[0]).join(', ');
        const menu = `⏳\`Validity Duration Guide!!\`
> _Reply a number to select._

\`\`\`1️⃣ 1hr\`\`\`
> For one hour of validity.

\`\`\`2️⃣ 2hr\`\`\`
> For two hours of validity.

\`\`\`3️⃣ 3hr\`\`\`
> For three hours of validity.

\`\`\`4️⃣ 6hr\`\`\`
> For six hours of validity.

\`\`\`5️⃣ 12hr\`\`\`
> For twelve hours of validity.

\`\`\`6️⃣ 1d\`\`\`
> For one day of validity.

\`\`\`7️⃣ 2d\`\`\`
> For two days of validity.

\`\`\`8️⃣ 3d\`\`\`
> For three days of validity.

\`\`\`9️⃣ 7d\`\`\`
> For seven days of validity.

*Ex:-* \`${prefix + command} --v 1d ${userExampleStr}.\`

> _qa3#13_`;

        return { 
            executed: false, 
            metadata: await msg.reply(menu, { mentions: users }) 
        };
    }

    const { key } = await msg.reply(Cg.RESPONSE.wait);

    let successLog = [];
    let failLog = [];
    let isDbModified = false;

    for (let raw of users) {
      try {

        let checkJid = raw;
        if (!raw.includes("@")) checkJid = `${raw.replace(/[^0-9]/g, "")}@s.whatsapp.net`;
        else if (raw.endsWith("@lid")) checkJid = await AnyaBotV3.getJid(raw);

        if (
            checkJid === global.botJid ||
            checkJid === global.botLid ||
            checkJid === global.owner ||
            checkJid === Cg.OWNER_NUMBER + "@s.whatsapp.net"
            ) {
            failLog.push(raw + " (Bot)");
            continue;
        }

        const [result] = await AnyaBotV3.onWhatsApp(checkJid);

        if (result && result.exists) {

            const targetLid = await AnyaBotV3.getLid(result.jid);
            const existingIndex = dbData.findIndex((u) => u.id === targetLid);
            const isUpdate = existingIndex !== -1;

            const newEntry = {
                id: targetLid,
                timestamp: Date.now(),
                validity: validityTimestamp, 
                assigned_by: msg.sender,
            };

            if (isUpdate) {
                dbData[existingIndex] = newEntry; 

            } else {
                dbData.push(newEntry); 

            }

            successLog.push({ id: targetLid, wasExisting: isUpdate });
            isDbModified = true;
        } else {
            failLog.push(raw);
        }
      } catch (e) {
        logIt.error("Whitelist Error:", e);
        failLog.push(raw);
      }
    }

    if (isDbModified) {
      await global.db.create({
        category: "SYSTEM.WA",
        data: { whitelist: dbData },
        id: "single_instance",
      });
    }

    const makeList = (arr, isSuccess) =>
      arr.map((u, i) => {

          const num = isSuccess ? u.id.split("@")[0] : u.replace(/[^0-9]/g, "");
          const tag = isSuccess && u.wasExisting ? " _(already whitelisted)_" : "";
          return `${i + 1}. @${num}${tag}`;
      }).join("\n");

    let finalMsg = "";

    if (successLog.length > 0) {
      finalMsg += `✅ *Whitelist Updated (${successLog.length})*\n`;
      finalMsg += `📅 Validity: *${validityMsg}*\n`;
      finalMsg += `\n----------------\n`;
      finalMsg += `${makeList(successLog, true)}\n\n`;
    }

    if (failLog.length > 0) {
      finalMsg += `❌ *Failed / Invalid:*\n`;
      finalMsg += `${makeList(failLog, false)}\n`;
    }

    if (!finalMsg) finalMsg = "⚠️ No changes made.";

    const allMentions = [
        ...successLog.map(u => u.id), 
        ...failLog.filter(u => u.includes('@')) 
    ];

    return {
        executed: true,
        metadata: await msg.edit(finalMsg.trim(), {
            key,
            mentions: allMentions,
        })
    };
  }
),

cmd(
  {
    name: "delwlist",
    alias: ["whitelistdelete", "whitelistdel", "delwhitelist"],
    react: "🗑️",
    category: "owner",
    rule: 1,
    desc: "Remove user(s) from the whitelist so that they can't use the bot in private mode.",
  },
  async (AnyaBotV3, msg, { args, bot, prefix, command }) => {

    const raFlagRegex = /^--?RA$/i;             
    const raeFlagRegex = /^--?RAE$/i;           
    const strictContactFlag = "--useProvidedContacts"; 
    let dbData = bot.whitelist || [];

    if (args.some(arg => raFlagRegex.test(arg))) {
        if (dbData.length === 0) {
            return {
                executed: false,
                metadata: await msg.reply("📂 *Whitelist is already empty.*")
            };
        }

        const { key } = await msg.reply(Cg.RESPONSE.wait);

        await global.db.delete({ 
            category: "SYSTEM.WA", 
            id: "single_instance", 
            key: "whitelist" 
        });

        return {
            executed: true,
            metadata: await msg.edit(`${Cg.RESPONSE.success}\n\n> Removed _${dbData.length}_ user(s).`, { key })
        };
    }

    if (args.some(arg => raeFlagRegex.test(arg))) {
        const { key } = await msg.reply(Cg.RESPONSE.wait);
        const initialCount = dbData.length;
        const now = Date.now();
        const activeUsers = dbData.filter(u => u.validity === null || u.validity > now);
        const removedCount = initialCount - activeUsers.length;

        if (removedCount === 0) {
            return {
                executed: false,
                metadata: await msg.edit("✅ *No expired user(s) found.*", { key })
            };
        }

        await global.db.create({
            category: "SYSTEM.WA",
            data: { whitelist: activeUsers },
            id: "single_instance",
        });

        return {
            executed: true,
            metadata: await msg.edit(`${Cg.RESPONSE.success}\n\n> ✅ Removed _${removedCount}_ expired user(s).\n> ✅ Retained _${activeUsers.length}_ unlimited user(s).`, { key })
        };
    }

    let cleanArgs = [...args];
    const strictFlagIndex = cleanArgs.indexOf(strictContactFlag);
    const forceArgsOnly = strictFlagIndex !== -1;

    if (forceArgsOnly) {
        cleanArgs.splice(strictFlagIndex, 1);
    }

    const users = 
        !forceArgsOnly && msg.quoted?.sender ? [msg.quoted.sender] :
        !forceArgsOnly && msg.mentions.length > 0 ? msg.mentions :
        cleanArgs
            .join(" ")
            .split(",")
            .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
            })
            .filter(Boolean);

    if (!users || users.length === 0) {
        return {
            executed: false,
            metadata: await msg.reply(`\`❗Tag or mention one or more contacts to remove!\`

_e.g.: *${prefix + command} @user*_

\`Global Actions :\`

\`\`\`--RA\`\`\`
> Remove ALL user(s) from the whitelist immediately.

\`\`\`--RAE\`\`\`
> Remove ONLY expired user(s) from the whitelist.`
            )
        };
    }

    const { key } = await msg.reply(Cg.RESPONSE.wait);

    let successLog = [];
    let failLog = []; 
    let isDbModified = false;

    for (let raw of users) {
      try {

        let checkJid = raw;
        if (!raw.includes("@")) checkJid = `${raw.replace(/[^0-9]/g, "")}@s.whatsapp.net`;
        else if (raw.endsWith("@lid")) checkJid = await AnyaBotV3.getJid(raw);

        let targetLid;
        try {
            targetLid = await AnyaBotV3.getLid(checkJid);
        } catch {

            failLog.push(raw);
            continue;
        }

        const existingIndex = dbData.findIndex((u) => u.id === targetLid);

        if (existingIndex !== -1) {
            dbData.splice(existingIndex, 1); 

            successLog.push(targetLid);
            isDbModified = true;
        } else {
            failLog.push(raw);
        }

      } catch (e) {
        logIt.error("DelWhitelist Error:", e);
        failLog.push(raw);
      }
    }

    if (isDbModified) {
      await global.db.create({
        category: "SYSTEM.WA",
        data: { whitelist: dbData },
        id: "single_instance",
      });
    }

    const makeList = (arr) => arr.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

    let finalMsg = "";

    if (successLog.length > 0) {
      finalMsg += `🗑️ *Removed ${successLog.length} user(s):*\n`;
      finalMsg += `----------------\n`;
      finalMsg += `${makeList(successLog)}\n\n`;
    }

    if (failLog.length > 0) {
      finalMsg += `❌ *Not in whitelist:*\n`;
      finalMsg += `${makeList(failLog)}\n`;
    }

    if (!finalMsg) finalMsg = "⚠️ No changes made.";

    const allMentions = [...successLog, ...failLog.filter(u => u.includes('@'))];

    return {
        executed: true,
        metadata: await msg.edit(finalMsg.trim(), {
            key,
            mentions: allMentions,
        })
    };
  }
),

cmd(
  {
    name: "addmod",
    alias: ["amod", "addmoderator", "addsudo"],
    react: "👮‍♂️",
    category: "owner",
    rule: 1,
    desc: "Add users to the moderator list.",
  },
  async (AnyaBotV3, msg, { args, bot, prefix, command }) => {

    const validFlagRegex = /^--?v(alidity)?$/i;  
    const timeRegex = /^(\d+)\s*(d|days?|h|hrs?|hours?)$/i; 
    const strictContactFlag = "--useProvidedContacts"; 
    let dbData = bot.modlist || [];
    let validityTimestamp = null;
    let validityMsg = "✨ Lifetime";
    let cleanArgs = [...args]; 
    let hasValidityFlag = false;
    let timeInputMissing = false; 

    const strictFlagIndex = cleanArgs.indexOf(strictContactFlag);
    const forceArgsOnly = strictFlagIndex !== -1;

    if (forceArgsOnly) {
        cleanArgs.splice(strictFlagIndex, 1); 
    }

    const flagIndex = cleanArgs.findIndex((arg) => validFlagRegex.test(arg));

    if (flagIndex !== -1) {
      hasValidityFlag = true;

      const timeArg = cleanArgs[flagIndex + 1];

      if (!timeArg || !timeRegex.test(timeArg)) {

          timeInputMissing = true; 
          cleanArgs.splice(flagIndex, 1); 
      } else {

          const [, amount, unit] = timeArg.match(timeRegex);
          const val = parseInt(amount);
          const multiplier = unit.toLowerCase().startsWith("d")
            ? 86400000 
            : 3600000; 
          validityTimestamp = Date.now() + val * multiplier;
          validityMsg = `⏳ ${timeArg}`;
          cleanArgs.splice(flagIndex, 2);
      }
    }

    const users = 
        !forceArgsOnly && msg.quoted?.sender ? [msg.quoted.sender] :
        !forceArgsOnly && msg.mentions.length > 0 ? msg.mentions :
        cleanArgs
            .join(" ")
            .split(",")
            .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;

                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
            })
            .filter(Boolean);

    if (!users || users.length === 0) {

        if (hasValidityFlag) {
             return {
                executed: false,
                metadata: await msg.reply(`‼️ *Contact not provided!*\n\nExample: \`${prefix + command} --v 1d @user\``)
             };
        }

        return {
            executed: false,
            metadata: await msg.reply(`\`❗Tag or mention one or more contacts to add as mod!\`

_e.g.: *${prefix + command} @user1, @user2 ...*_

\`Options :\`

\`\`\`--v\`\`\`
> Add mod for only a specific period of time.

_e.g.: *${prefix + command} --v @user*_`
            )
        };
    }

    if (timeInputMissing) {

        const userExampleStr = users.map(u => '@' + u.split('@')[0]).join(', ');
        const menu = `⏳\`Validity Duration Guide!!\`
> _Reply a number to select._

\`\`\`1️⃣ 1hr\`\`\`
> For one hour of validity.

\`\`\`2️⃣ 2hr\`\`\`
> For two hours of validity.

\`\`\`3️⃣ 3hr\`\`\`
> For three hours of validity.

\`\`\`4️⃣ 6hr\`\`\`
> For six hours of validity.

\`\`\`5️⃣ 12hr\`\`\`
> For twelve hours of validity.

\`\`\`6️⃣ 1d\`\`\`
> For one day of validity.

\`\`\`7️⃣ 2d\`\`\`
> For two days of validity.

\`\`\`8️⃣ 3d\`\`\`
> For three days of validity.

\`\`\`9️⃣ 7d\`\`\`
> For seven days of validity.

*Ex:-* \`${prefix + command} --v 1d ${userExampleStr}.\`

> _qa3#13_`;

        return { 
            executed: false, 
            metadata: await msg.reply(menu, { mentions: users }) 
        };
    }

    const { key } = await msg.reply(Cg.RESPONSE.wait);

    let successLog = [];
    let failLog = [];
    let isDbModified = false;

    for (let raw of users) {
      try {

        let checkJid = raw;
        if (!raw.includes("@")) checkJid = `${raw.replace(/[^0-9]/g, "")}@s.whatsapp.net`;
        else if (raw.endsWith("@lid")) checkJid = await AnyaBotV3.getJid(raw);

        if (
            checkJid === global.botJid ||
            checkJid === global.botLid ||
            checkJid === global.owner ||
            checkJid === Cg.OWNER_NUMBER + "@s.whatsapp.net"
            ) {
            failLog.push(raw + " (Bot)");
            continue;
        }

        const [result] = await AnyaBotV3.onWhatsApp(checkJid);

        if (result && result.exists) {

            const targetLid = await AnyaBotV3.getLid(result.jid);
            const existingIndex = dbData.findIndex((u) => u.id === targetLid);
            const isUpdate = existingIndex !== -1;

            const newEntry = {
                id: targetLid,
                timestamp: Date.now(),
                validity: validityTimestamp, 

                assigned_by: msg.sender,
            };

            if (isUpdate) {
                dbData[existingIndex] = newEntry; 

            } else {
                dbData.push(newEntry); 

            }

            successLog.push({ id: targetLid, wasExisting: isUpdate });
            isDbModified = true;
        } else {
            failLog.push(raw);
        }
      } catch (e) {
        logIt.error("AddMod Error:", e);
        failLog.push(raw);
      }
    }

    if (isDbModified) {
      await global.db.create({
        category: "SYSTEM.WA",
        data: { modlist: dbData }, 
        id: "single_instance",
      });
    }

    const makeList = (arr, isSuccess) =>
      arr.map((u, i) => {

          const num = isSuccess ? u.id.split("@")[0] : u.replace(/[^0-9]/g, "");
          const tag = isSuccess && u.wasExisting ? " _(already exists)_" : "";
          return `${i + 1}. @${num}${tag}`;
      }).join("\n");

    let finalMsg = "";

    if (successLog.length > 0) {
      finalMsg += `✅ *Moderators Updated (${successLog.length})*\n`;
      finalMsg += `📅 Validity: *${validityMsg}*\n`;
      finalMsg += `\n----------------\n`;
      finalMsg += `${makeList(successLog, true)}\n\n`;
    }

    if (failLog.length > 0) {
      finalMsg += `❌ *Failed / Invalid:*\n`;
      finalMsg += `${makeList(failLog, false)}\n`;
    }

    if (!finalMsg) finalMsg = "⚠️ No changes made.";

    const allMentions = [
        ...successLog.map(u => u.id), 
        ...failLog.filter(u => u.includes('@')) 
    ];

    return {
        executed: true,
        metadata: await msg.edit(finalMsg.trim(), {
            key,
            mentions: allMentions,
        })
    };
  }
),

cmd(
  {
    name: "delmod",
    alias: ["removemod", "deletemod", "dmod", "removesudo", "deletesudo", "dsudo"],
    react: "🗑️",
    category: "owner",
    rule: 1,
    desc: "Remove users from the moderator list.",
  },
  async (AnyaBotV3, msg, { args, bot, prefix, command }) => {

    const raFlagRegex = /^--?RA$/i;             
    const raeFlagRegex = /^--?RAE$/i;           
    const strictContactFlag = "--useProvidedContacts"; 
    let dbData = bot.modlist || []; 

    if (args.some(arg => raFlagRegex.test(arg))) {
        if (dbData.length === 0) {
            return {
                executed: false,
                metadata: await msg.reply("📂 *Modlist is already empty.*")
            };
        }

        const { key } = await msg.reply(Cg.RESPONSE.wait);

        await global.db.delete({ 
            category: "SYSTEM.WA", 
            id: "single_instance", 
            key: "modlist" 
        });

        return {
            executed: true,
            metadata: await msg.edit(`${Cg.RESPONSE.success}\n\n> Removed _${dbData.length}_ user(s) from modlist.`, { key })
        };
    }

    if (args.some(arg => raeFlagRegex.test(arg))) {
        const { key } = await msg.reply(Cg.RESPONSE.wait);
        const initialCount = dbData.length;
        const now = Date.now();
        const activeUsers = dbData.filter(u => u.validity === null || u.validity > now);
        const removedCount = initialCount - activeUsers.length;

        if (removedCount === 0) {
            return {
                executed: false,
                metadata: await msg.edit("✅ *No expired mod(s) found.*", { key })
            };
        }

        await global.db.create({
            category: "SYSTEM.WA",
            data: { modlist: activeUsers }, 
            id: "single_instance",
        });

        return {
            executed: true,
            metadata: await msg.edit(`${Cg.RESPONSE.success}\n\n> ✅ Removed _${removedCount}_ expired mod(s).\n> ✅ Retained _${activeUsers.length}_ unlimited/active mod(s).`, { key })
        };
    }

    let cleanArgs = [...args];
    const strictFlagIndex = cleanArgs.indexOf(strictContactFlag);
    const forceArgsOnly = strictFlagIndex !== -1;

    if (forceArgsOnly) {
        cleanArgs.splice(strictFlagIndex, 1);
    }

    const users = 
        !forceArgsOnly && msg.quoted?.sender ? [msg.quoted.sender] :
        !forceArgsOnly && msg.mentions.length > 0 ? msg.mentions :
        cleanArgs
            .join(" ")
            .split(",")
            .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
            })
            .filter(Boolean);

    if (!users || users.length === 0) {
        return {
            executed: false,
            metadata: await msg.reply(`\`❗Tag or mention one or more contacts to remove!\`

_e.g.: *${prefix + command} @user*_

\`Global Actions :\`

\`\`\`--RA\`\`\`
> Remove ALL user(s) from the modlist immediately.

\`\`\`--RAE\`\`\`
> Remove ONLY expired user(s) from the modlist.`
            )
        };
    }

    const { key } = await msg.reply(Cg.RESPONSE.wait);

    let successLog = [];
    let failLog = []; 
    let isDbModified = false;

    for (let raw of users) {
      try {

        let checkJid = raw;
        if (!raw.includes("@")) checkJid = `${raw.replace(/[^0-9]/g, "")}@s.whatsapp.net`;
        else if (raw.endsWith("@lid")) checkJid = await AnyaBotV3.getJid(raw);

        let targetLid;
        try {
            targetLid = await AnyaBotV3.getLid(checkJid);
        } catch {

            failLog.push(raw);
            continue;
        }

        const existingIndex = dbData.findIndex((u) => u.id === targetLid);

        if (existingIndex !== -1) {
            dbData.splice(existingIndex, 1); 

            successLog.push(targetLid);
            isDbModified = true;
        } else {
            failLog.push(raw);
        }

      } catch (e) {
        logIt.error("DelMod Error:", e);
        failLog.push(raw);
      }
    }

    if (isDbModified) {
      await global.db.create({
        category: "SYSTEM.WA",
        data: { modlist: dbData }, 
        id: "single_instance",
      });
    }

    const makeList = (arr) => arr.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

    let finalMsg = "";

    if (successLog.length > 0) {
      finalMsg += `🗑️ *Removed ${successLog.length} mod(s):*\n`;
      finalMsg += `----------------\n`;
      finalMsg += `${makeList(successLog)}\n\n`;
    }

    if (failLog.length > 0) {
      finalMsg += `❌ *Not in modlist:*\n`;
      finalMsg += `${makeList(failLog)}\n`;
    }

    if (!finalMsg) finalMsg = "⚠️ No changes made.";

    const allMentions = [...successLog, ...failLog.filter(u => u.includes('@'))];

    return {
        executed: true,
        metadata: await msg.edit(finalMsg.trim(), {
            key,
            mentions: allMentions,
        })
    };
  }
),

cmd(
  {
    name: "modlist",
    alias: ["mods", "moderators", "sudo", "sudos"],
    react: "📃",
    category: "owner",
    rule: 1,
    desc: "View the list of current moderators.",
  },
  async (AnyaBotV3, msg, { bot }) => {

    let dbData = bot.modlist || [];

    if (dbData.length === 0) {
      return {
        executed: true,
        metadata: await msg.reply("📂 *The modlist is currently empty.*"),
      };
    }

    let txt = `📄 *Moderators (${dbData.length}):*\n> And their validity status.\n\n----------------\n`;
    let mentionList = [];

    for (let i = 0; i < dbData.length; i++) {
      const u = dbData[i];
      const num = u.id.split("@")[0];
      let expiry = "✨ Unlimited";

      if (u.validity) {
        const timeLeft = u.validity - Date.now();
        if (timeLeft <= 0) expiry = "⚠️ Expired";
        else expiry = `⏳ ${new Date(u.validity).toLocaleString("en-IN")}`;
      }

      txt += `${i + 1}. @${num}\n   └ ${expiry}\n\n`;
      mentionList.push(u.id); 
    }

    const numButtonsGuide = `\n----------------\n\n*\`👇🏻 Reply with followings to take actions :\`*

\`RA   :\` _Remove All mod(s) from the list._

\`RAE  :\` _Remove All Expired mod(s) from the list._

\`</>  :\` _Reply to a specific number to the corresponding contact to remove._`;

    return {
      executed: true,
      metadata: await msg.reply(txt.trim() + numButtonsGuide + `\n\n> _qa3#15_`, {
        mentions: mentionList,
      }),
    };
  }
),

  cmd(
    {
      name: "suggestcmd",
      alias: ["similarcmd", "showsimilar"],
      react: "🍒",
      category: "owner",
      rule: 1,
      desc: "When enabled, suggests similar commands when a user types a misspelled command name.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = activeOptions.includes(option) ? true : deactiveOptions.includes(option) ? false : Boolean(bot.showSimilar);
      msg = wrapSecbotReply(msg, bot, "SuggestCmd", () => enabledState);
      if (activeOptions.includes(option)) {
        if (bot.showSimilar)
          return msg.reply("Already Enabled!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: {
            showSimilar: true
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.showSimilar)
          return msg.reply("Already Deactivated!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "showSimilar",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(
          `*🍒 SUGGEST COMMANDS*\n\n` +
          `• *Status :* \`${bot.showSimilar ? "ON" : "OFF"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Suggest similar commands on typos.\n` +
          `\`2️⃣ OFF\` — Stay silent on unknown commands.\n\n` +
          `> _qa3#37_`,
        );
        return;
      }
    },
  ),

  cmd(
    {
      name: "premium",
      react: "🌟",
      category: "owner",
      rule: 1,
      desc: "Limited access only of premium commands to the users.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      if (activeOptions.includes(option)) {
        if (bot.premium)
          return msg.reply("Already Enabled!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: {
            premium: true
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.premium)
          return msg.reply("Already Deactivated!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "premium",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(
          `*🌟 PREMIUM SYSTEM*\n\n` +
          `• *Status :* \`${bot.premium ? "ON" : "OFF"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Limit to ${Cg.DEFAULT_PREMIUM_CREDITS} credits per ${Cg.PREMIUM_RESET_TIME}h.\n` +
          `\`2️⃣ OFF\` — Unlimited free mode.\n\n` +
          `> _qa3#35_`,
        );
        return;
      }
    },
  ),

  cmd(
    {
      name: "promode",
      alias: ["pro", "pro-mode"],
      react: "⚡",
      category: "owner",
      rule: 1,
      desc: "Enable or disable Pro Mode independently for WhatsApp (with hardware suitability check).",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase()?.replace(/^--/, "") || null;
      const current = resolveProMode(bot);
      const hw = evaluateProModeHardware();

      if (activeOptions.includes(option)) {
        if (current) {
          return { executed: false, metadata: await msg.reply("Already Enabled!", { style: "monospace" }) };
        }
        await global.db.create({
          id: "single_instance",
          data: { proMode: true, proModeManualOff: false, proModeAutoDisabled: false },
          category: "SYSTEM.WA",
        });
        const warning = !hw.suitable
          ? `\n\n⚠️ *Hardware Warning:* ${hw.badge}\n> _${hw.reason}_`
          : hw.level === "marginal"
            ? `\n\nℹ️ *Advisory:* ${hw.badge}\n> _${hw.reason}_`
            : "";
        return {
          executed: true,
          metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n*⚡ Pro Mode (WA) :* \`ON\`${warning}`),
        };
      }

      if (deactiveOptions.includes(option)) {
        if (!current) {
          return { executed: false, metadata: await msg.reply("Already Deactivated!", { style: "monospace" }) };
        }
        await global.db.create({
          id: "single_instance",
          data: { proMode: false, proModeManualOff: true, proModeAutoDisabled: false },
          category: "SYSTEM.WA",
        });
        return {
          executed: true,
          metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n*💧 Pro Mode (WA) :* \`OFF\``),
        };
      }

      const menuText =
        `*⚡ PRO MODE (WhatsApp)*\n\n` +
        `• *Status :* \`${current ? "ON (pro⚡)" : "OFF (eco💧)"}\`\n` +
        `• *Verdict :* ${hw.badge}\n\n` +
        `> _${hw.reason}_\n\n` +
        `\`\`\`Choose an option promptly :\`\`\`\n` +
        `> _(reply a number to toggle WhatsApp Pro Mode!)_\n\n` +
        `\`\`\`1️⃣ ON\`\`\`\n` +
        `> Enable heavy AI/ONNX/TTS Pro Mode commands on WhatsApp.\n\n` +
        `\`\`\`2️⃣ OFF\`\`\`\n` +
        `> Disable Pro Mode on WhatsApp (eco mode; keeps other settings unchanged).\n\n` +
        `> _qa3#25_`;

      return { executed: false, metadata: await msg.reply(menuText) };
    },
  ),

  cmd(
    {
      name: "cooldown",
      react: "🌟",
      category: "owner",
      rule: 1,
      desc: "Cooldown rest timer after every command usage.",
    },
    async (AnyaBotV3, msg, { args, bot, prefix, command }) => {
      const option = args[0]?.toLowerCase() || null;
      if (activeOptions.includes(option)) {
        if (bot.cooldown)
          return msg.reply("Already Enabled!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: {
            cooldown: true
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!bot.cooldown)
          return msg.reply("Already Deactivated!", { style: "monospace" });
        await global.db.create({
          id: "single_instance",
          data: { cooldown: false },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(
          `*⏱️ COOLDOWN*\n\n` +
          `• *Status :* \`${bot.cooldown ? "ON" : "OFF"}\`\n\n` +
          `_*Reply with a number below:*_\n` +
          `\`1️⃣ ON\` — Enforce command cooldowns.\n` +
          `\`2️⃣ OFF\` — No wait between commands.\n\n` +
          `> _qa3#36_`,
        );
        return;
      }
    },
  ),

  cmd(
    {
      name: "welcome",
      react: "🎊",
      rule: 1,
      category: "owner",
      desc: "Enable to notify with a message whenever someone joins the group.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = deactiveOptions.includes(option) ? false : (option ? true : Boolean(bot.welcome?.type));
      msg = wrapSecbotReply(msg, bot, "Welcome", () => enabledState);
      const welcomeType = bot.welcome?.type || null;
      // const welcomeImage = bot.welcome?.imageType || null;
      if (activeOptions.includes(option)) {
        if (welcomeType)
          return msg.reply(
            `Welcome messages are already Enabled! _(type: ${welcomeType})_`,
          );
        await global.db.create({
          id: "single_instance",
          data: {
            welcome: {
              type: "image"
            }
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "text" || option === "--text") {
        if (welcomeType === "text")
          return msg.reply(
            "Desired change is already in action! _(welcome message type : text)_",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            welcome: {
              type: "text"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.welcome
          ? msg.reply(
              "Successful! Now welcome messages will be in *text only* form!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "image" || option === "--image") {
        if (welcomeType === "image")
          return msg.reply(
            "Welcome messages are already on custom thumbnail settings!",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            welcome: {
              type: "image"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.welcome
          ? msg.reply(
              "Successful! Now welcome messages will be in *custom thumbnail* form!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "pfp" || option == "--pfp") {
        if (welcomeType === "pfp")
          return msg.reply(
            "Welcome message notifications are already using user's profile pictures!",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            welcome: {
              type: "pfp"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.welcome
          ? msg.reply(
              "Successful! Now welcome messages gonna use *User Profile Picture* as thumbnails!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!welcomeType)
          return msg.reply("Welcome notifications are already off!");
        await global.db.delete({
          id: "single_instance",
          key: "welcome",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> Used to turn on welcome notifications.

\`\`\`2️⃣ OFF\`\`\`
> Used to turn off welcom notifications.

\`\`\`3️⃣ --TEXT\`\`\`
> Use to receive welcome notifications as texts only.

\`\`\`4️⃣ --IMAGE\`\`\`
> Use to receive welcome notifications with custom welcome banner.

\`\`\`5️⃣ --PFP\`\`\`
> Use to receive user Profile Pictures as banners.

> _qa3#01_`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "goodbye",
      react: "👋🏻",
      rule: 1,
      category: "owner",
      desc: "Enable to notify with a message whenever someone leaves the group.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = deactiveOptions.includes(option) ? false : (option ? true : Boolean(bot.goodbye?.type));
      msg = wrapSecbotReply(msg, bot, "Goodbye", () => enabledState);
      const goodbyeType = bot.goodbye?.type || null;
      // const goodbyeImage = bot.goodbye?.imageType || null;
      if (activeOptions.includes(option)) {
        if (goodbyeType)
          return msg.reply(
            `Goodbye messages are already Enabled! _(type: ${goodbyeType})_`,
          );
        await global.db.create({
          id: "single_instance",
          data: {
            goodbye: {
              type: "image"
            }
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "text" || option === "--text") {
        if (goodbyeType === "text")
          return msg.reply(
            "Desired change is already in action! _(goodbye message type : text)_",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            goodbye: {
              type: "text"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.goodbye
          ? msg.reply(
              "Successful! Now goodbye messages will be in *text only* form!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "image" || option === "--image") {
        if (goodbyeType === "image")
          return msg.reply(
            "Goodbye messages are already on custom thumbnail settings!",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            goodbye: {
              type: "image"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.goodbye
          ? msg.reply(
              "Successful! Now goodbye messages will be in *custom thumbnail* form!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (option === "pfp" || option == "--pfp") {
        if (goodbyeType === "pfp")
          return msg.reply(
            "Goodbye message notifications are already using user's profile pictures!",
          );
        await global.db.create({
          id: "single_instance",
          data: {
            goodbye: {
              type: "pfp"
            }
          },
          category: "SYSTEM.WA"
        });
        bot.goodbye
          ? msg.reply(
              "Successful! Now goodbye messages gonna use *User Profile Picture* as thumbnails!",
            )
          : msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!goodbyeType)
          return msg.reply("Goodbye notifications are already off!");
        await global.db.delete({
          id: "single_instance",
          key: "goodbye",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> Used to turn on goodbye notifications.

\`\`\`2️⃣ OFF\`\`\`
> Used to turn off welcom notifications.

\`\`\`3️⃣ --TEXT\`\`\`
> Use to receive goodbye notifications as texts only.

\`\`\`4️⃣ --IMAGE\`\`\`
> Use to receive goodbye notifications with custom goodbye banner.

\`\`\`5️⃣ --PFP\`\`\`
> Use to receive user Profile Pictures as banners.

> _qa3#02_`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "pdn",
      react: "👋🏻",
      rule: 1,
      category: "owner",
      desc: "Enable to notify with a message whenever someone gets promoted or demoted in this group chat.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = activeOptions.includes(option) ? true : deactiveOptions.includes(option) ? false : Boolean(bot.pdn);
      msg = wrapSecbotReply(msg, bot, "PDN", () => enabledState);
      const _pdn_switch = bot.pdn || null;
      // const pdnImage = bot.pdn?.imageType || null;
      if (activeOptions.includes(option)) {
        if (_pdn_switch) return msg.reply(`PDN messages are already Enabled!`);
        await global.db.create({
          id: "single_instance",
          data: {
            pdn: true
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!_pdn_switch)
          return msg.reply("PDN notifications are already off!");
        await global.db.delete({
          id: "single_instance",
          key: "pdn",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> Used to turn on Promote-Demote Notifications.

\`\`\`2️⃣ OFF\`\`\`
> Used to turn off Promote-Demote Notifications.

> _qa3#03_`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "gcun",
      react: "👥",
      rule: 1,
      category: "owner",
      desc: "Enable to notify with a message whenever changes are made in the group chat.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      const option = args[0]?.toLowerCase() || null;
      const enabledState = activeOptions.includes(option) ? true : deactiveOptions.includes(option) ? false : Boolean(bot.gcun);
      msg = wrapSecbotReply(msg, bot, "GCUN", () => enabledState);
      const _gcun_switch = bot.gcun || null;
      if (activeOptions.includes(option)) {
        if (_gcun_switch)
          return msg.reply(
            `Group Chat Update Notifications are already Enabled!`,
          );
        await global.db.create({
          id: "single_instance",
          data: {
            gcun: true
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (deactiveOptions.includes(option)) {
        if (!_gcun_switch)
          return msg.reply("Group Chat Update Notifications are already off!");
        await global.db.delete({
          id: "single_instance",
          key: "gcun",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> Used to turn on Group Chat Update Notifications.

\`\`\`2️⃣ OFF\`\`\`
> Used to turn off Group Chat Update Notifications.

> _qa3#04_`);
        return;
      }
    },
  ),

  cmd(
    {
      name: "storyread",
      alias: [
        "storyseen",
        "readstory",
        "seenstory",
        "statusread",
        "statusseen",
        "readstatus",
        "seenstatus",
      ],
      react: "🌀",
      rule: 1,
      category: "owner",
      desc: "See/React/Save other's WhatsApp stories.",
    },
    async (AnyaBotV3, msg, { args, bot }) => {
      //const bot = global.db.get({ category: "SYSTEM.WA" });
      const ext = "\n\n> WhatsApp stories gonna be saved in bot's own number.";
      const option = args[0]?.toLowerCase();
      if (activeOptions.includes(option)) {
        if (bot.readStory)
          return msg.reply(
            `Story seen is already Enabled Baby~! _(mode: ${bot.readStory})_`,
          );
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "see"
          },
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else if (/^(--)?see$/.test(option)) {
        if (bot.readStory === "see")
          return msg.reply(`Story seen is already set as *Watch only* mode!`);
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "see"
          },
          category: "SYSTEM.WA"
        });
        bot.readStory
          ? msg.reply(`Successfully changed Story seen settings to : _*see*_`)
          : msg.reply(Cg.RESPONSE.success);
      } else if (/^(--)?react$/.test(option)) {
        if (bot.readStory === "react")
          return msg.reply(`Story seen is already set as *React only* mode!`);
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "react"
          },
          category: "SYSTEM.WA"
        });
        bot.readStory
          ? msg.reply(`Successfully changed Story seen settings to : _*react*_`)
          : msg.reply(Cg.RESPONSE.success);
      } else if (/^(--)?save$/.test(option)) {
        if (bot.readStory === "save")
          return msg.reply(`Story seen is already set as *See & Save* mode!`);
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "save"
          },
          category: "SYSTEM.WA"
        });
        bot.readStory
          ? msg.reply(
              `Successfully changed Story seen settings to : _*save*_` + ext,
            )
          : msg.reply(Cg.RESPONSE.success + ext);
      } else if (/^(--)?rns$/.test(option)) {
        if (bot.readStory === "rns")
          return msg.reply(`Story seen is already set as *React & Save* mode!`);
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "rns"
          },
          category: "SYSTEM.WA"
        });
        bot.readStory
          ? msg.reply(
              `Successfully changed Story seen settings to : _*React N Save*_` +
                ext,
            )
          : msg.reply(Cg.RESPONSE.success + ext);
      } else if (/^(--)?secsave$/.test(option)) {
        if (bot.readStory === "secsave")
          return msg.reply(
            `Story seen is already set as *Secretly Save* mode!`,
          );
        await global.db.create({
          id: "single_instance",
          data: {
            readStory: "secsave"
          },
          category: "SYSTEM.WA"
        });
        bot.readStory
          ? msg.reply(
              `Successfully changed Story seen settings to : _*Secretly Save*_` +
                ext,
            )
          : msg.reply(Cg.RESPONSE.success + ext);
      } else if (deactiveOptions.includes(option)) {
        if (!bot.readStory)
          return msg.reply("Already Off!", { style: "monospace" });
        await global.db.delete({
          id: "single_instance",
          key: "readStory",
          category: "SYSTEM.WA"
        });
        msg.reply(Cg.RESPONSE.success);
        return;
      } else {
        msg.reply(`\`\`\`Choose an option promptly :\`\`\`
> _(reply a number to use these features!)_

\`\`\`1️⃣ ON\`\`\`
> See other's WhatsApp stories.

\`\`\`2️⃣ OFF\`\`\`
> Ignore WhatsApp stories.

\`\`\`3️⃣ --SEE\`\`\`
> Only mark stories as seen. _(default)_

\`\`\`4️⃣ --REACT\`\`\`
> See stories and react on them too.

\`\`\`5️⃣ --SAVE\`\`\`
> See stories and save them too.

\`\`\`6️⃣ --RNS\`\`\`
> See, React And Save, WhatsApp stories.

\`\`\`7️⃣ --SECSAVE\`\`\`
> Secret save, save stories without marking as read!.

> _qa3#06_`);
      }
    },
  ),
];
