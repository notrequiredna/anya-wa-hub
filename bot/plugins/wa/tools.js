import fs from "node:fs";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import stylish_font from "#core/stylish-fonts.js";
import { RMBG, compressMedia } from "#services/image-processing/index.js";
import sharp from "sharp";

const rembgCmds = [
  {
    name: "rembg",
    model: "rmbg-1.4",
    alias: ["rmbg", "removebg", "bgremove", "bgrem"],
  },
  {
    name: "rembg2",
    model: "rmbg-2.0",
    alias: ["rmbg2", "removebg2", "bgremove2", "bgrem2"],
  },
];

export default [
  cmd({
    on: "category",
    category: "tools",
    category_symbol: "📐",
    commands_symbol: "⚗️",
    category_desc:
      "This category includes the commands used for utilities works.",
  }),

  ...rembgCmds.map(({ name, model, alias }) =>
    cmd(
      {
        name,
        alias,
        react: "🔖",
        category: "tools",
        usage: "image",
        pro: true,
        premium: true,
        exp: 40,
        desc: "Remove/Replace/Add image's background, using " + model,
      },
      async (AnyaBotV3, msg, { args }) => {
        const quoted = msg.quoted || msg;
        const mime = quoted && quoted.type ? quoted.type : msg.type;
        const input = (
          args.length > 0 ? args.join(" ") : msg.quoted?.text || ""
        ).trim();
        const trim = /(?:^|\s)(?:--)?trim(?:$|\s)/i.test(input);
        const doc = /(?:^|\s)(?:--)?doc(?:$|\s)/i.test(input);
        const wb = /(?:^|\s)(?:--)?wb(?:$|\s)/i.test(input);
        const hasBgFlag = /(?:^|\s)(?:--)?bg(?:$|\s|=|:)/i.test(input);
        const bgMatch = input.match(
          /(?:^|\s)(?:--)?bg(?:\s*[:=]\s*|\s+)([^-\s][\w]+)/i,
        );

        let bgColor = null;
        if (bgMatch && bgMatch[1]) {
          bgColor = bgMatch[1];
        } else if (hasBgFlag) {
          bgColor = "white";
        }

        if (/image/.test(mime) && !/webp/.test(mime)) {
          let key;
          try {
            const buffer = await quoted.download();
            const rmbg = await RMBG.init({
              model,
              onStatus: async ({ status, position }) => {

          if (status === "DOWNLOADING" && !key) {
            key = await msg.reply("🚀Downloading Model...");
          }
          
          if (status === "QUEUED" && !key) {
            key = await msg.edit(`*⏳ System Busy...*\n\n*#️⃣ Queue Position:* #${position}\n\nPlease wait...`, { key: key?.key || null });
          }
          
          if (status === "INITIATING") {
            key = await msg.edit(Cg.RESPONSE.wait, { key: key?.key || null },
            );
          }
        },
            });

            let image = await rmbg.process(buffer);
            const caption = `𝙿𝚘𝚠𝚎𝚛𝚎𝚍 𝚋𝚢 ${stylish_font(model.toUpperCase(), "font96")}\n> ${Cg.FOOTER}`;

            if (trim) {
              image = await sharp(image).trim().toBuffer();
            }
        
            if (wb) {
              const originalImage = await sharp(image).toBuffer();
              const { width, height } = await sharp(originalImage).metadata();

              // Define the thickness of the border.
              const borderSize = Math.max(8, Math.round(width * 0.025));

              // 1. Extract the alpha channel to create a mask of the subject.
              const alphaMask = await sharp(originalImage)
                .extractChannel('alpha')
                .toBuffer();

              // 2. Use morphology 'dilate' to expand the mask, creating the outline shape.
              const dilatedMask = await sharp(alphaMask, { raw: { width, height, channels: 1 } })
                .dilate(borderSize)
                .toBuffer();

              // 3. Create a solid white image and use the dilated mask to shape it.
              const whiteOutline = await sharp({ create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
                .composite([{ input: dilatedMask, blend: 'dest-in' }])
                .toBuffer();
              
              // 4. Composite the original image on top of the white outline.
              image = await sharp(whiteOutline)
                .composite([{ input: originalImage, gravity: 'center' }])
                .png()
                .toBuffer();
            }

            if (bgColor) {
              image = await sharp(image)
                .flatten({ background: bgColor })
                .toBuffer();
            }

            let metadata;
            if (doc) {
              metadata = await msg.reply({
                fileName: `NO_BG_${func.getRandom(8)}.png`,
                document: image,
                mimetype: "image/png",
                caption,
              });
            } else {
              metadata = await msg.reply({ image, caption });
            }

            await msg.delete(key.key).catch(() => {});
            return { executed: true, metadata };
          } catch (err) {
            global.logIt.error("Rembg Error:", err);
            const errorMessage = err instanceof Error ? err.message : String(err);
            let errMess = `*⚠️ Failed to process image:* ${errorMessage}`;
            if (
              errorMessage.includes("RMBG Worker exited with code null")
            )
              errMess =
                "_*⚠️ Model crashed!*_ This is probably because system has not enough RAM or CPU!";
            return {
              executed: false,
              metadata: await msg.edit(errMess, { key: key?.key || null }),
            };
          }
        } else
          return {
            executed: false,
            metadata: await msg.reply(
            `\`➤ Send/tag an image to proceed.\`

\`OPTIONS :\`

\`\`\`--DOC :\`\`\`
> Download the result as document.

\`\`\`--TRIM :\`\`\`
> Trim the extra transparent area.

` + `\`\`\`--WB :\`\`\`
> Add sticker-style white border around the no-bg image.

` + `\`\`\`--bg=COLOR_NAME :\`\`\`
> Provide a colour name or hex colour code for the background.`,
            ),
          };
      },
    ),
  ),

  cmd(
    {
      name: "vv",
      react: "🔂",
      category: "tools",
      usage: "onceview",
      premium: true,
      exp: 40,
      desc: "Open and save once view images/video/audios.",
    },
    async (AnyaBotV3, msg) => {
      let param = {};
      const quoted = msg.quoted || msg;

      if (/image|video|audio/.test(quoted.mime)) {
        if (!quoted.msg?.viewOnce) {
          return {
            executed: false,
            metadata: await msg.reply("Nope! That's not a *view once* message senpai!"),
          };
        }
        const media = await quoted.download();
        if (/image/.test(quoted.mime)) param.image = media;
        else if (/video/.test(quoted.mime)) param.video = media;
        else if (/audio/.test(quoted.mime)) param.audio = media;
        if (quoted.body) param.caption = quoted.body;

        const metadata = await msg.reply(param);
        return { executed: true, metadata };
      }
      return {
        executed: false,
        metadata: await msg.reply("Sweetheart quote an once view message to _expose them_!"),
      };
    },
  ),
  
cmd(
  {
    name: "compress",
    alias: ["comp", "compressor", "compres", "compresor", "compreser", "compresser"],
    react: "🤏🏻",
    category: "tools",
    premium: true,
    exp: 40,
    usage: "media",
    desc: "Process lossy or small size image and video compression.",
  },

  async (c, msg, { args }) => {
    const quoted = msg.quoted || msg;
    const mime = quoted.mime || quoted.mimetype || "";

    if (!/sticker|image|video/i.test(mime)) {
      return {
        executed: false,
        metadata: await msg.reply(
          "❗Tag a *Sticker/Image/Video!* to compress!\n\n" +
          "`Options :`\n\n" +
          "```--q```\n" +
          "> Reduce media size while preserving high quality. _(default)_\n\n" +
          "```--s```\n" +
          "> Maximize size reduction. _(default for videos)_\n\n" +
          "_ℹ️ Send images/videos as documents for better accuracy and results._"
        )
      };
    }

    const hasSizeFlag = args.some(arg => /^-{0,2}s(ize)?$/i.test(arg));
    const hasQualityFlag = args.some(arg => /^-{0,2}q(uality)?$/i.test(arg));

    let mode = "quality";
    if (hasSizeFlag) {
      mode = "size";
    } else if (hasQualityFlag) {
      mode = "quality";
    } else if (/video/i.test(mime)) {
      mode = "size";
    }

    const { key } = await msg.reply(Cg.RESPONSE.wait);

    //try {
      const inputBuf = await quoted.download();
      const compress = await compressMedia(inputBuf, { mode });

      const params = {};
      const isDocument = /document/i.test(quoted.type || msg.type);

      if (isDocument) {
        params.document = compress.buffer;
        params.fileName = `Anya_comp-${func.getRandom(4)}.${compress.format}`;
        params.mimetype = compress.type;
      } else {
        params[compress.category] = compress.buffer;
      }

      const captionLines = [
        `❒ *Original Size:* \`${compress.originalSize}\`\n`,
        `❒ *New Size:* \`${compress.size}\`\n`,
        `❒ *Compressed:* _${compress.saved} (${compress.compression})_\n`,
        `❒ *Mode:* _${compress.mode}_`
      ];

      if (compress.message) {
        captionLines.unshift(`⚠️ _${compress.message}_\n`);
      }

      params.caption = captionLines.join("\n");

      const metadata = await msg.reply(params);
      await msg.delete(key);

      return {
        metadata,
        executed: true
      };
    /*} catch (error) {
      await msg.delete(key).catch(() => {});
      throw error;
    }*/
  }
),

cmd(
  {
    name: "shorturl",
    alias: [
      "shortu",
      "urlshort",
      "ushort",
      "tinyurl",
      "tinyu",
      "urltiny"
    ],
    react: "🤏🏻",
    category: "tools",
    premium: true,
    exp: 40,
    usage: "urls",
    desc: "Shorten or hide original https URLs.",
  },

  async (c, msg, { args }) => {
    if (!args.length) {
      return {
        executed: false,
        metadata: await msg.reply("Provide a valid url to proceed.", { style: "italic" })
      };
    }

    const rawUrl = args[0];

    if (!/^https?:\/\//i.test(rawUrl)) {
      return {
        executed: false,
        metadata: await msg.reply("Invalid Url provided!", { style: "bold" }) // Fixed typo: msg.repy -> msg.reply
      };
    }

    //try {
      const API_URL = `https://tinyurl.com/api-create.php?url=${encodeURIComponent(rawUrl)}`;
      const response = await fetch(API_URL);

      if (!response.ok) {
        return {
          executed: false,
          metadata: await msg.reply(Cg.RESPONSE.error)
        };
      }

      const fetchUrl = await response.text();

      if (fetchUrl.includes("Error") || !fetchUrl.startsWith("http")) {
        return {
          executed: false,
          metadata: await msg.reply(Cg.RESPONSE.error)
        };
      }

      return {
        executed: true,
        metadata: await msg.reply(`${Cg.RESPONSE.success}\n\n*🔗 Shorten:* ${fetchUrl}`)
      };
    /*} catch (error) {
      return {
        executed: false,
        metadata: await msg.reply(Cg.RESPONSE.error)
      };
    }*/
  }
)
];
