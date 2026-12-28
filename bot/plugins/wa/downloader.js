import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { cooldownForSpecificCommands } from "#core/cooldown.js";
import { mediafireDl, YT_HELPER, ytMaster } from "#services/downloader/index.js";
import { downloadVerifiedImage, fetchWattpadStoryPdf } from "#services/search/index.js";

export default [
  cmd({
    on: "category",
    category: "downloader",
    category_symbol: "📩",
    commands_symbol: "↘️",
    category_desc:
      "This category includes the commands used for downloading medias from various platforms.",
  }),

  cmd(
    {
        name: "mediafire",
        alias: ["mfire", "mfiredl", "mediafiredl"],
        react: "📩",
        category: "downloader",
        exp: 50,
        usage: "url",
        premium: true,
        desc: "Download files from mediafire.com.",
    },
    async (AnyaBotV3, msg, { args }) => {
        if (!args[0]) {
            return {
                executed: false,
                metadata: await msg.reply("❗ Where's the mediafire file url?")
            };
        }
        
        const mfRegex = /https?:\/\/(www\.)?mediafire\.com\/file\/[a-zA-Z0-9_-]+/i;
        if (!mfRegex.test(args[0])) {
            return {
                executed: false,
                metadata: await msg.reply("❌ Invalid mediafire url! Please provide a valid file link.")
            };
        }

        const { key } = await msg.reply(Cg.RESPONSE.wait);
        const url = args[0];
        const res = await mediafireDl(url);
        
        if (!res.status) {
            const errorMessage = res.message.includes('HTTP Error: 404') || res.message.includes('Could not find')
                ? "❌ No file found or link is dead!" 
                : `${Cg.RESPONSE.error}\n\n${res.message}`;

            return {
                executed: false,
                metadata: await msg.edit(errorMessage, { key })
            };
        }
        
        const metadata = await AnyaBotV3.sendMessage(msg.chat, {
            document: { url: res.directLink },
            caption: "> " + Cg.FOOTER,
            fileName: res.filename,
            mimetype: res.mimeType
        }, { 
            quoted: msg
        });
        
        await msg.delete(key);
        
        return {
            executed: true,
            metadata,
            usePremiumCredit: 1
        };
    }
  ),

  cmd({
        name: "yts",
        alias: ["ytsearch", "searchyt", "ytfind"],
        react: "🔎",
        category: "downloader",
        exp: 50,
        usage: "query|url",
        premium: true,
        desc: "Search videos on YouTube or get download options for a specific video URL.",
    },
    async (AnyaBotV3, msg, { args }) => {
        if (!args[0]) return { executed: false, metadata: await msg.reply("Enter a query or URL to search!", { style: "bold" }) };
        
        const check = cooldownForSpecificCommands(msg.sender, "yts_limit");
        if (check?.cooldown) return { 
            executed: false, 
            metadata: await msg.reply(`_*YouTube Search Cooldown! 🧊*_\n\nLimit reached _(10 searches in 2 minutes)_.\nTry again after _*${check.time}*_.`) 
        };

        const q = args.join(" ");
        const parsed = YT_HELPER.parseInput(q);

        if (parsed.type === 'playlist') {
            return { 
                executed: false, 
                metadata: await msg.reply(`${Cg.RESPONSE.error}\n\nPlease use a specific video URL. Playlist downloading is not supported via this command.`) 
            };
        }

        if (parsed.type === 'video') {
            let vidInfo = await ytMaster.getVideoInfoV1(parsed.url);
            if (!vidInfo.success) vidInfo = await ytMaster.getVideoInfoV2(parsed.url);
            
            if (!vidInfo.success) return { 
                executed: false, 
                metadata: await msg.reply(`${Cg.RESPONSE.error}\n\n${vidInfo.error}`) 
            };

            let searchR = `*🎬 ${vidInfo.title}*\n\n\n_*Reply with a number to download:*_\n*1️⃣ Audio*\n*2️⃣ Video*\n*3️⃣ Audio - doc*\n*4️⃣ Video - doc*\n`;
            if (global.readmore) searchR += `${global.readmore}\n\n`;
            else searchR += `\n\n`;

            searchR += `> _${vidInfo.url}_\n> _qa3#23_\n`;
            if (vidInfo.channel) searchR += `> 👤 *Channel:* ${vidInfo.channel}\n`;

            let infoPart = [];
            if (vidInfo.views) infoPart.push(`👁️ ${typeof vidInfo.views === 'number' || !isNaN(vidInfo.views) ? func.formatNumbersCount(vidInfo.views) : vidInfo.views}`);
            if (vidInfo.duration) infoPart.push(`⏳ ${typeof vidInfo.duration === 'number' || !isNaN(vidInfo.duration) ? func.formatSecondsToClock(vidInfo.duration) : vidInfo.duration}`);
            if (vidInfo.ago) {
                try { infoPart.push(`📅 ${func.parseTimestamp(vidInfo.ago).dateNtime}`); } 
                catch (e) { infoPart.push(`📅 ${vidInfo.ago}`); }
            }

            if (infoPart.length) searchR += `> ${infoPart.join(" | ")}`;

            return {
                status: true,
                metadata: await AnyaBotV3.sendMessage(msg.chat, {
                    image: { url: vidInfo.thumbnail },
                    caption: searchR
                }, { quoted: msg })
            };
        }

        const { key } = await msg.reply(Cg.RESPONSE.wait);
        let results = await ytMaster.searchV2(q, 10);
        if (!results || results.success === false || results.length === 0) results = await ytMaster.searchV1(q, 10);
        if (!results || results.success === false || results.length === 0) {
            return { 
                status: false, 
                metadata: await msg.edit(`${Cg.RESPONSE.error}\n\nNo results found for your query.`, { key }) 
            };
        }
        let listMsg = `*🔎 YouTube Search Results for:* _${q}_\n\n`;
        for (let i = 0; i < results.length; i++) {
            listMsg += `*${i + 1}. ${results[i].title}*\n`;
            listMsg += `> _id: ${results[i].id}_\n`;
            listMsg += `> *${i + 1}.1* download video\n`;
            listMsg += `> *${i + 1}.2* download audio\n\n`;
        }
        return {
            status: true,
            metadata: await msg.edit(listMsg.trim() + "\n\n> _qa3#24_", { key })
        };
    }),

    cmd({
        name: "ytvurl",
        alias: ["ytv", "ytmp4", "ytvideo", "ytvq", "ytvquery"],
        react: "🎥",
        category: "downloader",
        exp: 50,
        usage: "url|query",
        premium: true,
        desc: "Download YouTube video using a specific link or search query.",
    },
    async (AnyaBotV3, msg, { args }) => {
        if (!args[0]) return { executed: false, metadata: await msg.reply("Enter a valid YouTube URL or search query!", { style: "bold" }) };
        
        const check = cooldownForSpecificCommands(msg.sender, "ytdl_limit");
        if (check?.cooldown) return { 
            executed: false, 
            metadata: await msg.reply(`_*Youtube-dl Cooldown! 🧊*_\n\nLimit reached _(5 downloads in 1 minutes)_.\nTry again after _*${check.time}*_.`) 
        };

        const inputStr = args.join(" ");
        const parsed = YT_HELPER.parseInput(inputStr);
        const { key } = await msg.reply(Cg.RESPONSE.wait);

        try {
            let targetUrl;
            if (parsed.type === 'video') {
                targetUrl = parsed.url;
            } else {
                let results = await ytMaster.searchV2(inputStr, 5);
                if (!results || results.success === false || results.length === 0) results = await ytMaster.searchV1(inputStr, 5);
                if (!results || results.success === false || results.length === 0) {
                    return { 
                        status: false, 
                        metadata: await msg.edit(`${Cg.RESPONSE.error}\n\nNo results found for your query.`, { key }) 
                    };
                }
                const randomVid = results[Math.floor(Math.random() * results.length)];
                targetUrl = YT_HELPER.makeVideoUrlFromId(randomVid.id);
            }

            const dlData = await ytMaster.download(targetUrl, 'video', '360p');
            if (!dlData.success) return { 
                status: false, 
                metadata: await msg.edit(`${Cg.RESPONSE.error}\n\n${dlData.error}`, { key }) 
            };

            await msg.edit(`_*Downloaded & sending...*_\n\n\`\`\`${dlData.title}\`\`\``, { key });

            let captionParts = [];
            if (dlData.channel && dlData.channel !== "Unknown Channel") captionParts.push(`👤 *Channel:* ${dlData.channel}`);
            if (dlData.views) captionParts.push(`👁️ ${typeof dlData.views === 'number' || !isNaN(dlData.views) ? func.formatNumbersCount(dlData.views) : dlData.views}`);
            if (dlData.duration) captionParts.push(`⏳ ${typeof dlData.duration === 'number' || !isNaN(dlData.duration) ? func.formatSecondsToClock(dlData.duration) : dlData.duration}`);
            if (dlData.sizeFormatted) captionParts.push(`📦 ${dlData.sizeFormatted}`);
            
            captionParts.push(`\n*🔗 :* ${dlData.url || `https://youtu.be/${dlData.id}`}`);

            const mediaSource = dlData.url ? { url: dlData.url } : dlData.buffer;

            const metadata = await AnyaBotV3.sendMessage(msg.chat, {
                video: mediaSource,
                caption: captionParts.length ? `> ${captionParts.join(" | ")}` : ""
            }, { quoted: msg });

            await msg.edit((dlData.title && dlData.title !== "Untitled Video") ? `*✅ Downloaded! :* ${dlData.title}` : Cg.RESPONSE.success, { key });

            return {
                status: true,
                metadata
            };
        } catch (err) {
            return {
                status: false,
                metadata: await msg.edit(`${Cg.RESPONSE.error}\n\n${err.message}`, { key })
            };
        }
    }),

    cmd({
        name: "ytaurl",
        alias: ["yta", "ytmp3", "ytaudio", "ytaq", "ytaquery"],
        react: "🎵",
        category: "downloader",
        exp: 50,
        usage: "url|query",
        premium: true,
        desc: "Download YouTube audio using a specific link or search query.",
    },
    async (AnyaBotV3, msg, { args }) => {
        if (!args[0]) return { executed: false, metadata: await msg.reply("Enter a valid YouTube URL or search query!", { style: "bold" }) };
        
        const check = cooldownForSpecificCommands(msg.sender, "ytdl_limit");
        if (check?.cooldown) return { 
            executed: false, 
            metadata: await msg.reply(`_*Youtube-dl Cooldown! 🧊*_\n\nLimit reached _(5 downloads in 1 minutes)_.\nTry again after _*${check.time}*_.`) 
        };

        const inputStr = args.join(" ");
        const parsed = YT_HELPER.parseInput(inputStr);
        const { key } = await msg.reply(Cg.RESPONSE.wait);

        try {
            let targetUrl;
            if (parsed.type === 'video') {
                targetUrl = parsed.url;
            } else {
                let results = await ytMaster.searchV2(inputStr, 5);
                if (!results || results.success === false || results.length === 0) results = await ytMaster.searchV1(inputStr, 5);
                if (!results || results.success === false || results.length === 0) {
                    return { 
                        status: false, 
                        metadata: await msg.edit(`${Cg.RESPONSE.error}\n\nNo results found for your query.`, { key }) 
                    };
                }
                const randomVid = results[Math.floor(Math.random() * results.length)];
                targetUrl = YT_HELPER.makeVideoUrlFromId(randomVid.id);
            }

            const dlData = await ytMaster.download(targetUrl, 'audio', '360p');
            if (!dlData.success) return { 
                status: false, 
                metadata: await msg.edit(`${Cg.RESPONSE.error}\n\n${dlData.error}`, { key }) 
            };

            let editTxt = `_*Downloaded & sending...*_\n\n\`\`\`${dlData.title}\`\`\`\n\n`;
            if (dlData.channel) editTxt += `> 👤 *Channel:* @${dlData.channel}\n`;
            
            let infoPart = [];
            if (dlData.views) infoPart.push(`👁️ ${typeof dlData.views === 'number' || !isNaN(dlData.views) ? func.formatNumbersCount(dlData.views) : dlData.views}`);
            if (dlData.duration) infoPart.push(`⏳ ${typeof dlData.duration === 'number' || !isNaN(dlData.duration) ? func.formatSecondsToClock(dlData.duration) : dlData.duration}`);
            if (dlData.sizeFormatted) infoPart.push(`📦 ${dlData.sizeFormatted}`);
            if (infoPart.length) editTxt += `> ${infoPart.join(" | ")}`;

            await msg.edit(editTxt, { key });

            const mediaSource = dlData.url ? { url: dlData.url } : dlData.buffer;

            const metadata = await AnyaBotV3.sendMessage(msg.chat, {
                audio: mediaSource,
                mimetype: 'audio/mpeg'
            }, { quoted: msg });

            const audioStatusMessage = `*✅ Downloaded!:* ${dlData.title}\n\n> *Channel:* ${dlData.channel || "Unknown"}\n> *Likes:* ${dlData.likes || "N/A"}`;
            await msg.edit(audioStatusMessage, { key });

            return {
                status: true,
                metadata
            };
        } catch (err) {
            return {
                status: false,
                metadata: await msg.edit(`${Cg.RESPONSE.error}\n\n${err.message}`, { key })
            };
        }
    }),

    /* ───────────────────────────── wattpaddl ───────────────────────────── */
    cmd(
      {
        name: "wattpaddl",
        alias: ["wpdl", "wattpadpdf"],
        react: "📖",
        category: "downloader",
        usage: "<wattpad story url | id>",
        exp: 40,
        desc: "Download a Wattpad story as a PDF (if within safe size limits) or return its direct read URL.",
      },
      async (AnyaBotV3, msg, { args, prefix, command }) => {
        const input = (args[0] || msg.quoted?.body || msg.quoted?.text || "").trim();
        if (!input) {
          return {
            executed: false,
            metadata: await msg.reply(`📖 Provide a Wattpad story URL or ID!\n\n> Example: \`${prefix + command} https://www.wattpad.com/story/123456\``),
          };
        }

        const waiting = await msg.reply(Cg.RESPONSE.wait);
        const res = await fetchWattpadStoryPdf(input);
        if (!res.ok) {
          return {
            executed: false,
            metadata: await msg.edit(`❎ ${res.error || "Could not load Wattpad story."}`, { key: waiting?.key }),
          };
        }

        const s = res.story;
        if (res.mode === "pdf" && res.pdfBuffer) {
          const caption = [
            `📚 *${s.title}*`,
            `❖ *Author :* ${s.author}`,
            `❖ *Exported :* \`${res.chaptersIncluded} chapters • ${res.pageCount} pages • ${(res.sizeBytes / 1024).toFixed(0)} KB\``,
            `> 🔗 ${s.url}`,
          ].join("\n");
          await msg.delete(waiting?.key).catch(() => {});
          const sent = await AnyaBotV3.sendMessage(
            msg.chat,
            {
              document: res.pdfBuffer,
              mimetype: "application/pdf",
              fileName: res.filename,
              caption,
            },
            { quoted: msg },
          );
          return { executed: true, metadata: sent };
        }

        const fallbackCaption = [
          `📚 *${s.title}*`,
          "",
          `❖ *Author :* ${s.author}`,
          `❖ *Parts :* \`${s.numParts}\`  •  👁️ ${s.readsFmt}  •  ⭐ ${s.votesFmt}`,
          ...(s.description ? ["", `> _${s.description}_`] : []),
          "",
          `ℹ️ _${res.reason}_`,
          `🔗 *Read on Wattpad :* ${s.url}`,
        ].join("\n");

        const cover = s.cover ? await downloadVerifiedImage(s.cover) : null;
        if (cover?.buffer) {
          await msg.delete(waiting?.key).catch(() => {});
          return {
            executed: true,
            metadata: await msg.reply({ image: cover.buffer, caption: fallbackCaption }, { quoted: msg }),
          };
        }

        return {
          executed: true,
          metadata: await msg.edit(fallbackCaption, { key: waiting?.key }),
        };
      },
    ),
];
