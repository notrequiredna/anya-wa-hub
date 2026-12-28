import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { GoogleEmailSender } from "#services/email.google.js";
import { cooldownForSpecificCommands } from "#core/cooldown.js";
import func from "#core/utilities.js";
import { formatSecbotSettingNotice } from "#core/platform.js";

const wrapSecbotAdminReply = (msg, bot, featureName, getEnabled) => {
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

import os from "node:os";
import QRCode from "qrcode";

export default [
  cmd({
    on: "category",
    category: "admin",
    category_symbol: "👥",
    commands_symbol: "👤",
    category_desc:
      "This category is made of commands used for group customisation and maintaince or actions.",
  }),

  cmd(
    {
      name: "add",
      react: "🌝",
      rule: 2,
      exp: 50,
      usage: "user",
      category: "admin",
      desc: "Invite friends to join the group chat with me! Ehe~",
    },
    async (AnyaBotV3, msg, { args, prefix, command, botAdmin, gc_metadata }) => {
      if (!botAdmin && !AnyaBotV3.chats[msg.chat].memberAddMode)
        return msg.reply(Cg.RESPONSE.isBotAdmin);

      if (!msg.quoted && !args[0])
        return msg.reply(`_*Eeeh? You didn't tell me who to add!*_ 🥺

\`\`\`Example~ :-\`\`\` _${prefix + command} @contact1, @contact2, @contact3_`);

      const users = msg.quoted?.sender
        ? [msg.quoted.sender]
        : msg.mentions.length > 0
          ? msg.mentions
          : args
              .join(" ")
              .split(",")
              .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
              })
              .filter(Boolean);

      if (!users || users.length === 0)
        return msg.reply(
          "❗No contacts found! Try *mentioning their numbers*.",
        );

      const { key } = await msg.reply(Cg.RESPONSE.wait);

      const statusMap = {
        200: { msg: "Added successfully.", icon: "✅" },
        409: { msg: "Already in this group.", icon: "ℹ️" },
        401: { msg: "Contact _blocked_ the bot.", icon: "❌" },
        402: { msg: "Removed by _admin_ previously.", icon: "❌" },
        421: { msg: "Needs _admin_ approval.", icon: "⏳" },
        403: {
          msg: "Can't add directly _(Invite sent)_.",
          icon: "🗨️",
          invite: true,
        },
        408: {
          msg: "Contact left recently _(Invite sent)_.",
          icon: "🗨️",
          invite: true,
        },
        501: {
          msg: "Privacy settings _(Invite sent)_.",
          icon: "🗨️",
          invite: true,
        },
      };

      let report = { notFound: [], results: {} };
      Object.keys(statusMap).forEach((k) => (report.results[k] = []));
      report.results["unknown"] = [];

      let checkListJids = [];
      let validJidsToAdd = [];

      for (let rawId of users) {
        try {
          let jid = await AnyaBotV3.getJid(rawId);
          checkListJids.push(jid);
        } catch (e) {
          report.notFound.push(rawId);
        }
      }

      if (checkListJids.length > 0) {
        try {
          const onWaResults = await AnyaBotV3.onWhatsApp(...checkListJids);
          const resultsArray = Array.isArray(onWaResults)
            ? onWaResults
            : onWaResults
              ? [onWaResults]
              : [];
          const existingJids = new Set(resultsArray.map((r) => r.jid));

          for (let jid of checkListJids) {
            if (existingJids.has(jid)) {
              validJidsToAdd.push(jid);
            } else {
              report.notFound.push(jid);
            }
          }
        } catch (e) {
          logIt.error("Bulk check error:", e);
          checkListJids.forEach((jid) => report.notFound.push(jid));
        }
      }

      let addedOrFailedIds = [];
      let sendEmail = false;
      let responseArray = [];

      if (validJidsToAdd.length > 0) {
        const participantsPayload = await Promise.all(
          validJidsToAdd.map(async (jid) => {
            if (jid.endsWith("@s.whatsapp.net")) {
              try {
                const lid = await AnyaBotV3.getLid(jid);
                return lid || jid; 
              } catch (err) {
                return jid;
              }
            }
            return jid;
          })
        );

        responseArray = await AnyaBotV3.groupParticipantsUpdate(
          msg.chat,
          participantsPayload,
          "add",
        );

        for (let item of responseArray) {
          let s = item.status;
          let u = item.jid; 

          addedOrFailedIds.push(u);

          if (statusMap[s] && statusMap[s].invite) {
            const thumbnailURL = await AnyaBotV3
              .profilePictureUrl(msg.chat, "image")
              .catch(() => null);
            const inviteCode = item.content?.content?.[0]?.attrs?.code;
            const inviteExp = item.content?.content?.[0]?.attrs?.expiration;

            if (inviteCode) {
              await AnyaBotV3.sendGroupV4Invite({
                chat: msg.chat,
                jid: u, 
                code: inviteCode,
                expiration: inviteExp,
                subject: gc_metadata.subject,
                desc:
                  "Join this group or lick my nose boogers, the choice is yours " +
                  Cg.WA_THEME_EMOJI +
                  "\n\n> " +
                  Cg.FOOTER,
                thumbnail: thumbnailURL
                  ? await func.getBuffer(thumbnailURL)
                  : Buffer.alloc(0),
              });
            }
          }

          if (!statusMap[s]) {
            sendEmail = true;
          }

          if (report.results[s]) {
            report.results[s].push(u);
          } else {
            if (!report.results[s]) report.results[s] = [];
            report.results[s].push(u);
          }
        }
      }

      if (sendEmail) {
        await new GoogleEmailSender(true)
          .subject(`⚠️ Error in Add Command`)
          .html(
            `
<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.1); border: 1px solid #e0e0e0;">
    <div style="background-color: #ff9800; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #ffffff; font-size: 24px;">⚠️ ATTENTION!</h1>
      <p style="margin: 5px 0 0; color: #fff3e0; font-size: 14px;">Unknown status code detected</p>
    </div>
    <div style="padding: 20px;">
      <h3 style="margin-top: 0; color: #333; font-size: 16px;">📦 Payload Response</h3>
      <div style="background-color: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 6px; overflow-x: auto; font-family: monospace;">
        <pre style="margin: 0; white-space: pre-wrap;">${JSON.stringify(responseArray, null, 2)}</pre>
      </div>
    </div>
    <div style="background-color: #f8f9fa; padding: 15px; text-align: center; border-top: 1px solid #e0e0e0;">
      <p style="margin: 0; font-size: 11px; color: #999;">
        ${os.platform() || "Unknown platform"} • v${Cg.VERSION} • ${new Date().toISOString()}
      </p>
    </div>
  </div>
</body>
</html>`,
          )
          .send();
      }

      let finalMsg = "";
      let totalProcessed = report.notFound.length + validJidsToAdd.length;
      let isSingle = totalProcessed === 1;

      const makeList = (users) =>
        users.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

      if (isSingle) {
        if (report.notFound.length > 0) {
          finalMsg = `❌ @${report.notFound[0].split("@")[0]} doesn't exist on WhatsApp.`;
        } else {
          let code = Object.keys(report.results).find(
            (k) => report.results[k].length > 0,
          );
          let info = statusMap[code] || { msg: "Unknown error", icon: "❓" };

          if (code) {
            finalMsg = `${info.icon} *@${report.results[code][0].split("@")[0]} :* ${info.msg}`;
          } else {
            finalMsg = "❌ Error: API returned no status.";
          }
        }
      } else {
        if (report.results[200] && report.results[200].length > 0) {
          let added = report.results[200];
          finalMsg += `*✅ Added _${added.length}_ people successfully.*\n\n\`\`\`NEW MEMBS :\`\`\`\n${makeList(added)}\n\n`;
        }

        if (report.notFound.length > 0) {
          finalMsg += `*❌ Non-Existent Contacts:*\n${makeList(report.notFound)}\n\n`;
        }

        let activeCodes = Object.keys(report.results).filter(
          (k) => report.results[k].length > 0 && k != 200,
        );
        activeCodes.forEach((code) => {
          let info = statusMap[code] || { msg: `Status ${code}`, icon: "⚠️" };
          let users = report.results[code];
          finalMsg += `*${info.icon} ${info.msg}:*\n${makeList(users)}\n\n`;
        });

        if (finalMsg === "")
          finalMsg = "❌ An unknown error occurred, no status codes returned.";
      }

      const processedIds =
        addedOrFailedIds.length > 0 ? addedOrFailedIds : validJidsToAdd;
      const allMentions = [
        ...processedIds,
        ...report.notFound.filter((id) => id.includes("@")),
      ];

      return msg.edit(`${finalMsg.trim()}\n\n> ⚠️ _Results may inaccurate._`, {
        mentions: allMentions,
        key,
      });
    },
  ),

  cmd(
    {
      name: "remove",
      alias: ["kick"],
      react: "👢",
      rule: 3,
      usage: "user",
      exp: 50,
      category: "admin",
      desc: "Remove members from the group.",
    },
    async (AnyaBotV3, msg, { args, prefix, command, botAdmin }) => {
      if (!botAdmin) return msg.reply(Cg.RESPONSE.isBotAdmin);

      if (!msg.quoted && !args[0])
        return msg.reply(`_*Who are we kicking?*_ 🤨

\`\`\`Example~ :-\`\`\` _${prefix + command} @contact1, @contact2 ..._`);

      const users = msg.quoted?.sender
        ? [msg.quoted.sender]
        : msg.mentions.length > 0
          ? msg.mentions
          : args
              .join(" ")
              .split(",")
              .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
              })
              .filter(Boolean);

      if (!users || users.length === 0)
        return msg.reply("❗No contacts found! Try mentioning their numbers.");

      const { key } = await msg.reply(Cg.RESPONSE.wait);

      const statusMap = {
        200: { msg: "Removed successfully.", icon: "✅" },
        404: { msg: "Contact not in this group.", icon: "ℹ️" },
        406: { msg: "Contact is group owner, unremovable.", icon: "👑" },
      };

      let report = { notFound: [], results: {} };
      Object.keys(statusMap).forEach((k) => (report.results[k] = []));
      report.results["unknown"] = [];

      let checkListJids = [];
      let validJidsToRemove = [];

      for (let rawId of users) {
        try {
          let jid = await AnyaBotV3.getJid(rawId);
          checkListJids.push(jid);
        } catch (e) {
          report.notFound.push(rawId);
        }
      }

      if (checkListJids.length > 0) {
        try {
          const onWaResults = await AnyaBotV3.onWhatsApp(...checkListJids);
          const resultsArray = Array.isArray(onWaResults)
            ? onWaResults
            : onWaResults
              ? [onWaResults]
              : [];
          const existingJids = new Set(resultsArray.map((r) => r.jid));

          for (let jid of checkListJids) {
            if (existingJids.has(jid)) {
              validJidsToRemove.push(jid);
            } else {
              report.notFound.push(jid);
            }
          }
        } catch (e) {
          logIt.error("Bulk check error:", e);
          checkListJids.forEach((jid) => validJidsToRemove.push(jid));
        }
      }

      let addedOrFailedIds = [];
      let sendEmail = false;
      let responseArray = [];

      if (validJidsToRemove.length > 0) {
        const participantsPayload = await Promise.all(
          validJidsToRemove.map(async (jid) => {
            if (jid.endsWith("@s.whatsapp.net")) {
              try {
                const lid = await AnyaBotV3.getLid(jid);
                return lid || jid;
              } catch (err) {
                return jid;
              }
            }
            return jid;
          })
        );

        responseArray = await AnyaBotV3.groupParticipantsUpdate(
          msg.chat,
          participantsPayload,
          "remove",
        );

        for (let item of responseArray) {
          let s = item.status;
          let u = item.jid;

          addedOrFailedIds.push(u);

          if (!statusMap[s]) {
            sendEmail = true;
          }

          if (report.results[s]) {
            report.results[s].push(u);
          } else {
            if (!report.results[s]) report.results[s] = [];
            report.results[s].push(u);
          }
        }
      }

      if (sendEmail) {
        await new GoogleEmailSender(true)
          .subject(`⚠️ Error in Remove Command`)
          .html(
            `
<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.1); border: 1px solid #e0e0e0;">
    <div style="background-color: #d32f2f; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #ffffff; font-size: 24px;">⚠️ KICK ERROR</h1>
      <p style="margin: 5px 0 0; color: #ffcdd2; font-size: 14px;">Unknown status code detected</p>
    </div>
    <div style="padding: 20px;">
      <h3 style="margin-top: 0; color: #333; font-size: 16px;">📦 Payload Response</h3>
      <div style="background-color: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 6px; overflow-x: auto; font-family: monospace;">
        <pre style="margin: 0; white-space: pre-wrap;">${JSON.stringify(responseArray, null, 2)}</pre>
      </div>
    </div>
    <div style="background-color: #f8f9fa; padding: 15px; text-align: center; border-top: 1px solid #e0e0e0;">
      <p style="margin: 0; font-size: 11px; color: #999;">
        ${os.platform() || "Unknown platform"} • v${Cg.VERSION}
      </p>
    </div>
  </div>
</body>
</html>`,
          )
          .send();
      }

      let finalMsg = "";
      let totalProcessed = report.notFound.length + validJidsToRemove.length;
      let isSingle = totalProcessed === 1;

      const makeList = (users) =>
        users.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

      if (isSingle) {
        if (report.notFound.length > 0) {
          finalMsg = `❌ @${report.notFound[0].split("@")[0]} doesn't exist on WhatsApp.`;
        } else {
          let code = Object.keys(report.results).find(
            (k) => report.results[k].length > 0,
          );
          let info = statusMap[code] || { msg: "Unknown error", icon: "❓" };

          if (code) {
            finalMsg = `${info.icon} *@${report.results[code][0].split("@")[0]} :* ${info.msg}`;
          } else {
            finalMsg = "❌ Error: API returned no status.";
          }
        }
      } else {
        if (report.results[200] && report.results[200].length > 0) {
          let removed = report.results[200];
          finalMsg += `*✅ Removed _${removed.length}_ people successfully.*\n\n\`\`\`KICKED MEMBS :\`\`\`\n${makeList(removed)}\n\n`;
        }

        if (report.notFound.length > 0) {
          finalMsg += `*❌ Non-Existent Contacts:*\n${makeList(report.notFound)}\n\n`;
        }

        let activeCodes = Object.keys(report.results).filter(
          (k) => report.results[k].length > 0 && k != 200,
        );
        activeCodes.forEach((code) => {
          let info = statusMap[code] || { msg: `Status ${code}`, icon: "⚠️" };
          let users = report.results[code];
          finalMsg += `*${info.icon} ${info.msg}:*\n${makeList(users)}\n\n`;
        });

        if (finalMsg === "")
          finalMsg = "❌ An unknown error occurred, no status codes returned.";
      }

      const processedIds =
        addedOrFailedIds.length > 0 ? addedOrFailedIds : validJidsToRemove;
      const allMentions = [
        ...processedIds,
        ...report.notFound.filter((id) => id.includes("@")),
      ];

      return msg.edit(`${finalMsg.trim()}\n\n> ⚠️ _Results may inaccurate._`, {
        mentions: allMentions,
        key,
      });
    },
  ),

  cmd(
    {
      name: "invite",
      react: "📩",
      rule: 3,
      exp: 30,
      usage: "user",
      category: "admin",
      desc: "Send a private group invitation to contacts.",
    },
    async (AnyaBotV3, msg, { args, prefix, command, botAdmin, gc_metadata }) => {
      if (!botAdmin) return msg.reply(Cg.RESPONSE.isBotAdmin);

      if (!msg.quoted && !args[0])
        return msg.reply(`_*Who are we inviting?*_ 🥺

\`\`\`Example~ :-\`\`\` _${prefix + command} @contact1, @contact2_`);

      const users = msg.quoted?.sender
        ? [msg.quoted.sender]
        : msg.mentions.length > 0
          ? msg.mentions
          : args
              .join(" ")
              .split(",")
              .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
              })
              .filter(Boolean);

      if (!users || users.length === 0)
        return msg.reply("❗No contacts found! Try mentioning their numbers.");

      const { key } = await msg.reply(Cg.RESPONSE.wait);

      let inviteCode, thumbnailBuffer;
      try {
        inviteCode = await AnyaBotV3.groupInviteCode(msg.chat);
        const thumbnailURL = await AnyaBotV3
          .profilePictureUrl(msg.chat, "image")
          .catch(() => null);
        thumbnailBuffer = thumbnailURL
          ? await func.getBuffer(thumbnailURL)
          : Buffer.alloc(0);
      } catch (e) {
        return msg.edit(
          "❌ Failed to fetch group invite code. Ensure I am admin.",
        );
      }

      let checkListJids = [];
      let notFound = [];
      let existingButUnknownStatus = [];

      for (let rawId of users) {
        try {
          let jid = await AnyaBotV3.getJid(rawId);
          checkListJids.push(jid);
        } catch (e) {
          notFound.push(rawId);
        }
      }

      if (checkListJids.length > 0) {
        try {
          const onWaResults = await AnyaBotV3.onWhatsApp(...checkListJids);
          const resultsArray = Array.isArray(onWaResults)
            ? onWaResults
            : onWaResults
              ? [onWaResults]
              : [];
          const existingJids = new Set(resultsArray.map((r) => r.jid));

          for (let jid of checkListJids) {
            if (existingJids.has(jid)) {
              existingButUnknownStatus.push(jid);
            } else {
              notFound.push(jid);
            }
          }
        } catch (e) {
          logIt.error("Bulk check error:", e);
          existingButUnknownStatus = checkListJids;
        }
      }

      let alreadyInGroup = [];
      let validJidsToInvite = [];

      const currentMemberJids = new Set(
        (gc_metadata?.participants || []).map((p) => p.phoneNumber),
      );

      for (let jid of existingButUnknownStatus) {
        if (currentMemberJids.has(jid)) {
          alreadyInGroup.push(jid);
        } else {
          validJidsToInvite.push(jid);
        }
      }

      let successList = [];
      let failedList = [];

      for (let targetJid of validJidsToInvite) {
        try {
          await AnyaBotV3.sendGroupV4Invite({
            chat: msg.chat,
            jid: targetJid,
            code: inviteCode,
            subject: gc_metadata.subject,
            desc: "Invitation to join my Whatsapp group\n\n> " + Cg.FOOTER,
            thumbnail: thumbnailBuffer,
          });

          successList.push(targetJid);
          // await delay(1000);
        } catch (e) {
          logIt.error(`Failed to invite ${targetJid}`, e);
          failedList.push(targetJid);
        }
      }

      let finalMsg = "";
      const makeList = (users) =>
        users.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

      let totalProcessed =
        notFound.length +
        successList.length +
        failedList.length +
        alreadyInGroup.length;
      let isSingle = totalProcessed === 1;

      if (isSingle) {
        if (notFound.length > 0) {
          finalMsg = `❌ @${notFound[0].split("@")[0]} doesn't exist on WhatsApp.`;
        } else if (alreadyInGroup.length > 0) {
          finalMsg = `ℹ️ @${alreadyInGroup[0].split("@")[0]} is already in this group.`;
        } else if (failedList.length > 0) {
          finalMsg = `❌ Failed to invite @${failedList[0].split("@")[0]} (Privacy/Unknown error).`;
        } else {
          finalMsg = `✅ Invitation sent to @${successList[0].split("@")[0]} successfully.`;
        }
      } else {
        if (successList.length > 0) {
          finalMsg += `*✅ Invited _${successList.length}_ people successfully.*\n\n\`\`\`INVITED :\`\`\`\n${makeList(successList)}\n\n`;
        }

        if (alreadyInGroup.length > 0) {
          finalMsg += `*ℹ️ Already in Group:*\n${makeList(alreadyInGroup)}\n\n`;
        }

        if (notFound.length > 0) {
          finalMsg += `*❌ Non-Existent Contacts:*\n${makeList(notFound)}\n\n`;
        }

        if (failedList.length > 0) {
          finalMsg += `*⚠️ Failed to Invite:*\n${makeList(failedList)}\n\n`;
        }

        if (finalMsg === "") finalMsg = "❌ No actions performed.";
      }

      const allMentions = [
        ...successList,
        ...failedList,
        ...alreadyInGroup,
        ...notFound.filter((id) => id.includes("@")),
      ];

      return msg.edit(finalMsg.trim(), {
        mentions: allMentions,
        key,
      });
    },
  ),

  cmd(
    {
      name: "promote",
      react: "🌟",
      rule: 3,
      exp: 30,
      usage: "user",
      category: "admin",
      desc: "Promote members to admin status.",
    },
    async (AnyaBotV3, msg, { args, prefix, command, botAdmin, gc_metadata }) => {
      if (!botAdmin) return msg.reply(Cg.RESPONSE.isBotAdmin);

      if (!msg.quoted && !args[0])
        return msg.reply(`_*Who are we promoting?*_ 👑

\`\`\`Example~ :-\`\`\` _${prefix + command} @contact1, @contact2 ..._`);

      const users = msg.quoted?.sender
        ? [msg.quoted.sender]
        : msg.mentions.length > 0
          ? msg.mentions
          : args
              .join(" ")
              .split(",")
              .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
              })
              .filter(Boolean);

      if (!users || users.length === 0)
        return msg.reply("❗No contacts found! Try mentioning their numbers.");

      const { key } = await msg.reply(Cg.RESPONSE.wait);

      let processedUsers = [];
      let notFoundOnWa = [];

      for (let rawId of users) {
        try {
          let jid = await AnyaBotV3.getJid(rawId);
          let lid = await AnyaBotV3.getLid(rawId);

          processedUsers.push({ jid, lid });
        } catch (e) {
          notFoundOnWa.push(rawId);
        }
      }

      let validWaUsers = [];

      if (processedUsers.length > 0) {
        try {
          const checkListJids = processedUsers.map((u) => u.jid);
          const onWaResults = await AnyaBotV3.onWhatsApp(...checkListJids);
          const resultsArray = Array.isArray(onWaResults)
            ? onWaResults
            : onWaResults
              ? [onWaResults]
              : [];
          const existingJids = new Set(resultsArray.map((r) => r.jid));

          for (let userObj of processedUsers) {
            if (existingJids.has(userObj.jid)) {
              validWaUsers.push(userObj);
            } else {
              notFoundOnWa.push(userObj.jid);
            }
          }
        } catch (e) {
          logIt.error("Bulk check error:", e);
          validWaUsers = processedUsers;
        }
      }

      let lidsToPromote = [];
      let notInGroup = [];
      let alreadyAdmin = [];

      const participantMap = new Map();
      (gc_metadata?.participants || []).forEach((p) => {
        participantMap.set(p.id, p);
      });

      for (let userObj of validWaUsers) {
        const participant = participantMap.get(userObj.lid) || participantMap.get(userObj.jid);

        if (!participant) {
          notInGroup.push(userObj.lid || userObj.jid);
        } else if (participant.admin) {
          alreadyAdmin.push(userObj.lid || userObj.jid);
        } else {
          lidsToPromote.push(userObj.lid || userObj.jid);
        }
      }

      let successList = [];
      let unexpectedErrorList = [];
      let responseArray = [];
      let sendEmail = false;

      if (lidsToPromote.length > 0) {
        responseArray = await AnyaBotV3.groupParticipantsUpdate(
          msg.chat,
          lidsToPromote,
          "promote",
        );

        for (let item of responseArray) {
          if (item.status === "200") {
            successList.push(item.jid);
          } else {
            unexpectedErrorList.push(item.jid);
            sendEmail = true;
          }
        }
      }

      if (sendEmail) {
        await new GoogleEmailSender(true)
          .subject(`⚠️ Error in Promote Command`)
          .html(
            `
<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #fff; border-radius: 8px; border: 1px solid #e0e0e0;">
    <div style="background-color: #7b1fa2; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #fff;">⚠️ PROMOTE ERROR</h1>
      <p style="margin: 5px 0 0; color: #e1bee7;">Non-200 status code detected</p>
    </div>
    <div style="padding: 20px;">
      <h3 style="margin-top: 0; color: #333;">📦 Response Payload</h3>
      <div style="background-color: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 6px; overflow-x: auto;">
        <pre style="margin: 0;">${JSON.stringify(responseArray, null, 2)}</pre>
      </div>
    </div>
    <div style="background-color: #f8f9fa; padding: 15px; text-align: center;">
       <p style="margin: 0; font-size: 11px; color: #999;">${os.platform() || "Unknown platform"} • v${Cg.VERSION}</p>
    </div>
  </div>
</body>
</html>`,
          )
          .send();
      }

      let finalMsg = "";
      const makeList = (users) =>
        users.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

      let totalProcessed =
        notFoundOnWa.length +
        notInGroup.length +
        alreadyAdmin.length +
        successList.length +
        unexpectedErrorList.length;
      let isSingle = totalProcessed === 1;

      if (isSingle) {
        if (notFoundOnWa.length > 0) {
          finalMsg = `❌ @${notFoundOnWa[0].split("@")[0]} doesn't exist on WhatsApp.`;
        } else if (notInGroup.length > 0) {
          finalMsg = `❌ @${notInGroup[0].split("@")[0]} is not in this group.`;
        } else if (alreadyAdmin.length > 0) {
          finalMsg = `ℹ️ @${alreadyAdmin[0].split("@")[0]} is already an admin.`;
        } else if (unexpectedErrorList.length > 0) {
          finalMsg = `❌ Failed to promote @${unexpectedErrorList[0].split("@")[0]} (Error reported).`;
        } else {
          finalMsg = `✅ @${successList[0].split("@")[0]} is now an Admin.`;
        }
      } else {
        if (successList.length > 0) {
          finalMsg += `*✅ Promoted _${successList.length}_ people successfully.*\n\n\`\`\`NEW ADMINS :\`\`\`\n${makeList(successList)}\n\n`;
        }

        if (alreadyAdmin.length > 0) {
          finalMsg += `*ℹ️ Already Admin:*\n${makeList(alreadyAdmin)}\n\n`;
        }

        if (notInGroup.length > 0) {
          finalMsg += `*❌ Not In Group:*\n${makeList(notInGroup)}\n\n`;
        }

        if (notFoundOnWa.length > 0) {
          finalMsg += `*❌ Non-Existent Contacts:*\n${makeList(notFoundOnWa)}\n\n`;
        }

        if (unexpectedErrorList.length > 0) {
          finalMsg += `*❌ Promotion Failed:*\n${makeList(unexpectedErrorList)}\n\n`;
        }

        if (finalMsg === "") finalMsg = "❌ No actions performed.";
      }

      const allMentions = [
        ...successList,
        ...alreadyAdmin,
        ...notInGroup,
        ...unexpectedErrorList,
        ...notFoundOnWa.filter((id) => id.includes("@")),
      ];

      return msg.edit(finalMsg.trim(), {
        mentions: allMentions,
        key,
      });
    },
  ),

  cmd(
    {
      name: "demote",
      react: "📉",
      rule: 3,
      exp: 30,
      usage: "user",
      category: "admin",
      desc: "Demote admins to member status.",
    },
    async (AnyaBotV3, msg, { args, prefix, command, botAdmin, gc_metadata }) => {
      if (!botAdmin) return msg.reply(Cg.RESPONSE.isBotAdmin);

      if (!msg.quoted && !args[0])
        return msg.reply(`_*Who are we demoting?*_ 📉

\`\`\`Example~ :-\`\`\` _${prefix + command} @contact1, @contact2 ..._`);

      const users = msg.quoted?.sender
        ? [msg.quoted.sender]
        : msg.mentions.length > 0
          ? msg.mentions
          : args
              .join(" ")
              .split(",")
              .map((v) => {
                const num = v.replace(/[^0-9]/g, "").trim();
                if (num.length === 0) return null;
                return num.length < 13 ? num + "@s.whatsapp.net" : num + "@lid";
              })
              .filter(Boolean);

      if (!users || users.length === 0)
        return msg.reply("❗No contacts found! Try mentioning their numbers.");

      const { key } = await msg.reply(Cg.RESPONSE.wait);

      const STATUS_CODES = {
        200: { msg: "Demoted successfully.", icon: "✅" },
        406: { msg: "Can't demote (Group Creator).", icon: "👑" },
      };

      let processedUsers = [];
      let notFoundOnWa = [];

      for (let rawId of users) {
        try {
          let jid = await AnyaBotV3.getJid(rawId);
          let lid = await AnyaBotV3.getLid(rawId);
          processedUsers.push({ jid, lid });
        } catch (e) {
          notFoundOnWa.push(rawId);
        }
      }

      let validWaUsers = [];
      if (processedUsers.length > 0) {
        try {
          const checkListJids = processedUsers.map((u) => u.jid);
          const onWaResults = await AnyaBotV3.onWhatsApp(...checkListJids);
          const resultsArray = Array.isArray(onWaResults)
            ? onWaResults
            : onWaResults
              ? [onWaResults]
              : [];
          const existingJids = new Set(resultsArray.map((r) => r.jid));

          for (let userObj of processedUsers) {
            if (existingJids.has(userObj.jid)) {
              validWaUsers.push(userObj);
            } else {
              notFoundOnWa.push(userObj.jid);
            }
          }
        } catch (e) {
          logIt.error("Bulk check error:", e);
          validWaUsers = processedUsers;
        }
      }

      let lidsToDemote = [];
      let notInGroup = [];
      let alreadyMember = [];

      const participantMap = new Map();
      (gc_metadata?.participants || []).forEach((p) => {
        participantMap.set(p.id, p);
      });

      for (let userObj of validWaUsers) {
        const participant = participantMap.get(userObj.lid) || participantMap.get(userObj.jid);

        if (!participant) {
          notInGroup.push(userObj.lid || userObj.jid);
        } else if (!participant.admin) {
          alreadyMember.push(userObj.lid || userObj.jid);
        } else {
          lidsToDemote.push(userObj.lid || userObj.jid);
        }
      }

      let report = { results: {}, unknown: [] };
      Object.keys(STATUS_CODES).forEach((k) => (report.results[k] = []));

      let responseArray = [];
      let sendEmail = false;

      if (lidsToDemote.length > 0) {
        responseArray = await AnyaBotV3.groupParticipantsUpdate(
          msg.chat,
          lidsToDemote,
          "demote",
        );

        for (let item of responseArray) {
          let s = item.status;
          let u = item.jid;

          if (STATUS_CODES[s]) {
            report.results[s].push(u);
          } else {
            report.unknown.push(u);
            sendEmail = true;
          }
        }
      }

      if (sendEmail) {
        await new GoogleEmailSender(true)
          .subject(`⚠️ Error in Demote Command`)
          .html(
            `
<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #fff; border-radius: 8px; border: 1px solid #e0e0e0;">
    <div style="background-color: #d32f2f; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #fff;">⚠️ DEMOTE ERROR</h1>
      <p style="margin: 5px 0 0; color: #ffcdd2;">Non-200 status code detected</p>
    </div>
    <div style="padding: 20px;">
      <h3 style="margin-top: 0; color: #333;">📦 Response Payload</h3>
      <div style="background-color: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 6px; overflow-x: auto;">
        <pre style="margin: 0;">${JSON.stringify(responseArray, null, 2)}</pre>
      </div>
    </div>
    <div style="background-color: #f8f9fa; padding: 15px; text-align: center;">
       <p style="margin: 0; font-size: 11px; color: #999;">${os.platform() || "Unknown platform"} • v${Cg.VERSION}</p>
    </div>
  </div>
</body>
</html>`,
          )
          .send();
      }

      let finalMsg = "";
      const makeList = (users) =>
        users.map((u, i) => `${i + 1}. @${u.split("@")[0]}`).join("\n");

      let successCount = report.results[200] ? report.results[200].length : 0;
      let totalProcessed =
        notFoundOnWa.length +
        notInGroup.length +
        alreadyMember.length +
        successCount +
        (report.results[406]?.length || 0) +
        report.unknown.length;

      let isSingle = totalProcessed === 1;

      if (isSingle) {
        if (notFoundOnWa.length > 0) {
          finalMsg = `❌ @${notFoundOnWa[0].split("@")[0]} doesn't exist on WhatsApp.`;
        } else if (notInGroup.length > 0) {
          finalMsg = `❌ @${notInGroup[0].split("@")[0]} is not in this group.`;
        } else if (alreadyMember.length > 0) {
          finalMsg = `ℹ️ @${alreadyMember[0].split("@")[0]} is already a member (not admin).`;
        } else {
          let code = Object.keys(report.results).find(
            (k) => report.results[k].length > 0,
          );

          if (code) {
            let info = STATUS_CODES[code];
            finalMsg = `${info.icon} @${report.results[code][0].split("@")[0]} : ${info.msg}`;
          } else if (report.unknown.length > 0) {
            finalMsg = `❌ Failed to demote @${report.unknown[0].split("@")[0]} (Error reported).`;
          } else {
            finalMsg = `❌ Unknown state.`;
          }
        }
      } else {
        if (report.results[200] && report.results[200].length > 0) {
          let list = report.results[200];
          finalMsg += `*✅ Demoted _${list.length}_ people successfully.*\n\n\`\`\`ADMIN --> MEMS :\`\`\`\n${makeList(list)}\n\n`;
        }

        if (alreadyMember.length > 0) {
          finalMsg += `*ℹ️ Already Member (Not Admin):*\n${makeList(alreadyMember)}\n\n`;
        }

        Object.keys(report.results).forEach((code) => {
          if (code == 200) return;
          let list = report.results[code];
          if (list.length > 0) {
            let info = STATUS_CODES[code];
            finalMsg += `*${info.icon} ${info.msg}:*\n${makeList(list)}\n\n`;
          }
        });

        if (notInGroup.length > 0)
          finalMsg += `*❌ Not In Group:*\n${makeList(notInGroup)}\n\n`;
        if (notFoundOnWa.length > 0)
          finalMsg += `*❌ Non-Existent Contacts:*\n${makeList(notFoundOnWa)}\n\n`;
        if (report.unknown.length > 0)
          finalMsg += `*❌ Demotion Failed (Error):*\n${makeList(report.unknown)}\n\n`;

        if (finalMsg === "") finalMsg = "❌ No actions performed.";
      }

      const allMentions = [
        ...Object.values(report.results).flat(),
        ...report.unknown,
        ...alreadyMember,
        ...notInGroup,
        ...notFoundOnWa.filter((id) => id.includes("@")),
      ];

      return msg.edit(finalMsg.trim(), {
        mentions: allMentions,
        key,
      });
    },
  ),

