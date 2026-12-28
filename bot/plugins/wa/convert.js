import fs from "node:fs";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { PiperTTS, VOICES } from "#services/tts.js";
import { Convert } from "#services/converter.js";
import func from "#core/utilities.js";
import { uploadToImgbb } from "#services/uploader/index.js";

export default [
  cmd({
    on: "category",
    category: "convert",
    category_symbol: "💞",
    commands_symbol: "🔁",
    category_desc:
      "This category includes various particular format to different formats converter seamlessly.",
  }),

  cmd(
    {
      name: "tts",
      alias: ["say", "texttospeech"],
      react: "🗣️",
      category: "convert",
      premium: true,
      pro: true,
      exp: 30,
      desc: "Convert Text To Speech using fine models.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const quoted = msg.quoted || msg;
      const text = msg.quoted
        ? msg.quoted.text
          ? msg.quoted.text
          : args[0]
            ? args.join(" ")
            : null
        : args[0]
          ? args.join(" ")
          : null;

      if (!text)
        return {
          executed: false,
          metadata: await msg.reply(`\`‼️ Send/tag some text to proceed.\`

_*e.g.:* ${prefix + command} --v2 Say hello world!_

\`OPTIONS :\`

\`\`\`--V1\`\`\`
> engUS • male • ryan _(default)_

\`\`\`--V2\`\`\`
> engUS • female • lessac

\`\`\`--V3\`\`\`
> engUS • female • ljspeech

\`\`\`--V4\`\`\`
> engUS • male • norman

\`\`\`--V5\`\`\`
> engGB • female • cori

\`\`\`--V6\`\`\`
> engGB • male • alan

\`\`\`--V7\`\`\`
> engGB • female • alba

\`\`\`--V8\`\`\`
> engGB • female • jenny

\`\`\`--V9\`\`\`
> engGB • male • northern

\`\`\`--V10\`\`\`
> hindi • male • pratham

\`\`\`--V11\`\`\`
> hindi • female • priyamvada

\`\`\`--V12\`\`\`
> hindi • male • rohan

\`\`\`--V13\`\`\`
> arabic • male • kareem`),
        };

      const cleanup = text
        .replace(/--v\d+/gi, "")
        .replace(/[\r\n]+/g, " ")
        .trim();

      if (!cleanup)
        return {
          executed: false,
          metadata: await msg.reply("❗ Text not detected to convert to speech!"),
        };

      const voiceMap = {
        // 🇺🇸 English (US)
        v1: { speed: 1.3, id: VOICES.US_MALE_RYAN },
        v2: { speed: 1.1, id: VOICES.US_FEMALE_LESSAC },
        v3: { speed: 1.2, id: VOICES.US_FEMALE_LJSPEECH },
        v4: { speed: 1.1, id: VOICES.US_MALE_NORMAN },

        // 🇬🇧 English (UK)
        v5: { speed: 1.6, id: VOICES.UK_FEMALE_CORI },
        v6: { speed: 1.0, id: VOICES.UK_MALE_ALAN },
        v7: { speed: 1.1, id: VOICES.UK_FEMALE_ALBA },
        v8: { speed: 1.1, id: VOICES.UK_FEMALE_JENNY },
        v9: { speed: 1.0, id: VOICES.UK_MALE_NORTHERN },

        // 🇮🇳 Hindi
        v10: { speed: 1.0, id: VOICES.HI_MALE_PRATHAM },
        v11: { speed: 1.0, id: VOICES.HI_FEMALE_PRIYAMVADA },
        v12: { speed: 1.0, id: VOICES.HI_MALE_ROHAN },

        // 🇸🇦 Arabic
        v13: { speed: 1.0, id: VOICES.AR_MALE_KAREEM },
      };

            let flagMatch = text.match(/--(v\d+)/i);

      if (!flagMatch && args.length) {
        flagMatch = args.join(" ").match(/--(v\d+)/i);
      }

      const flagKey = flagMatch ? flagMatch[1].toLowerCase() : "v1";
      const voice = voiceMap[flagKey]?.id || VOICES.US_MALE_RYAN;
      const speed = voiceMap[flagKey]?.speed ?? 1.0;

      let key;
      const tts = await PiperTTS.init({
        voice,
        onStatus: async ({ status, position }) => {

          if (status === "DOWNLOADING" && !key) {
            key = await msg.reply("🚀Downloading Model...");
          }
          
          if (status === "QUEUED" && !key) {
            key = await msg.edit(`*⏳ System Busy...*\n\n*#️⃣ Queue Position:* #${position}\n\nPlease wait...`, { key: key?.key || null });
          }
          
          if (status === "INITIATING") {
            key = await msg.edit(
              Cg.RESPONSE.wait + "\n\n> _𝙿𝚘𝚠𝚎𝚛𝚎𝚍 𝙱𝚢 𝙿𝚒𝚙𝚎𝚛𝚃𝚃𝚂._",
              {
                key: key?.key || null,
              },
            );
          }
        },
      });

      const audio = await tts.speak(cleanup, { asMp3: true, speed });
      const metadata = await msg.reply({ audio, mimetype: "audio/mpeg" });
      if (key?.key) await msg.delete(key.key).catch(() => {});
      return { executed: true, metadata };
    },
  ),
  
cmd(
{
  name: "toimg",
  alias: ["toimage", "topic", "topicture"],
  react: "🖼️",
  category: "convert",
  exp: 30,
  usage: "sticker",
  desc: "Convert stickers to pictures.",
},
async (AnyaBotV3, msg, { args }) => {

  const quoted = msg.quoted || msg;

  if (!/sticker/.test(quoted.type)) {
    return {
      executed: false,
      metadata: await msg.reply("❗Tag a *Sticker!*")
    };
  }

    const media = await quoted.download();
    const response = await Convert.convertFromSticker({
      buffer: media,
      output: "image"
    });

    return {
      executed: true,
      metadata: await msg.reply({
        image: response.buffer,
        caption: `SIZE : ${response.formattedSize}\n\n> ${Cg.FOOTER}`
      })
    };

}),

cmd(
{
  name: "tovid",
  alias: ["tovideo", "tomp4"],
  react: "📸",
  category: "convert",
  exp: 30,
  usage: "sticker",
  desc: "Convert stickers to videos.",
},
async (AnyaBotV3, msg, { args }) => {

  const quoted = msg.quoted || msg;

  if (!/sticker/.test(quoted.type)) {
    return {
      executed: false,
      metadata: await msg.reply("❗Tag a *Sticker!*\n\n`Options :`\n\n\`\`\`--GIF\`\`\`\n> convert stickers to GIFs format.")
    };
  }
  
const { key } = await msg.reply(Cg.RESPONSE.wait);
    const media = await quoted.download();
    const wantsGif = /gif/i.test(args.join(" "));
    const response = await Convert.convertFromSticker({
      buffer: media,
      output: "video",
      duration: 5 
    });
    const actualDuration = response.duration || 5; 
    const isTooLong = actualDuration >= 9;

    let finalCaption = `SIZE : ${response.formattedSize}\n\n`;
    if (wantsGif && isTooLong) {
      finalCaption += `> ⚠️ *Can't send as GIF format :* Duration is too long\n\n`;
    }
    finalCaption += `> ${Cg.FOOTER}`;

const metadata  = await msg.reply({
        video: response.buffer,
        gifPlayback: wantsGif && !isTooLong,
        caption: finalCaption
      });   
      
await msg.delete(key);

    return {
      executed: true,
      metadata
    };

}),
   
    cmd(
{
  name: "toaud",
  alias: ["toaudio", "tomp3"],
  react: "🔊",
  category: "convert",
  exp: 30,
  usage: "vn|video",
  desc: "Convert voicenotes/videos to audios.",
},
async (AnyaBotV3, msg, { args }) => {

  const quoted = msg.quoted || msg;

  if (!/audio|video/.test(quoted.type)) {
    return {
      executed: false,
      metadata: await msg.reply("❗Tag a *VoiceNote/Video!*")
    };
  }
  
  if (quoted.mime.includes("mpeg")) {
  return {
  executed: false,
  metadata: await msg.reply("☑️ *Blind-ass* tagged message is already an audio.")
  }
  }
  
  let loadingMsg = null;

if (quoted.msg?.seconds > 30) {
loadingMsg = await msg.reply(Cg.RESPONSE.wait);
}

    const buffer = await quoted.download();
    const response = await Convert.convertToAudio({ buffer });
const metadata = await msg.reply({
        audio: response.buffer,
        mimetype: response.mime
      });
      
if (loadingMsg) {
await msg.delete(loadingMsg.key);
}

    return {
      executed: true,
      metadata
    };

}),

cmd(
{
  name: "tourl",
  alias: ["tolink", "tempurl", "templink"],
  react: "🔗", 
  category: "convert",
  exp: 50,
  premium: true,
  usage: "image|sticker",
  desc: "Convert images/stickers to temporary urls.",
},
async (AnyaBotV3, msg, { args }) => {

  const quoted = msg.quoted || msg;

  if (!/image|sticker/.test(quoted.type)) {
    return {
      executed: false,
      metadata: await msg.reply("❗Tag an *Image or Sticker!*")
    };
  }
  
  const MAX_SIZE  = 15 * 1024 * 1024; 
  
  if (quoted.size?.low >= MAX_SIZE) return {
    executed: false,
    metadata: await msg.reply(Cg.RESPONSE.error + "\n\nMax file size should be under _*15MB*_")
  }
  
  const { key } = await msg.reply(Cg.RESPONSE.wait);
    const buffer = await quoted.download();
    const expirationSeconds = 7 * 24 * 60 * 60;
    const response = await uploadToImgbb(buffer, { 
      expiration: expirationSeconds, 
      name: func.getRandom(5) + "@tempurl-anya" 
    });
    const emoji = Cg.WA_THEME_EMOJI;
    const caption = `
‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ ‎ \`\`\`❖⌈ TEMP URL ⌋❖\`\`\`


\`\`\`🔗 : ${response.url}\`\`\`


*${emoji} Filename :* _${response.image?.filename || response.thumb?.filename || response.title}_
*${emoji} Size :* _${func.sizeFormatter(response.size).human}_
*${emoji} Validity :* _${func.secondsToDHMS(response.expiration)}_
`.trim();
          const metadata = await msg.edit(caption, { key });

      //await msg.delete(key);

    return {
      executed: true,
      metadata,
      usePremiumCredit: 1
    };

}),

];
