import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  screenshotIMSG,
  loliLicense,
  multiStrokeText,
} from "#services/canvas/index.js";
import { ASSETS_DIR } from "#core/paths.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default [
  cmd({
    on: "category",
    category: "maker",
    category_symbol: "📝",
    commands_symbol: "❤️‍🔥",
    category_desc:
      "This category includes the commands used for image generation tasks.",
  }),

  cmd(
    {
      name: "mstext",
      react: "✏️",
      category: "maker",
      usage: "text",
      exp: 30,
      desc: "Generate multi stoke text effects.",
    },
    async (AnyaBotV3, msg, { args }) => {
      if (!args[0])
        return {
          executed: false,
          metadata: await msg.reply("Enter some texts!", { style: "monospace" }),
        };
      const image = await multiStrokeText(args.join(" "), "white", "orange");
      const metadata = await msg.reply({ image, caption: `> ${Cg.FOOTER}` });
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "lolilice",
      react: "✨",
      category: "maker",
      premium: true,
      exp: 30,
      desc: "Generate loli having license card",
    },
    async (AnyaBotV3, msg, { args, prefix, command, user }) => {
      const key = await msg.reply(Cg.RESPONSE.wait);
      const now = new Date();
      const birthday = now
        .toLocaleDateString("en-GB")
        .split("/")
        .map((part, i) => (i === 2 ? part.slice(-2) : part))
        .join("/");
      const profilePic = await AnyaBotV3
        .profilePictureUrl(msg.sender, "image")
        .catch(() => null);
      const loliImagePath = path.resolve(
        ASSETS_DIR,
        "canvas",
        `loli image ${Math.floor(Math.random() * 5) + 1}.jpg`,
      );
      let is3D = false;
      if (args[0] && args.join(" ").includes("--3d")) is3D = true;
      const image = await loliLicense({
        is3D,
        avatar: profilePic,
        name: user.name || msg.pushName || msg.senderLidNum,
        sex: func.pickRandom(["weeb", "pedo", "never", "daily", "once"]),
        level: func.pickRandom([
          "hugs and kisses",
          "cuddle and kisses",
          "cuddle and hugs",
        ]),
        limit: "unlimited",
        birthday,
        id: msg.senderLidNum?.slice(0, 6) || "000000",
        loli: loliImagePath,
      });
      const metadata = await msg.reply({
        image,
        caption: is3D
          ? `> ${Cg.FOOTER}`
          : `> Use '${prefix + command} --3d' for 3d frame`,
      });
      await msg.delete(key.key).catch(() => {});
      return { executed: true, metadata };
    },
  ),

  cmd(
    {
      name: "imsg",
      react: "🗨️",
      category: "maker",
      usage: "image|text",
      premium: true,
      exp: 30,
      desc: "Generate fake Apple iMessage chat screenshot using texts and image",
    },
    async (AnyaBotV3, msg, { args, prefix, command, user }) => {
      let image = null;
      let dark = true;
      // Default output quality: "1080" | "2k" | "4k"
      let quality = "4k";

      // Extract raw argument text preserving multiline `\n` line breaks
      const rawBody = String(msg.body || "");
      const cmdPrefixRe = new RegExp(
        `^\\s*${String(prefix || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*${String(command || "imsg").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+|$)`,
        "i",
      );
      const typedRaw = cmdPrefixRe.test(rawBody) ? rawBody.replace(cmdPrefixRe, "") : args.join(" ");

      let caption = typedRaw.trim()
        ? typedRaw
        : msg.quoted?.text
          ? String(msg.quoted.text)
          : "";

      if (/(?:^|\s)--light(?=\s|$)/i.test(caption)) {
        dark = false;
        caption = caption.replace(/(?:^|\s)--light(?=\s|$)/gi, " ");
      }
      if (/(?:^|\s)--dark(?=\s|$)/i.test(caption)) {
        dark = true;
        caption = caption.replace(/(?:^|\s)--dark(?=\s|$)/gi, " ");
      }
      const qMatch = caption.match(/(?:^|\s)--(1080p?|2k|4k)(?=\s|$)/i);
      if (qMatch) {
        quality = qMatch[1].toLowerCase().replace(/p$/, "");
        caption = caption.replace(/(?:^|\s)--(1080p?|2k|4k)(?=\s|$)/gi, " ");
      }
      caption = caption.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").trim();

      const quoted = msg.quoted || msg;
      const mime = quoted && quoted.type ? quoted.type : msg.type;
      if (/image/.test(mime) && !/webp/.test(mime)) {
        image = await quoted.download({});
      } else if (!caption) {
        return {
          executed: false,
          metadata: await msg.reply("Enter some texts or tag an image.", {
            style: "monospace",
          }),
        };
      }

      const key = await msg.reply(Cg.RESPONSE.wait);
      const hr = Math.floor(Math.random() * 12) + 1;
      const mi = String(Math.floor(Math.random() * 60)).padStart(2, "0");

      const targetJid = msg.quoted?.sender || msg.sender;
      const targetName =
        msg.quoted?.sender && msg.quoted.sender !== msg.sender
          ? msg.quoted.pushName || String(msg.quoted.sender).split("@")[0]
          : user.name || msg.pushName || msg.senderLidNum;
      const profilePic = await AnyaBotV3
        .profilePictureUrl(targetJid, "image")
        .catch(() => null);

      const rendered = await screenshotIMSG({
        clock: `${hr}:${mi}`,
        dark,
        image,
        caption,
        profilePic,
        name: targetName,
        quality,
      });

      const metadata = await msg.reply({
        image: rendered,
        caption: !dark
          ? `> ${Cg.FOOTER}`
          : `> Use '${prefix + command} --light' for white theme`,
      });
      await msg.delete(key.key).catch(() => {});
      return { executed: true, metadata };
    },
  ),
];