cmd(
  {
    name: "gclink",
    alias: ["linkgc", "gcinvite", "gcurl"],
    react: "🔗",
    rule: 3,
    exp: 10,
    category: "admin",
    desc: "Get group invite url with the invitation Qr.",
  },
  async (AnyaBotV3, msg, { gc_metadata }) => {
const inviteCode = await AnyaBotV3.groupInviteCode(msg.chat);
const inviteLink = `https://chat.whatsapp.com/${inviteCode}?mode=gi_t`
const qrBuffer = await QRCode.toBuffer(inviteLink, {
  type: "png",
  width: 4096
});
return {
executed: true,
metadata: await msg.reply({ caption: `
*🌱 Name :* ${gc_metadata.subject}

*👥 Size :* _${gc_metadata.size} participates_

\`\`\`🔗: ${inviteLink}.\`\`\`

> ${Cg.FOOTER}`.trim(), image: qrBuffer })
}
  }
  ),
    
cmd(
  {
    name: "agcreq",
    alias: ["autogcreq", "areqgc"],
    react: "🤖",
    usage: "options",
    exp: 30,
    rule: 3,
    category: "admin",
    desc: "Automatically accept or reject group join requests based on criteria.",
  },
  async (AnyaBotV3, msg, { args, prefix, command, group }) => {
    const input = args[0] ? args[0].toLowerCase() : "";
    const currentMode = group.autoApproveGcRequest;

    if (/^(off)$/.test(input)) {
      if (!currentMode) {
        return {
          executed: false,
          metadata: await msg.reply("Auto GC request handling is already disabled."),
        };
      }

      await global.db.delete({
        category: "GROUP.WA",
        id: msg.chatNum,
        key: "autoApproveGcRequest",
      });

      return {
        executed: true,
        metadata: await msg.reply(
          `${Cg.RESPONSE.success}\n\n> Auto GC request handling disabled. Requests will require manual approval.`
        ),
      };
    }

    let mode = "";
    let successMsg = "";

    if (/^(on)$/.test(input)) {
      if (currentMode) {
        return {
          executed: false,
          metadata: await msg.reply(Cg.WA_THEME_EMOJI + `Auto GC request handling is already enabled and set to *${currentMode}*.`),
        };
      }
      mode = "approve";
      successMsg = "> Auto GC request handling enabled. All requests will be automatically approved.";
    } else if (/^(approve|accept)$/.test(input)) {
      mode = "approve";
      successMsg = "> Auto GC request handling enabled. All requests will be automatically approved.";
    } else if (/^(reject|deny|revoke|cancel)$/.test(input)) {
      mode = "reject";
      successMsg = "> Auto GC request handling set to auto reject. All requests will be automatically rejected.";
    } else if (/^(notify)$/.test(input)) {
      mode = "notify";
      successMsg = "> Auto GC request handling set to notify only. You will receive notifications for new join requests but they won't be automatically approved or rejected.";
    } else {
      return {
        executed: false,
        metadata: await msg.reply(`\`❗Invalid option. Usage:\`

\`\`\`1️⃣ ON\`\`\`
> _Enable auto handling (defaults to approve if currently disabled)._

\`\`\`2️⃣ APPROVE | ACCEPT\`\`\`
> _Force set to auto approve requests._

\`\`\`3️⃣ OFF\`\`\`
> _Disable auto handling._

\`\`\`4️⃣ REJECT\`\`\`
> _Set to auto reject requests._

\`\`\`5️⃣ NOTIFY\`\`\`
> _Set to notify only (no auto approval or rejection)._

> _qa3#22_`),
      };
    }

    if (currentMode === mode) {
      return {
        executed: false,
        metadata: await msg.reply(`Auto GC request handling is already set to ${mode}.`),
      };
    }

    await global.db.create({
      category: "GROUP.WA",
      id: msg.chatNum,
      data: { autoApproveGcRequest: mode },
    });

    return {
      executed: true,
      metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n${successMsg}`),
    };
  }
),

cmd(
  {
    name: "gcreq",
    alias: ["requestgc", "gcrequest", "reqgc"],
    react: "🛐",
    usage: "options",
    exp: 30,
    rule: 3,
    category: "admin",
    desc: "Get group join request details and interactions.",
  },
  async (AnyaBotV3, msg, { args, prefix, command }) => {
    
    if (args[0] === "--acceptall") {
      const data = await AnyaBotV3.groupRequestParticipantsList(msg.chat);
      if (!data.length) {
        return {
          executed: true,
          metadata: await msg.reply("There are no pending join requests anymore."),
        };
      }
      
      const { key } = await msg.reply(Cg.RESPONSE.wait);
      const approving = await AnyaBotV3.groupRequestParticipantsUpdate(msg.chat, data.map(v => v.jid), "approve");

      const message = [];
      let sendEmail = false; 

      const STATUS = {
        409: { msg: "Already added.", icon: "✅" },
        200: { msg: "Approved successfully.", icon: "✅" },
      };

      for (let i of approving) {
        let f = STATUS[i.status];
        
        if (!f) {
            f = { msg: "Unknown status (Reported to Dev)", icon: "❓" };
            sendEmail = true;
        }
        
        message.push(`*${f.icon} @${i.jid.split("@")[0]} :* ${f.msg}`);
      }

      if (sendEmail) await sendEmailToDev(approving);

      return {
        executed: true,
        metadata: await msg.edit(message.join("\n\n"), { key, mentions: data.map(v => v.jid) }),
      };
    
    } else if (args[0] === "--rejectall") {
      const data = await AnyaBotV3.groupRequestParticipantsList(msg.chat);
      if (!data.length) {
        return {
          executed: true,
          metadata: await msg.reply("There are no pending join requests anymore."),
        };
      }
      
      const { key } = await msg.reply(Cg.RESPONSE.wait);
      const rejecting = await AnyaBotV3.groupRequestParticipantsUpdate(msg.chat, data.map(v => v.jid), "reject");

      const message = [];
      let sendEmail = false; 

      const STATUS = {
        404: { msg: "Request doesn't exist anymore.", icon: "❌" },
        200: { msg: "Rejected successfully.", icon: "✅" },
      };

      for (let i of rejecting) {
        let f = STATUS[i.status];

        if (!f) {
            f = { msg: "Unknown status (Reported to Dev)", icon: "❓" };
            sendEmail = true;
        }

        message.push(`*${f.icon} @${i.jid.split("@")[0]} :* ${f.msg}`);
      }

      if (sendEmail) await sendEmailToDev(rejecting);

      return {
        executed: true,
        metadata: await msg.edit(message.join("\n\n"), { key, mentions: data.map(v => v.jid) }),
      };

    } else if (args[0] === "--accept") {
      const data = await AnyaBotV3.groupRequestParticipantsList(msg.chat);
      if (!data.length) {
        return {
          executed: true,
          metadata: await msg.reply("There are no pending join requests anymore."),
        };
      }
      
      const id = args[1];

      if (!data.map(v => v.jid).includes(id)) return {
        executed: false,
        metadata: await msg.reply("❌ User doesn't exist in the request list."),
      };

      const approving = await AnyaBotV3.groupRequestParticipantsUpdate(msg.chat, [id], "approve");

      const message = [];
      let sendEmail = false; 

      const STATUS = {
        409: { msg: "Already added.", icon: "✅" },
        200: { msg: "Approved successfully.", icon: "✅" },
      };

      for (let i of approving) {
        let f = STATUS[i.status];

        if (!f) {
            f = { msg: "Unknown status (Reported to Dev)", icon: "❓" };
            sendEmail = true;
        }

        message.push(`*${f.icon} @${i.jid.split("@")[0]} :* ${f.msg}`);
      }

      if (sendEmail) await sendEmailToDev(approving);

      return {
        executed: true,
        metadata: await msg.reply(message.join("\n\n"), { mentions: data.map(v => v.jid) }),
      };

    } else if (args[0] === "--reject") {
      const data = await AnyaBotV3.groupRequestParticipantsList(msg.chat);
      if (!data.length) {
        return {
          executed: true,
          metadata: await msg.reply("There are no pending join requests anymore."),
        };
      }
      
      const id = args[1];

      if (!data.map(v => v.jid).includes(id)) return {
        executed: false,
        metadata: await msg.reply("❌ User doesn't exist in the request list."),
      };

      const rejecting = await AnyaBotV3.groupRequestParticipantsUpdate(msg.chat, [id], "reject");

      const message = [];
      let sendEmail = false; 

      const STATUS = {
        404: { msg: "Request doesn't exist anymore.", icon: "❌" },
        200: { msg: "Rejected successfully.", icon: "✅" },
      };

      for (let i of rejecting) {
        let f = STATUS[i.status];
        
        if (!f) {
            f = { msg: "Unknown status (Reported to Dev)", icon: "❓" };
            sendEmail = true;
        }

        message.push(`*${f.icon} @${i.jid.split("@")[0]} :* ${f.msg}`);
      }

      if (sendEmail) await sendEmailToDev(rejecting);

      return {
        executed: true,
        metadata: await msg.reply(message.join("\n\n"), { mentions: data.map(v => v.jid) }),
      };
    }

    const data = await AnyaBotV3.groupRequestParticipantsList(msg.chat);

    if (!data.length) {
      return {
        executed: true,
        metadata: await msg.reply("There are no pending join requests."),
      };
    } 
    else if (data.length === 1) {
      const r = data[0];
      return {
        executed: true,
        metadata: await msg.reply(`Only _@${r.jid.split("@")[0]}_ has requested to join this group via _*${r.request_method.replaceAll("_", " ")}*_ on _\`${func.parseTimestamp(r.request_time).fullLong}\`_.

👉🏻Reply _*1 or accept*_ to this message to _accept_ the request.

👉🏻Reply _*2 or reject*_ to this message to _reject_ the request.

> _qa3#09_
`, { mentions: [r.jid] }),
      };
    } 
    else {
      const list = [];
      list.push(`> _Reply with the number corresponding to the user:_
\`\`\`1️⃣ ACCEPTALL :\`\`\` _To accept all requests._

\`\`\`2️⃣ REJECTALL :\`\`\` _To reject all requests._
`);
      
      let count = 1;
      for (let i of data) {
        list.push(`👤 @${i.jid.split("@")[0]}
📆 *At:* _${func.parseTimestamp(i.request_time).dateNtimeStr}_
> _Method: ${i.request_method.replaceAll("_", " ")}_
\`\`\`${count}.1 :\`\`\` Accept this request.
\`\`\`${count}.2 :\`\`\` Reject this request.`);
        
        count++; 
      }

      return {
        executed: true,
        metadata: await msg.reply(list.join("\n\n\n") + "\n\n\n> _qa3#10_", { mentions: data.map(v => v.jid) }),
      };
    }
    
    async function sendEmailToDev(responseArray) {
    
    await new GoogleEmailSender(true)
          .subject(`⚠️ Error in Group Request Command`)
          .html(
            `
<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #fff; border-radius: 8px; border: 1px solid #e0e0e0;">
    <div style="background-color: #7b1fa2; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #fff;">⚠️ GROUP REQUEST ERROR</h1>
      <p style="margin: 5px 0 0; color: #e1bee7;">Unknown status code detected</p>
    </div>
    <div style="padding: 20px;">
      <h3 style="margin-top: 0; color: #333;">📦 Response Payload</h3>
      <div style="background-color: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 6px; overflow-x: auto;">
        <pre style="margin: 0;">${JSON.stringify(responseArray, null, 2)}</pre>
      </div>
    </div>
    <div style="background-color: #f8f9fa; padding: 15px; text-align: center;">
       <p style="margin: 0; font-size: 11px; color: #999;">${os.platform() || "Unknown platform"} • v${Cg.VERSION}</p>
    </div>
  </div>
</body>
</html>`,
          )
          .send();
          
    }
  }
),

