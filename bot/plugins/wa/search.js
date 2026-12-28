import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import {
  BOT_USER_AGENT,
  downloadRingtoneAudio,
  downloadVerifiedImage,
  fetchVerifiedImageBatch,
  searchGoogleImages,
  searchImdb,
  searchLyrics,
  searchRingtones,
  searchWattpadStories,
  searchWeather,
  searchWikimediaImages,
  searchWikipedia,
} from "#services/search/index.js";

function getQuery(msg, args) {
  return (args.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "").trim();
}

export default [
  cmd({
    on: "category",
    category: "search",
    category_symbol: "🔎",
    commands_symbol: "🌐",
    category_desc:
      "This category includes the commands used for images/videos/data search on the internet.",
  }),

  /* ───────────────────────────── wikipedia ───────────────────────────── */
  cmd(
    {
      name: "wikipedia",
      alias: ["wiki", "wp"],
      react: "📖",
      category: "search",
      usage: "<query>",
      exp: 25,
      desc: "Search Wikipedia and fetch the article summary (with page thumbnail if available).",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`📖 Provide a topic to search on Wikipedia!\n\n> Example: \`${prefix + command} Albert Einstein\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchWikipedia(query);

      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${res.error || "No Wikipedia article found!"}`, { key: waiting?.key }),
        };
      }

      const lines = [
        `📖 *WIKIPEDIA*`,
        "",
        `❖ *Title :* ${res.title}`,
        ...(res.description ? [`❖ *About :* _${res.description}_`] : []),
        "",
        res.extract || "No summary available.",
        "",
        `> 🔗 *Read More :* ${res.url}`,
      ];
      if (res.related?.length) {
        lines.push(`> 💡 *Related :* ${res.related.join(" • ")}`);
      }
      const caption = lines.join("\n").trim();

      let thumb = null;
      if (res.thumbnail) {
        thumb = await downloadVerifiedImage(res.thumbnail, { userAgent: BOT_USER_AGENT });
        if (!thumb && res.fallbackThumbnail) {
          thumb = await downloadVerifiedImage(res.fallbackThumbnail, { userAgent: BOT_USER_AGENT });
        }
      }

      if (thumb?.buffer) {
        await msg.delete(waiting?.key).catch(() => {});
        return {
          executed: true,
          metadata: await msg.reply({ image: thumb.buffer, caption }, { quoted: msg }),
        };
      }

      return {
        executed: true,
        metadata: await msg.edit(caption, { key: waiting?.key }),
      };
    },
  ),

  /* ───────────────────────────── wikimedia ───────────────────────────── */
  cmd(
    {
      name: "wikimedia",
      alias: ["wmedia", "wikiimg", "wikimage"],
      react: "🖼️",
      category: "search",
      usage: "<query>",
      exp: 30,
      desc: "Search Wikimedia Commons images (sends up to 5 random images from top 8).",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🖼️ Provide a keyword to search Wikimedia images!\n\n> Example: \`${prefix + command} Taj Mahal\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchWikimediaImages(query, { limit: 16 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ No Wikimedia images found for your query!", { key: waiting?.key }),
        };
      }

      const batch = await fetchVerifiedImageBatch(res.results, {
        maxPool: 8,
        pickCount: 5,
        userAgent: BOT_USER_AGENT,
      });

      if (batch.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ Found matches, but none of the images could be downloaded right now.", { key: waiting?.key }),
        };
      }

      await msg.delete(waiting?.key).catch(() => {});

      let lastSent = null;
      for (let idx = 0; idx < batch.length; idx++) {
        const item = batch[idx];
        const caption = [
          `🖼️ *WIKIMEDIA*  \`[${idx + 1}/${batch.length}]\``,
          "",
          `❖ *Title :* ${item.title}`,
          ...(item.license ? [`❖ *License :* ${item.license}`] : []),
          `> 🔗 ${item.source}`,
        ].join("\n");

        // Always quote the user's command message so images never get lost in group chats
        lastSent = await msg.reply({ image: item.buffer, caption }, { quoted: msg });
        item.buffer = null; // Release RAM immediately on 512 MB hosts
      }

      return { executed: true, metadata: lastSent };
    },
  ),

  /* ───────────────────────────── googleimg ───────────────────────────── */
  cmd(
    {
      name: "googleimg",
      alias: ["gimg", "gimage", "imgsearch"],
      react: "📸",
      category: "search",
      usage: "<query>",
      exp: 30,
      desc: "Search images from the web with zero API key (sends up to 5 random images from top 8).",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`📸 Provide a keyword to search images!\n\n> Example: \`${prefix + command} cyberpunk city neon\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchGoogleImages(query, { limit: 16 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ No images found for your query!", { key: waiting?.key }),
        };
      }

      const batch = await fetchVerifiedImageBatch(res.results, {
        maxPool: 8,
        pickCount: 5,
      });

      if (batch.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ Found image matches, but none could be fetched right now. Try another keyword!", { key: waiting?.key }),
        };
      }

      await msg.delete(waiting?.key).catch(() => {});

      let lastSent = null;
      for (let idx = 0; idx < batch.length; idx++) {
        const item = batch[idx];
        const caption = [
          `📸 *IMAGE SEARCH*  \`[${idx + 1}/${batch.length}]\``,
          "",
          `❖ *Query :* ${query}`,
          ...(item.domain ? [`❖ *Source :* ${item.domain}`] : []),
          `> 🔗 ${item.source}`,
        ].join("\n");

        // Always quote the user's command message so images stay anchored to the request
        lastSent = await msg.reply({ image: item.buffer, caption }, { quoted: msg });
        item.buffer = null;
      }

      return { executed: true, metadata: lastSent };
    },
  ),
  /* ───────────────────────────── lyrics ───────────────────────────── */
  cmd(
    {
      name: "lyrics",
      alias: ["lyric", "songlyrics"],
      react: "🎵",
      category: "search",
      usage: "<song name>",
      exp: 25,
      desc: "Search and fetch full lyrics of a song.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🎵 Provide a song name to search lyrics!\n\n> Example: \`${prefix + command} Blinding Lights The Weeknd\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchLyrics(query);
      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${res.error || "Lyrics not found!"}`, { key: waiting?.key }),
        };
      }

      const header = [
        `🎵 *LYRICS*`,
        "",
        `❖ *Title :* ${res.title}`,
        `❖ *Artist :* ${res.artist}`,
        ...(res.album ? [`❖ *Album :* ${res.album}`] : []),
        ...(res.duration ? [`❖ *Duration :* ${res.duration}`] : []),
      ].join("\n");

      const fullText = `${header}\n\n${res.lyrics}\n\n> ${Cg.FOOTER}`.trim();
      const cover = res.artwork ? await downloadVerifiedImage(res.artwork) : null;

      if (cover?.buffer && fullText.length <= 3600) {
        await msg.delete(waiting?.key).catch(() => {});
        return {
          executed: true,
          metadata: await msg.reply({ image: cover.buffer, caption: fullText }, { quoted: msg }),
        };
      }

      if (cover?.buffer) {
        await msg.delete(waiting?.key).catch(() => {});
        await msg.reply({ image: cover.buffer, caption: header }, { quoted: msg });
        return {
          executed: true,
          metadata: await msg.reply(`${res.lyrics.slice(0, 3900)}\n\n> ${Cg.FOOTER}`, { quoted: msg }),
        };
      }

      return {
        executed: true,
        metadata: await msg.edit(fullText.slice(0, 4000), { key: waiting?.key }),
      };
    },
  ),

  /* ───────────────────────────── imdb ───────────────────────────── */
  cmd(
    {
      name: "imdb",
      alias: ["movie", "series", "film"],
      react: "🎬",
      category: "search",
      usage: "<movie or show name>",
      exp: 25,
      desc: "Search IMDb for movies and TV series details, ratings, cast, and plot.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🎬 Provide a movie or series name!\n\n> Example: \`${prefix + command} Interstellar\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const d = await searchImdb(query);
      if (!d.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${d.error || "No IMDb match found!"}`, { key: waiting?.key }),
        };
      }

      const lines = [
        `🎬 *IMDB ENGINE*`,
        "",
        `❖ *Title :* ${d.title}`,
        `❖ *Type :* ${d.type}${d.seasons && d.seasons !== "N/A" ? `  •  *Seasons :* ${d.seasons}` : ""}`,
        `❖ *Year :* ${d.year}  •  *Rated :* ${d.rated}`,
        `❖ *Released :* ${d.released}`,
        `❖ *Runtime :* ${d.runtime}`,
        `❖ *Genre :* ${d.genre}`,
        `❖ *Rating :* 🌟 ${d.rating}${d.votes && d.votes !== "N/A" ? ` (${d.votes} votes)` : ""}`,
        ...(d.language !== "N/A" ? [`❖ *Language :* ${d.language}`] : []),
        ...(d.country !== "N/A" ? [`❖ *Country :* ${d.country}`] : []),
        ...(d.awards !== "N/A" ? [`❖ *Awards :* ${d.awards}`] : []),
        ...(d.boxOffice !== "N/A" ? [`❖ *Box Office :* ${d.boxOffice}`] : []),
        ...(d.production !== "N/A" ? [`❖ *Production :* ${d.production}`] : []),
        "",
        ...(d.director !== "N/A" ? [`👨🏻‍💻 *Director :* ${d.director}`] : []),
        ...(d.writer !== "N/A" ? [`✍🏻 *Writer :* ${d.writer}`] : []),
        ...(d.actors !== "N/A" ? [`🧑🏻‍💼 *Actors :* ${d.actors}`] : []),
        "",
        `📃 *Plot :*`,
        `> ${d.plot}`,
        ...(d.url ? ["", `🔗 ${d.url}`] : []),
        "",
        `> ${Cg.FOOTER}`,
      ];
      const caption = lines.join("\n").trim();

      const poster = d.poster ? await downloadVerifiedImage(d.poster) : null;
      if (poster?.buffer) {
        await msg.delete(waiting?.key).catch(() => {});
        return {
          executed: true,
          metadata: await msg.reply({ image: poster.buffer, caption }, { quoted: msg }),
        };
      }

      return {
        executed: true,
        metadata: await msg.edit(caption, { key: waiting?.key }),
      };
    },
  ),

  /* ───────────────────────────── weather ───────────────────────────── */
  cmd(
    {
      name: "weather",
      alias: ["forecast", "temp", "climate"],
      react: "🌦️",
      category: "search",
      usage: "<city>",
      exp: 20,
      desc: "Get live weather conditions, temperature, wind, and sunrise/sunset for any city.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const city = getQuery(msg, args);
      if (!city) {
        return {
          executed: false,
          metadata: await msg.reply(`🌦️ Provide a city name!\n\n> Example: \`${prefix + command} Guwahati\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const w = await searchWeather(city);
      if (!w.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${w.error || `City "${city}" not found!`}`, { key: waiting?.key }),
        };
      }

      const locationLine = [w.city, w.region, w.country].filter(Boolean).join(", ");
      const windDirStr = w.windDeg !== null ? `${w.windDeg}° ${w.windDir}`.trim() : "N/A";
      const lines = [
        `${w.emoji} *WEATHER REPORT — ${w.city.toUpperCase()}*`,
        "",
        `📍 *Location :* ${locationLine}`,
        `🌐 *Coords :* \`${w.lat.toFixed(2)}, ${w.lon.toFixed(2)}\``,
        `☁️ *Condition :* ${w.conditionMain} _(${w.conditionDesc})_`,
        "",
        `🌡️ *Temperature*`,
        `• Current : \`${w.tempC}°C\`  _(Feels like ${w.feelsLikeC}°C)_`,
        `• Min / Max : \`${w.tempMinC}°C\` / \`${w.tempMaxC}°C\``,
        "",
        `💧 *Atmosphere*`,
        `• Humidity : \`${w.humidityPct}%\`  •  Clouds : \`${w.cloudsPct}%\``,
        ...(w.pressureHpa !== null ? [`• Pressure : \`${w.pressureHpa} hPa\`${w.groundLevelHpa !== null ? `  _(Ground: ${w.groundLevelHpa} hPa)_` : ""}`] : []),
        ...(w.visibilityKm !== null ? [`• Visibility : \`${w.visibilityKm} km\``] : []),
        "",
        `💨 *Wind*`,
        `• Speed : \`${w.windSpeedMs} m/s\`  •  Dir : \`${windDirStr}\`${w.windGustMs !== null ? `  •  Gust : \`${w.windGustMs} m/s\`` : ""}`,
        "",
        `🌞 *Sun & Time*`,
        `• Sunrise : \`${w.sunrise}\`  •  Sunset : \`${w.sunset}\``,
        `• Updated : \`${w.updateDate} ${w.updateTime} (${w.timezone})\``,
        "",
        `> Source: ${w.sourceLabel} • ${Cg.FOOTER}`,
      ];

      return {
        executed: true,
        metadata: await msg.edit(lines.join("\n").trim(), { key: waiting?.key }),
      };
    },
  ),

  /* ───────────────────────────── ringtone ───────────────────────────── */
  cmd(
    {
      name: "ringtone",
      alias: ["ringtones", "rtone"],
      react: "🔔",
      category: "search",
      usage: "<query>",
      exp: 25,
      desc: "Search and play ringtone audio previews.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      // Support quick-reply pick: `.ringtone --pick <index> <query>`
      let pickIndex = null;
      const cleanArgs = [];
      for (let idx = 0; idx < args.length; idx++) {
        if (/^--pick$/i.test(args[idx]) && args[idx + 1]) {
          pickIndex = Number.parseInt(args[++idx], 10);
        } else {
          cleanArgs.push(args[idx]);
        }
      }

      const query = (cleanArgs.join(" ").trim() || msg.quoted?.body || msg.quoted?.text || "").trim();
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🔔 Provide a ringtone name to search!\n\n> Example: \`${prefix + command} iPhone marimba\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchRingtones(query, { limit: 6 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ No ringtones found for "${query}"!`, { key: waiting?.key }),
        };
      }

      if (pickIndex !== null || res.results.length === 1) {
        const chosenIdx = pickIndex !== null ? Math.max(0, Math.min(res.results.length - 1, pickIndex - 1)) : 0;
        const chosen = res.results[chosenIdx];
        const audio = await downloadRingtoneAudio(chosen.audio);
        if (!audio?.buffer) {
          return {
            executed: false,
            metadata: await msg.edit(`❎ Could not download audio for *${chosen.title}*. Try another result!`, { key: waiting?.key }),
          };
        }
        await msg.delete(waiting?.key).catch(() => {});
        const sent = await msg.reply(
          {
            audio: audio.buffer,
            mimetype: audio.mime,
            fileName: `${chosen.title.replace(/[^\w\s-]/g, "").slice(0, 40) || "ringtone"}.${audio.ext}`,
          },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      }

      const lines = [
        `🔔 *RINGTONE SEARCH*`,
        `❖ *Query :* \`${query}\``,
        "",
        ...res.results.map(
          (r, i) => `*${i + 1}.* ${r.title}${r.artist ? ` _(${r.artist})_` : ""}`,
        ),
        "",
        `_*Reply with a number (1–${res.results.length}) to get the audio:*_`,
        `> _qa3#58_`,
      ];

      return {
        executed: true,
        metadata: await msg.edit(lines.join("\n"), { key: waiting?.key }),
      };
    },
  ),

  /* ───────────────────────────── wattpad ───────────────────────────── */
  cmd(
    {
      name: "wattpad",
      alias: ["wpsearch", "wattpadsearch"],
      react: "📚",
      category: "search",
      usage: "<story query>",
      exp: 25,
      desc: "Search Wattpad stories with direct read URLs and quick PDF export.",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const query = getQuery(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`📚 Provide a story name to search on Wattpad!\n\n> Example: \`${prefix + command} romance fantasy\``),
        };
      }

      const waiting = await msg.reply(Cg.RESPONSE.wait);
      const res = await searchWattpadStories(query, { limit: 6 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ No Wattpad stories found for "${query}"!`, { key: waiting?.key }),
        };
      }

      const lines = [
        `📚 *WATTPAD SEARCH*`,
        `❖ *Query :* \`${query}\`   •   *Found :* \`${res.results.length}\``,
        "",
      ];

      res.results.forEach((s, idx) => {
        const badge = s.completed ? "✅ Completed" : "📝 Ongoing";
        lines.push(
          `*${idx + 1}. ${s.title}*`,
          `> 👤 *Author :* ${s.author}  •  👁️ ${s.readsFmt}  •  ⭐ ${s.votesFmt}`,
          `> 📄 *Parts :* ${s.numParts}  •  ${badge}`,
          `> 🔗 ${s.url}`,
          "",
        );
      });

      lines.push(
        `_*Reply with a number (1–${res.results.length}) to export as PDF (or get story link):*_`,
        `> _Or run \`${prefix}wattpaddl <url>\`_`,
        `> _qa3#59_`,
      );

      return {
        executed: true,
        metadata: await msg.edit(lines.join("\n").trim(), { key: waiting?.key }),
      };
    },
  ),
];

