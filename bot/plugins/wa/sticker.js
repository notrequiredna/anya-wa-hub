import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { Convert } from "#services/converter.js";
import { makeStickerV2 } from "#services/sticker.js";
import { GoogleEmailSender } from "#services/email.google.js";
import { generateATTP } from "#services/canvas/index.js";
import { tgsticker } from "#services/downloader/index.js";

export default [
  cmd({
    on: "category",
    category: "sticker",
    category_symbol: "🪼",
    commands_symbol: "🍡",
    category_desc:
      "This category includes the commands used for various sticker generators.",
  }),

cmd(
    {
        name: "sticker",
        alias: ["s", "stick", "webp", "take", "steal"],
        react: "✨",
        category: "sticker",
        exp: 30,
        desc: "Convert images/videos/GIFs into stickers or steal existing ones.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
        const quoted = msg.quoted || msg;
        const mime = quoted && quoted.type ? quoted.type : msg.type;

        if (/image|video|sticker/.test(mime)) {
            
            if (quoted.seconds > 9) {
                return {
                executed: false,
                metadata: await msg.reply("❌ Video is too long! *Max allowed duration is 9 seconds* _(it will be trimmed to 5s)_.")
                }
            }

            const argString = args?.join(" ")?.toLowerCase() || "";
            let resizeMode = "full";
            
            if (argString.includes("--crop")) resizeMode = "crop";
            else if (argString.includes("--circle")) resizeMode = "circle";
            else if (argString.includes("--rounded")) resizeMode = "rounded";
            else if (argString.includes("--full")) resizeMode = "full";

            const metaArgs = args
                ?.filter(arg => !['--crop', '--circle', '--rounded', '--full'].includes(arg.toLowerCase()))
                .join(" ")
                .trim();

            let packname = Cg.STICKER_PACK_NAME;
            let author = Cg.STICKER_AUTHOR_NAME;

            if (metaArgs) {
                const parts = metaArgs.split("|");
                packname = parts[0]?.trim() || packname;

                if (metaArgs.includes("|")) {
                    author = parts[1]?.trim() || "";
                }
                else author = "";
            }

            try {
                const media = await quoted.download();
                
                const stickerBuffer = await makeStickerV2(media, {
                    pack: packname,
                    author: author,
                    resize: resizeMode
                });

                return {
                executed: true,
                metadata: await msg.reply({ sticker: stickerBuffer })
                }

            } catch (error) {
                logIt.error("Sticker Command Error:", error);
                return {
                executed: false,
                metadata: await msg.reply(Cg.RESPONSE.error + "\n\n" + (error.message || error))
                }
            }

        } else {
           return {
                executed: false,
                metadata: await msg.reply(`\`➤ Send or tag an image, video, GIF, or sticker to proceed.\`


\`OPTIONS (Flags) :\`

\`\`\`--crop\`\`\`
> Standard 1:1 square.

\`\`\`--circle\`\`\`
> Circular cutout.

\`\`\`--rounded\`\`\`
> Smooth rounded corners.

\`METADATA (Pack | Author) :\`
> *Example:* ${prefix + command} 🍁 ANYEN 🍁 | AScloud`)
}
        }
    }
), 

  cmd(
    {
      name: "attp",
      alias: ["attps"],
      react: "🌈",
      category: "sticker",
      exp: 30,
      desc: "Convert texts into colourfull text stickers.",
    },
    async (AnyaBotV3, msg, { args }) => {
      if (!args[0]) {
        return {
                executed: false,
                metadata: await msg.reply(`\`➤ Enter some texts to proceed.\`\n\n\`OPTIONS :\`\n\n\`\`\`--S=100 :\`\`\`\n> Control sticker speed in ms, min is 10, max is 500.\n\n\`\`\`--F=font1 ... font7\`\`\`\n> Choose a font from font1 to font7.\n\n\`\`\`--FC=COLOR_NAME :\`\`\`\n> Provide a colour name or hex colour code for the font displayed.\n\n\`\`\`--bg=COLOR_NAME :\`\`\`\n> Provide a colour name or hex colour code for the background.`)
                }
      }

      let speed, font, fontColor, background;
      const flags = args.join(" ").toLowerCase();
      speed = flags.match(/--s=(\d+)/);
      speed = speed ? Math.max(10, Math.min(500, Number(speed[1]))) : 100;
      font = flags.match(/--f=([^\s]+)/);
      font = font ? font[1] : "font1";
      fontColor = flags.match(/--fc=([^\s]+)/);
      if (fontColor) fontColor = fontColor[1];
      background = flags.match(/--bg=([^\s]+)/);
      background = background ? background[1] : "transparent";

      const text = args
        ?.filter((arg) => !/^--(s|f|fc|bg)(=.*)?$/i.test(arg.toLowerCase()))
        .join(" ")
        .trim() || false;

      if (!text) return {
                executed: false,
                metadata: await msg.reply("Enter some texts also!", { style: "monospace" })
                }

      try {
        const { buffer, type } = await generateATTP({
          text,
          speed,
          background,
          font,
          fontColor,
          output: "webp",
        });

        if (!buffer || (type !== "image/webp" && type !== "image/png")) {
          return {
                executed: false,
                metadata: await msg.reply(Cg.RESPONSE.error)
                }
        }

        const sticker = await makeStickerV2(buffer, {
          pack: Cg.STICKER_PACK_NAME,
          author: Cg.STICKER_AUTHOR_NAME,
          resize: "full"
        });

        return {
                executed: true,
                metadata: await msg.reply({ sticker })
                }
      } catch (error) {
        return {
                executed: false,
                metadata: await msg.reply(Cg.RESPONSE.error + "\n\n" + (error.message || error))
                }
      }
    }
  ),

  cmd(
    {
      name: "ttp",
      alias: ["ttps"],
      react: "✨",
      category: "sticker",
      exp: 30,
      desc: "Convert texts into single colour text stickers.",
    },
    async (AnyaBotV3, msg, { args }) => {
      if (!args[0]) {
        return {
                executed: false,
                metadata: await msg.reply(`\`➤ Enter some texts to proceed.\`\n\n\`OPTIONS :\`\n\n\`\`\`--F=font1 ... font7\`\`\`\n> Choose a font from font1 to font7.\n\n\`\`\`--FC=COLOR_NAME :\`\`\`\n> Provide a colour name or hex colour code for the font displayed.\n\n\`\`\`--bg=COLOR_NAME :\`\`\`\n> Provide a colour name or hex colour code for the background.`)
                }
      }

      const colors = [
        "red", "blue", "green", "yellow", "orange", "pink", "black", 
        "white", "cyan", "magenta", "lime", "violet", "gold"
      ];
      
      let font, fontColor, background;
      const flags = args.join(" ").toLowerCase();
      font = flags.match(/--f=([^\s]+)/);
      font = font ? font[1] : "font1";
      fontColor = flags.match(/--fc=([^\s]+)/);
      fontColor = fontColor ? fontColor[1] : func.pickRandom(colors);
      background = flags.match(/--bg=([^\s]+)/);
      background = background ? background[1] : "transparent";

      const text = args
        ?.filter((arg) => !/^--(f|fc|bg)(=.*)?$/i.test(arg.toLowerCase()))
        .join(" ")
        .trim() || false;

      if (!text) return {
                executed: false,
                metadata: await msg.reply("Enter some texts also!", { style: "monospace" })
                }

      try {
        const { buffer, type } = await generateATTP({
          text,
          background,
          font,
          fontColor,
        });

        if (!buffer || type !== "image/png") {
          return {
                executed: false,
                metadata: await msg.reply(Cg.RESPONSE.error)
                }
        }

        const sticker = await makeStickerV2(buffer, {
          pack: Cg.STICKER_PACK_NAME,
          author: Cg.STICKER_AUTHOR_NAME,
          resize: "full"
        });

        return {
                executed: true,
                metadata: await msg.reply({ sticker })
                }
      } catch (error) {
        return {
                executed: false,
                metadata: await msg.reply(Cg.RESPONSE.error + "\n\n" + (error.message || error))
                }
      }
    }
  ),
  
  cmd(
    {
      name: "tgsticker",
      alias: ["tgs", "telesticker", "telestick", "tgstick"],
      react: "🐦",
      category: "sticker",
      usage: "url|text",
      premium: true,
      exp: 50,
      desc: "Download telegram sticker packs using urls and pack names.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      if (!args[0]) {
        return {
          executed: false,
          metadata: await msg.reply(
            `A *telegram sticker pack url* is required with a pack name _(optional)_.\n\n*E.g.:* ${prefix}${command} <URL> <PACKNAME>`
          ),
        };
      }

      const str = args.join(" ");
      let q = str;
      let packname;
      const regex = /https?:\/\/t\.me\/addstickers\/([\w-]+)/;
      const match = str.match(regex);

      if (match) {
        q = match[0];
        const extraText = str.replace(match[0], "").trim();
        if (extraText.length > 0) {
          packname = extraText;
        } else {
          packname = null;
        }
      } else {
        packname = q || null;
      }

      const { key } = await msg.reply("_Searching on telegram..._");

      try {
        const r = await tgsticker(q);
        const alrt = await msg.edit(
          `\`\`\`Title : ${r.title}\nCount : ${r.count}\`\`\`\n\n_Sending *${r.count}* stickers here..._`,
          { key }
        );

        let successCount = 0;
        const issues = [];
        const unknownExtensions = [];

        for (const s of r.stickers) {
          let stickerBuffer = null;
          try {
            if (s.extension === "webp") {
              stickerBuffer = await Convert.addExifToSticker(
                s.buffer,
                packname || Cg.STICKER_PACK_NAME,
                packname ? "" : Cg.STICKER_AUTHOR_NAME
              );
            } else if (s.extension === "tgs") {
              const tgsToWebp = await Convert.convertLottie(s.buffer, "webp", {
                fps: 24,
                quality: 1,
              });
              stickerBuffer = await Convert.addExifToSticker(
                tgsToWebp,
                packname || Cg.STICKER_PACK_NAME,
                packname ? "" : Cg.STICKER_AUTHOR_NAME
              );
            } else if (s.extension === "webm") {
              stickerBuffer = await Convert.convertToWebp(s.buffer, {
                crop: false,
                circle: false,
                packname: packname || Cg.STICKER_PACK_NAME,
                author: packname ? "" : Cg.STICKER_AUTHOR_NAME,
              });
            } else {
              unknownExtensions.push(s.extension);
              issues.push(`Unknown extension found: ${s.extension}`);
            }
          } catch (err) {
            logIt.error("Sticker conversion error:", err);
            issues.push(`Failed to process ${s.extension} sticker`);
            stickerBuffer = null;
          }

          if (stickerBuffer) {
            await msg.reply({ sticker: stickerBuffer, quoted: alrt });
            successCount++;
          } else if (s.extension === "webp" || s.extension === "tgs" || s.extension === "webm") {
            issues.push(`Unsupported or corrupted ${s.extension} sticker`);
          }
          await func.delay(1000);
        }

        if (unknownExtensions.length > 0) {
          const responseArray = {
            pack: q,
            unknownExtensions: [...new Set(unknownExtensions)],
          };
          await new GoogleEmailSender(true)
            .subject(`⚠️ Error in tgsticker Command`)
            .html(`<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f4f4;">
  <div style="max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.1); border: 1px solid #e0e0e0;">
    <div style="background-color: #ff9800; padding: 25px; text-align: center;">
      <h1 style="margin: 0; color: #ffffff; font-size: 24px;">⚠️ ATTENTION!</h1>
      <p style="margin: 5px 0 0; color: #fff3e0; font-size: 14px;">Unknown sticker extension detected</p>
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
</html>`)
            .send();
        }

        let finalMsg;
        const uniqueIssues = [...new Set(issues)];

        if (successCount === r.stickers.length) {
          finalMsg = await msg.reply(Cg.RESPONSE.success, { quoted: alrt });
        } else if (successCount > 0 && uniqueIssues.length > 0) {
          const issueText = uniqueIssues.map((i) => `❌ ${i}`).join("\n");
          finalMsg = await msg.reply(`*✅ Done! _but... With issues:_*\n\n${issueText}`, { quoted: alrt });
        } else {
          const issueText = uniqueIssues.map((i) => `❌ ${i}`).join("\n");
          finalMsg = await msg.reply(`*❌ Failed to process stickers:*\n\n${issueText}`, { quoted: alrt });
        }

        return {
          executed: successCount > 0,
          metadata: finalMsg,
        };
      } catch (e) {
        logIt.error(e);
        let errorMsg = `Error: ${e.message}`;

        if (e.message.includes("sticker set not found")) {
          errorMsg = "*Error❗* The sticker name you provided doesn't exist in Telegram's database.";
        } else if (e.message.includes("invalid sticker set name")) {
          errorMsg = "*Error❗* The name contains invalid characters _(e.g., typically must be alphanumeric with underscores)_ or is malformed.";
        } else if (e.message.includes("STICKERSET_INVALID")) {
          errorMsg = "*Error❗* Invalid sticker, can't send.";
        } else if (e.message.includes("EMOTICON_STICKERPACK_MISSING")) {
          errorMsg = "*Error❗* This *Emoticon/dice sticker* pack is missing or invalid!";
        }

        return {
          executed: false,
          metadata: await msg.edit(errorMsg, { key }),
        };
      }
    }
  )

];