cmd(
  {
    name: "gcpfp",
    alias: ["pfpgc", "gcpp", "ppgc"],
    react: "✨",
    usage: "image|sticker",
    rule: 3,
    exp: 50,
    category: "admin",
    desc: "Put desired images and stickers as group profile picture.",
  },
  async (AnyaBotV3, msg, { args, prefix, command }) => {
    const urlRegex = /(https?:\/\/[^\s]+)/;
    const quoted = msg.quoted || msg;
    const mime = (quoted.msg || quoted).mimetype || "";
    const text = args.join(" ");
    const isMedia = /image|sticker/.test(mime);
    const isUrl = urlRegex.test(text);

    if (isMedia || isUrl) {
      const { key } = await msg.reply(Cg.RESPONSE.wait);
      let buffer;

      try {
        if (isUrl) {
          const url = text.match(urlRegex)[0];
          const response = await fetch(url);

          if (!response.ok) {
             throw new Error(`Failed to fetch URL: ${response.statusText}`);
          }

          const contentType = response.headers.get('content-type');

          if (!contentType || !contentType.includes('image')) {
            return {
              executed: false,
              metadata: await msg.edit(`*❌ Unexpected media found from the Url:* \`\`\`${contentType || 'Unknown'}\`\`\``, { key })
            };
          }

          const arrayBuffer = await response.arrayBuffer();
          buffer = Buffer.from(arrayBuffer);

        } else {
          buffer = await quoted.download();
        }

        await AnyaBotV3.updateProfilePicture(msg.chat, buffer);

        return {
          executed: true,
          metadata: await msg.edit(Cg.RESPONSE.success, { key })
        };

      } catch (error) {
        logIt.error(error);
        return {
          executed: false,
          metadata: await msg.edit(`*❌ Failed to update profile picture.* Error: ${error.message}`, { key })
        };
      }
    } else if (/--(r|remove)/i.test(text)) {
      const { key } = await msg.reply(Cg.RESPONSE.wait);
      
      try {
        const currentPfp = await AnyaBotV3.profilePictureUrl(msg.chat/*, 'image'*/).catch(() => null);
        
        if (!currentPfp) {
          return {
            executed: false,
            metadata: await msg.edit("*❌ The group doesn't have a profile picture to remove.*", { key })
          };
        }

        await AnyaBotV3.removeProfilePicture(msg.chat);

        return {
          executed: true,
          metadata: await msg.edit(Cg.RESPONSE.success, { key })
        };
      } catch (error) {
        logIt.error(error);
        return {
          executed: false,
          metadata: await msg.edit(`*❌ Failed to remove profile picture.* Error: ${error.message}`, { key })
        };
      }
    } else {
      return {
          executed: false,
          metadata: await msg.reply(`*❗ Please reply to an image/sticker or provide an image URL.*\n\n\`Options:\`\n\n\`\`\`--R\`\`\`\n> Remove the group's profile picture.`)
      };
    }
  }
),
  
cmd(
  {
    name: "antilink",
    react: "🔗",
    rule: 3,
    usage: "options",
    category: "admin",
    exp: 50,
    desc: "Stop members sending links in the group chat.",
  },
  async (AnyaBotV3, msg, { args, bot, group }) => {
    const rawArg = args[0]?.toLowerCase() || "";
    const option = rawArg.replace(/^[\s-]+/, "");
    const specificModes = ["warn", "kick", "delete"];
    const enabledState = deactiveOptions.includes(option) ? false : (activeOptions.includes(option) || specificModes.includes(option) ? true : Boolean(group?.antilink));
    msg = wrapSecbotAdminReply(msg, bot, "AntiLink", () => enabledState);

    if (deactiveOptions.includes(option)) {
      if (!group.antilink) {
        return {
        executed: false,
        metadata: await msg.reply("Already Off!", { style: "monospace" }),
        }
      }
      await global.db.delete({
        id: msg.chatNum,
        key: "antilink",
        category: "GROUP.WA",
      });
      return {
        executed: true,
        metadata: await msg.reply(Cg.RESPONSE.success),
        }
    }

    if (activeOptions.includes(option) || specificModes.includes(option)) {
      
      const newMode = activeOptions.includes(option) ? "warn" : option;

      if (group.antilink === newMode) {
        return {
        executed: false,
        metadata: await msg.reply(`Already set as : '${newMode.toUpperCase()}'`, {
          style: "monospace",
        }),
        }
      }

      const isUpdate = !!group.antilink;

      await global.db.create({
        data: {
          id: msg.chatNum,
          antilink: newMode,
        },
        category: "GROUP.WA",
      });

      if (isUpdate) {
        return {
        executed: true,
        metadata: await msg.reply(
          `${Cg.RESPONSE.success}\n\n> *✨ New Mode :* ${newMode.toUpperCase()}`
        ),
        }
      } else {
        return {
        executed: true,
        metadata: await msg.reply(Cg.RESPONSE.success),
        }
      }
    }

    return {
        executed: false,
        metadata: await msg.reply(`\`\`\`OPTIONS :\`\`\`

\`\`\`1️⃣ ON / --WARN :\`\`\`
> Warns a user if they send a link. (Max ${Cg.MAX_WARNS} warns).

\`\`\`2️⃣ OFF :\`\`\`
> Allows everyone to send links.

\`\`\`3️⃣ --KICK :\`\`\`
> Immediately kick the member if they send a link.

\`\`\`4️⃣ --DELETE :\`\`\`
> Only delete the link message without removing the member.

> _qa3#11_`),
}
  }
),

cmd(
  {
    name: "antinsfw",
    alias: ["antiporn"],
    react: "🔗",
    rule: 3,
    pro: true,
    exp: 80,
    usage: "options",
    category: "admin",
    desc: "Stop members sending hentai/porn/NSFW videos/GIFs/images/stickers in the group chat.",
  },
  async (AnyaBotV3, msg, { args, bot, group }) => {
    const rawArg = args[0]?.toLowerCase() || "";
    const option = rawArg.replace(/^[\s-]+/, "");
    const specificModes = ["warn", "kick", "delete"];
    const enabledState = deactiveOptions.includes(option) ? false : (activeOptions.includes(option) || specificModes.includes(option) ? true : Boolean(group?.antiNsfw));
    msg = wrapSecbotAdminReply(msg, bot, "AntiNSFW", () => enabledState);

    if (deactiveOptions.includes(option)) {
      if (!group.antiNsfw) {
        return {
        executed: false,
        metadata: await msg.reply("Already Off!", { style: "monospace" }),
        }
      }
      await global.db.delete({
        id: msg.chatNum,
        key: "antiNsfw",
        category: "GROUP.WA",
      });
      return {
        executed: true,
        metadata: await msg.reply(Cg.RESPONSE.success),
        }
    }

    if (activeOptions.includes(option) || specificModes.includes(option)) {
      
      const newMode = activeOptions.includes(option) ? "warn" : option;

      if (group.antiNsfw === newMode) {
        return {
        executed: false,
        metadata: await msg.reply(`Already set as : '${newMode.toUpperCase()}'`, {
          style: "monospace",
        }),
        }
      }

      const isUpdate = !!group.antiNsfw;

      await global.db.create({
        data: {
          id: msg.chatNum,
          antiNsfw: newMode,
        },
        category: "GROUP.WA",
      });

      if (isUpdate) {
        return {
        executed: true,
        metadata: await msg.reply(
          `${Cg.RESPONSE.success}\n\n> *✨ New Mode :* ${newMode.toUpperCase()}`
        ),
        }
      } else {
        return {
        executed: true,
        metadata: await msg.reply(Cg.RESPONSE.success),
        }
      }
    }

    return {
        executed: false,
        metadata: await msg.reply(`\`\`\`OPTIONS :\`\`\`

\`\`\`1️⃣ ON / --WARN :\`\`\`
> Warns a user if they send a nsfw/adult media. (Max ${Cg.MAX_WARNS} warns).

\`\`\`2️⃣ OFF :\`\`\`
> Don't stop anyone sending nsfw/adult medias.

\`\`\`3️⃣ --KICK :\`\`\`
> Immediately kick the member if they send a nsfw/adult media.

\`\`\`4️⃣ --DELETE :\`\`\`
> Only delete the nsfw/adult media message without removing the member.

> _qa3#12_`),
}
  }
),

  cmd(
    {
      name: "tagall",
      alias: ["tall"],
      react: "👥",
      rule: 2,
      exp: 30,
      usage: "text|media",
      category: "admin",
      desc: "Tag every single admin and member of any group. (Text/Audio/Video/Image/Document/Sticker Supported)",
    },
    async (AnyaBotV3, msg, { args, gc_metadata }) => {
      const check = cooldownForSpecificCommands(msg.sender, "tag");
      if (check?.cooldown)
        return msg.reply(`_*Tag Cooldown! 🧊*_

Limit reached _(5 tags in 2 minutes)_.
Try again after _*${check.time}*_.`);

      const text = args.join(" ");
      let param = {};
      let quotedReplyMsg = msg;
      let message = msg.quoted
        ? msg.quoted.text || (args[0] ? text : null)
        : args[0]
          ? text
          : null;

      const quoted = msg.quoted || msg;

      if (/image|video|audio|sticker|document/.test(quoted.type)) {
        const media = await quoted.download();

        if (/image/.test(quoted.type)) {
          param.hasCaption = true;
          param.image = media;
        } else if (/video/.test(quoted.type)) {
          param.hasCaption = true;
          param.video = media;
        } else if (/audio/.test(quoted.type)) {
          param.hasCaption = true;
          param.document = media;
          param.fileName = (quoted.id || "audio") + ".mp3";
          param.mimetype = quoted.mime;
        } else if (/sticker/.test(quoted.type)) {
          quotedReplyMsg = await msg.reply({
            sticker: media,
            quoted: quotedReplyMsg,
          });
          if (!message) message = "_(Quoted Sticker)_";
        } else if (/document/.test(quoted.type)) {
          param.hasCaption = true;
          param.document = media;
          param.fileName = quoted.msg.fileName || "document";
          param.mimetype = quoted.mime;
        }
      }

      const admins = gc_metadata.participants.filter((p) => p.admin !== null);
      const members = gc_metadata.participants.filter((p) => p.admin === null);

      let msgParts = [];

      msgParts.push(`\`\`\`⟮ GROUP ${Cg.WA_THEME_EMOJI} TAGALL ⟯\`\`\``);

      if (message) {
        msgParts.push(`\`\`\`🎃 Message :\`\`\` ${message}`);
      }

      if (admins.length > 0) {
        const adminText = admins
          .map((a, i) => `${i + 1}. @${a.id.split("@")[0]}`)
          .join("\n");
        msgParts.push(
          `\`\`\`👑 ${admins.length > 1 ? "Admins" : "Admin"} :\`\`\`\n${adminText}`,
        );
      }

      if (members.length > 0) {
        const memberText = members
          .map((m, i) => `${i + 1}. @${m.id.split("@")[0]}`)
          .join("\n");
        msgParts.push(
          `\`\`\`👤 ${members.length > 1 ? "Members" : "Member"} :\`\`\`\n${memberText}`,
        );
      } else {
        msgParts.push(`> ${Cg.FOOTER}`);
      }

      const finalCaption = msgParts.join("\n\n");
      const mentions = gc_metadata.participants.map((v) => v.id);

      await msg.reply({
        ...(param.hasCaption
          ? { ...param, caption: finalCaption, mentions }
          : { text: finalCaption, mentions }),
        quoted: quotedReplyMsg,
      });
    },
  ),

  cmd(
    {
      name: "hidetag",
      alias: ["tag", "htag", "htall"],
      react: "👥",
      rule: 2,
      exp: 30,
      usage: "text",
      category: "admin",
      desc: "Tag every single admin and member of any group. With/without any text!",
    },
    async (AnyaBotV3, msg, { args, gc_metadata }) => {
      const check = cooldownForSpecificCommands(msg.sender, "tag");
      if (check?.cooldown)
        return msg.reply(`_*Tag Cooldown! 🧊*_

Limit reached _(5 tags in 2 minutes)_.
Try again after _*${check.time}*_.`);
      const text = args.join(" ");
      const message = msg.quoted
        ? msg.quoted.text
          ? msg.quoted.text
          : args[0]
            ? text
            : "‎ "
        : args[0]
          ? text
          : "‎ ";
      //const metadata = AnyaBotV3.chats[msg.chat];
      msg.reply(message, {
        mentions: gc_metadata.participants.map((v) => v.id),
      });
    },
  ),
  
cmd(
    {
        name: "group",
        react: "👥",
        rule: 3,
        exp: 50,
        usage: "options",
        category: "admin",
        desc: "Open, close, or temporarily toggle the group for members.",
    },
    async (AnyaBotV3, msg, ctx) => {
        const args = ctx.args || msg.body.split(" ").slice(1);
        const action = args[0] ? args[0].replace(/^--?/, '').toLowerCase() : "";
        const timeArg = args[1] ? args[1].toLowerCase() : null;
        const ifDisable = "> ℹ️ Type *" + ctx.prefix + ctx.command + " --cancel* fo cancel the order.";

        const parseTimeToMs = (timeStr) => {
            const match = timeStr.match(/^(\d+)(m|h|d)$/);
            if (!match) return null;
            const value = parseInt(match[1], 10);
            const unit = match[2];
            
            if (unit === 'm') return value * 60 * 1000;
            if (unit === 'h') return value * 60 * 60 * 1000;
            if (unit === 'd') return value * 24 * 60 * 60 * 1000;
            return null;
        };

        if (/^open$/i.test(action)) {
            if (!ctx.gc_metadata.announce) {
                let but = "", mentions = [];
                if (ctx.group?.groupgate?.action === "close") {
                    const timeLeftFormat = func.secondsToDHMS((ctx.group.groupgate.scheduled - Date.now()) / 1000);
                    but = ` but it will automatically close in _${timeLeftFormat}_ (ordered by *@${ctx.group.groupgate.author}*).\n${ifDisable}`;
                    mentions = [ctx.group.groupgate.author + "@lid"];
                }
                return {
                    executed: false,
                    metadata: await msg.reply(`☑️ *Group Already Opened!*${but}`, { mentions })
                };
            }

            let earlyActionTxt = "";
            if (ctx.group?.groupgate?.action === "open") {
                await global.db.delete({ category: "GROUP.WA", id: msg.chatNum, key: "groupgate" });
                func.cancelGroupGateTimer(msg.chatNum);
                earlyActionTxt = "\n\n> ❗ *Timer Deleted:* Group was manually opened ahead of schedule.";
            }

            await AnyaBotV3.groupSettingUpdate(msg.chat, "not_announcement");

            return {
                executed: true,
                metadata: await msg.reply(Cg.RESPONSE.success + earlyActionTxt)
            };
        } 
        
        else if (/^close$/i.test(action)) {
            if (ctx.gc_metadata.announce) {
                let but = "", mentions = [];
                if (ctx.group?.groupgate?.action === "open") {
                    const timeLeftFormat = func.secondsToDHMS((ctx.group.groupgate.scheduled - Date.now()) / 1000);
                    but = ` but It will automatically open in _${timeLeftFormat}_ (ordered by *@${ctx.group.groupgate.author}*).\n${ifDisable}`;
                    mentions = [ctx.group.groupgate.author + "@lid"];
                }
                return {
                    executed: false,
                    metadata: await msg.reply(`☑️ *Group Already Closed!*${but}`, { mentions })
                };
            }

            let earlyActionTxt = "";
            if (ctx.group?.groupgate?.action === "close") {
                await global.db.delete({ category: "GROUP.WA", id: msg.chatNum, key: "groupgate" });
                func.cancelGroupGateTimer(msg.chatNum);
                earlyActionTxt = "\n\n> ❗ *Timer Deleted:* Group was manually closed ahead of schedule.";
            }

            await AnyaBotV3.groupSettingUpdate(msg.chat, "announcement");

            return {
                executed: true,
                metadata: await msg.reply(Cg.RESPONSE.success + earlyActionTxt)
            };
        } 
        
        else if (/^openfor$/i.test(action)) {
            if (!timeArg || !parseTimeToMs(timeArg)) {
                return {
                    executed: false,
                    metadata: await msg.reply(`*⏳ How long would you like to stay group opened?*


\`Options:\`
> _(reply a number to select)_


\`\`\`1️⃣ 10 minutes
2️⃣ 20 minutes
3️⃣ 30 minutes 
4️⃣ 1 hour
5️⃣ 2 hours
6️⃣ 3 hours
7️⃣ 6 hours
8️⃣ 12 hours
9️⃣ 24 hours\`\`\`


> _qa3#19_`)
                };
            }

            const durationMs = parseTimeToMs(timeArg);
            const now = Date.now();
            
            const isAlreadyOpen = !ctx.gc_metadata.announce;
            const hasTimer = !!ctx.group?.groupgate;

            if (!isAlreadyOpen) {
                await AnyaBotV3.groupSettingUpdate(msg.chat, "not_announcement");
            }

            const stateIcon = isAlreadyOpen ? "☑️" : "✅";
            const stateText = isAlreadyOpen ? "Group Already Opened" : "Group opened";
            const timerText = hasTimer ? " and timer updated!* The group will now automatically close in " : "!* It will automatically close in ";
            const endText = hasTimer ? " from now." : ".";

            await global.db.create({
                category: "GROUP.WA",
                id: msg.chatNum,
                data: {
                    groupgate: {
                        action: "close",
                        timestamp: now,
                        scheduled: now + durationMs,
                        author: msg.senderLidNum
                    }
                }
            });

            await func.checkGroupGateSchedule(AnyaBotV3, msg.chatNum);

            return {
                executed: true,
                metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n> ${stateIcon} *${stateText}${timerText}${timeArg}${endText}`)
            };
        } 
        
        else if (/^closefor$/i.test(action)) {
            if (!timeArg || !parseTimeToMs(timeArg)) {
                return {
                    executed: false,
                    metadata: await msg.reply(`*⏳ How long would you like to stay group closed?*


\`Options:\`
> _(reply a number to select)_


\`\`\`1️⃣ 10 minutes
2️⃣ 20 minutes
3️⃣ 30 minutes 
4️⃣ 1 hour
5️⃣ 2 hours
6️⃣ 3 hours
7️⃣ 6 hours
8️⃣ 12 hours
9️⃣ 24 hours\`\`\`


> _qa3#20_`)
                };
            }

            const durationMs = parseTimeToMs(timeArg);
            const now = Date.now();
            
            const isAlreadyClosed = ctx.gc_metadata.announce;
            const hasTimer = !!ctx.group?.groupgate;

            if (!isAlreadyClosed) {
                await AnyaBotV3.groupSettingUpdate(msg.chat, "announcement");
            }

            const stateIcon = isAlreadyClosed ? "☑️" : "✅";
            const stateText = isAlreadyClosed ? "Group Already Closed" : "Group closed";
            const timerText = hasTimer ? " and timer updated!* The group will now automatically open in " : "!* It will automatically open in ";
            const endText = hasTimer ? " from now." : ".";

            await global.db.create({
                category: "GROUP.WA",
                id: msg.chatNum,
                data: {
                    groupgate: {
                        action: "open",
                        timestamp: now,
                        scheduled: now + durationMs,
                        author: msg.senderLidNum
                    }
                }
            });

            await func.checkGroupGateSchedule(AnyaBotV3, msg.chatNum);

            return {
                executed: true,
                metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n> ${stateIcon} *${stateText}${timerText}${timeArg}${endText}`)
            };
        } 
        
        else if (/^cancel$/i.test(action)) {
            if (!ctx.group?.groupgate) {
                return {
                    executed: false,
                    metadata: await msg.reply(`❌ *There is no active opening or closing timer to cancel!*`)
                };
            }
            
            await global.db.delete({ category: "GROUP.WA", id: msg.chatNum, key: "groupgate" });
            func.cancelGroupGateTimer(msg.chatNum);
            
            return {
                executed: true,
                metadata: await msg.reply(Cg.RESPONSE.success)//\n\n> ✅ Successfully cancelled the pending group timer.`)
            };
        } 
        
        else {
            return {
                executed: false,
                metadata: await msg.reply(
`\`Options :\`
> _(reply a number to select)_


\`\`\`1️⃣ OPEN\`\`\`
> Allow group members to send messages in this group chat.


\`\`\`2️⃣ CLOSE\`\`\`
> Only group admins can send messages in the group chat.


\`\`\`3️⃣ OPENFOR\`\`\`
> Allow members to send messages in the group for a specific period of time.


\`\`\`4️⃣ CLOSEFOR\`\`\`
> Restrict members from sending messages in the group chat for a specific period of time.


> _qa3#18_`
                )
            };
        }
    }
),

];
