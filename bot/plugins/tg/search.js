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
  fetchWattpadStoryPdf,
  searchRingtones,
  searchWattpadStories,
  searchWeather,
  searchWikimediaImages,
  searchWikipedia,
} from "#services/search/index.js";
import { b, i, code, quote, esc, link, textFromQuotedOrArgs } from "#tg/utils.js";

/**
 * Sends a batch of 1–5 verified images on Telegram:
 *  - 1 image: single quoted photo with inline source button.
 *  - 2–5 images: native Telegram Media Group album quoting the user's command
 *    (with JSON-stringified `reply_parameters` for Telegraf 4.16.3 multipart safety)
 *    and automatic fallback to individual quoted photos if album upload fails.
 */
async function sendTelegramImageBatch(msg, batch, { headerTitle, query }) {
  if (batch.length === 1) {
    const item = batch[0];
    const caption = [
      headerTitle,
      "",
      `• ${b("Query :")} ${code(query)}`,
      ...(item.title && item.title !== query ? [`• ${b("Title :")} ${esc(item.title)}`] : []),
      ...(item.license ? [`• ${b("License :")} ${esc(item.license)}`] : []),
      ...(item.domain ? [`• ${b("Source :")} ${link(item.domain, item.source)}`] : []),
    ].join("\n");

    const sent = await msg.reply({
      photo: { source: item.buffer, filename: `image-1.${item.ext || "jpg"}` },
      caption,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🌐 Open Source", url: item.source }]],
      },
    });
    item.buffer = null;
    return sent;
  }

  const albumCaption = [
    `${headerTitle}  ${code(`${batch.length} images`)}`,
    `• ${b("Query :")} ${code(query)}`,
    "",
    ...batch.map((item, idx) => {
      const label = item.title && item.title !== query ? item.title : (item.domain || `Image ${idx + 1}`);
      return `${b(`${idx + 1}.`)} ${link(label.slice(0, 60), item.source)}`;
    }),
  ].join("\n");

  const media = batch.map((item, idx) => ({
    type: "photo",
    media: { source: item.buffer, filename: `image-${idx + 1}.${item.ext || "jpg"}` },
    ...(idx === 0 ? { caption: albumCaption.slice(0, 1020), parse_mode: "HTML" } : {}),
  }));

  try {
    const sentGroup = await msg.telegram.sendMediaGroup(msg.chat, media, {
      reply_parameters: JSON.stringify({
        message_id: Number(msg.id),
        allow_sending_without_reply: true,
      }),
    });
    for (const item of batch) item.buffer = null;
    return sentGroup?.[0] || null;
  } catch (err) {
    global.logIt?.warn?.(`[TG SEARCH] MediaGroup failed, sending individual quoted photos: ${err?.message || err}`, { label: "[TG]" });
    let lastSent = null;
    for (let idx = 0; idx < batch.length; idx++) {
      const item = batch[idx];
      const cap = [
        `${headerTitle}  ${code(`${idx + 1}/${batch.length}`)}`,
        `• ${b("Query :")} ${code(query)}`,
        ...(item.domain ? [`• ${b("Source :")} ${link(item.domain, item.source)}`] : []),
      ].join("\n");
      lastSent = await msg
        .reply({
          photo: { source: item.buffer, filename: `image-${idx + 1}.${item.ext || "jpg"}` },
          caption: cap,
          parse_mode: "HTML",
        })
        .catch(() => lastSent);
      item.buffer = null;
    }
    return lastSent;
  }
}


const RINGTONE_SESSION_TTL_MS = 10 * 60_000;
const MAX_RINGTONE_SESSIONS = 120;
const ringtoneSessions = new Map();
const wattpadSessions = new Map();

function saveWattpadSession(data) {
  const now = Date.now();
  for (const [k, v] of wattpadSessions.entries()) {
    if (now - v.createdAt > RINGTONE_SESSION_TTL_MS) wattpadSessions.delete(k);
  }
  while (wattpadSessions.size >= MAX_RINGTONE_SESSIONS) {
    const first = wattpadSessions.keys().next().value;
    if (first === undefined) break;
    wattpadSessions.delete(first);
  }
  const sid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  wattpadSessions.set(sid, { ...data, createdAt: now });
  return sid;
}

function saveRingtoneSession(data) {
  const now = Date.now();
  for (const [k, v] of ringtoneSessions.entries()) {
    if (now - v.createdAt > RINGTONE_SESSION_TTL_MS) ringtoneSessions.delete(k);
  }
  while (ringtoneSessions.size >= MAX_RINGTONE_SESSIONS) {
    const first = ringtoneSessions.keys().next().value;
    if (first === undefined) break;
    ringtoneSessions.delete(first);
  }
  const sid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  ringtoneSessions.set(sid, { ...data, createdAt: now });
  return sid;
}

export function formatWeatherTelegramHtml(w) {
  const locationLine = [w.city, w.region, w.country].filter(Boolean).join(", ");
  const windDirStr = w.windDeg !== null ? `${w.windDeg}° ${w.windDir}`.trim() : "N/A";
  const lines = [
    `${w.emoji} ${b(`WEATHER — ${w.city.toUpperCase()}`)}`,
    "",
    `📍 ${b("Location :")} ${esc(locationLine)}`,
    `🌐 ${b("Coords :")} ${code(`${w.lat.toFixed(2)}, ${w.lon.toFixed(2)}`)}`,
    `☁️ ${b("Condition :")} ${esc(w.conditionMain)} ${i(`(${w.conditionDesc})`)}`,
    "",
    `🌡️ ${b("Temperature")}`,
    `• Current : ${code(`${w.tempC}°C`)}  ${i(`(Feels like ${w.feelsLikeC}°C)`)}`,
    `• Min / Max : ${code(`${w.tempMinC}°C`)} / ${code(`${w.tempMaxC}°C`)}`,
    "",
    `💧 ${b("Atmosphere")}`,
    `• Humidity : ${code(`${w.humidityPct}%`)}  •  Clouds : ${code(`${w.cloudsPct}%`)}`,
    ...(w.pressureHpa !== null ? [`• Pressure : ${code(`${w.pressureHpa} hPa`)}${w.groundLevelHpa !== null ? `  ${i(`(Ground: ${w.groundLevelHpa} hPa)`)}` : ""}`] : []),
    ...(w.visibilityKm !== null ? [`• Visibility : ${code(`${w.visibilityKm} km`)}`] : []),
    "",
    `💨 ${b("Wind")}`,
    `• Speed : ${code(`${w.windSpeedMs} m/s`)}  •  Dir : ${code(windDirStr)}${w.windGustMs !== null ? `  •  Gust : ${code(`${w.windGustMs} m/s`)}` : ""}`,
    "",
    `🌞 ${b("Sun & Update")}`,
    `• Sunrise : ${code(w.sunrise)}  •  Sunset : ${code(w.sunset)}`,
    `• Updated : ${code(`${w.updateDate} ${w.updateTime} (${w.timezone})`)}`,
    "",
    quote(`Source: ${w.sourceLabel} • ${Cg.FOOTER}`),
  ];
  return lines.join("\n").trim();
}

export function formatImdbTelegramHtml(d) {
  const lines = [
    `🎬 ${b("IMDB ENGINE")}`,
    "",
    `❖ ${b("Title :")} ${esc(d.title)}`,
    `❖ ${b("Type :")} ${code(d.type)}${d.seasons && d.seasons !== "N/A" ? `  •  ${b("Seasons :")} ${code(d.seasons)}` : ""}`,
    `❖ ${b("Year :")} ${code(d.year)}  •  ${b("Rated :")} ${code(d.rated)}`,
    `❖ ${b("Released :")} ${esc(d.released)}  •  ${b("Runtime :")} ${code(d.runtime)}`,
    `❖ ${b("Genre :")} ${esc(d.genre)}`,
    `❖ ${b("Rating :")} 🌟 ${b(d.rating)}${d.votes && d.votes !== "N/A" ? ` ${i(`(${d.votes} votes)`)}` : ""}`,
    ...(d.language !== "N/A" ? [`❖ ${b("Language :")} ${esc(d.language)}`] : []),
    ...(d.country !== "N/A" ? [`❖ ${b("Country :")} ${esc(d.country)}`] : []),
    ...(d.awards !== "N/A" ? [`❖ ${b("Awards :")} ${esc(d.awards)}`] : []),
    ...(d.boxOffice !== "N/A" ? [`❖ ${b("Box Office :")} ${code(d.boxOffice)}`] : []),
    ...(d.production !== "N/A" ? [`❖ ${b("Production :")} ${esc(d.production)}`] : []),
    "",
    ...(d.director !== "N/A" ? [`👨🏻‍💻 ${b("Director :")} ${esc(d.director)}`] : []),
    ...(d.writer !== "N/A" ? [`✍🏻 ${b("Writer :")} ${esc(d.writer)}`] : []),
    ...(d.actors !== "N/A" ? [`🧑🏻‍💼 ${b("Actors :")} ${esc(d.actors)}`] : []),
    "",
    `📃 ${b("Plot :")}`,
    quote(d.plot),
  ];
  return lines.join("\n").trim();
}

export default [
  /* ───────────────────────────── wikipedia ───────────────────────────── */
  cmd(
    {
      name: "wikipedia",
      alias: ["wiki", "wp"],
      react: "📖",
      category: "search",
      platform: "TG",
      usage: "<query>",
      exp: 25,
      desc: "Search Wikipedia and fetch the article summary (with page thumbnail if available).",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `📖 ${b("What should I look up on Wikipedia?")}\n\n${quote(`Example: ${prefix + command} Albert Einstein`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchWikipedia(query);

      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${res.error || "No Wikipedia article found!"}`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const lines = [
        `📖 ${b("WIKIPEDIA")}`,
        "",
        `❖ ${b(res.title)}`,
        ...(res.description ? [i(res.description)] : []),
        "",
        quote(res.extract || "No summary available."),
      ];
      if (res.related?.length) {
        lines.push("", `💡 ${b("Related :")} ${esc(res.related.join(" • "))}`);
      }
      const caption = lines.join("\n").trim();
      const replyMarkup = {
        inline_keyboard: [[{ text: "🌐 Read Full Article", url: res.url }]],
      };

      let thumb = null;
      if (res.thumbnail) {
        thumb = await downloadVerifiedImage(res.thumbnail, { userAgent: BOT_USER_AGENT });
        if (!thumb && res.fallbackThumbnail) {
          thumb = await downloadVerifiedImage(res.fallbackThumbnail, { userAgent: BOT_USER_AGENT });
        }
      }

      if (thumb?.buffer) {
        await msg.delete(waiting).catch(() => {});
        try {
          const sentPhoto = await msg.reply({
            photo: { source: thumb.buffer, filename: `wiki.${thumb.ext || "jpg"}` },
            caption,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          });
          return { executed: true, metadata: sentPhoto };
        } catch {
          /* fall through to plain HTML result */
        }
      }

      const edited = await msg
        .edit(caption, {
          message_id: waiting.message_id,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: replyMarkup,
        })
        .catch(() =>
          msg.reply(caption, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_markup: replyMarkup,
          }),
        );
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────────────── wikimedia ───────────────────────────── */
  cmd(
    {
      name: "wikimedia",
      alias: ["wmedia", "wikiimg", "wikimage"],
      react: "🖼️",
      category: "search",
      platform: "TG",
      usage: "<query>",
      exp: 30,
      desc: "Search Wikimedia Commons images (sends up to 5 random images from top 8).",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `🖼️ ${b("Provide a keyword to search Wikimedia images!")}\n\n${quote(`Example: ${prefix + command} Taj Mahal`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchWikimediaImages(query, { limit: 16 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ No Wikimedia images found for your query!", {
            message_id: waiting.message_id,
          }),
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
          metadata: await msg.edit("❎ Found matches, but none of the images could be downloaded right now.", {
            message_id: waiting.message_id,
          }),
        };
      }

      await msg.delete(waiting).catch(() => {});
      const sent = await sendTelegramImageBatch(msg, batch, {
        headerTitle: `🖼️ ${b("WIKIMEDIA IMAGES")}`,
        query,
      });
      return { executed: true, metadata: sent };
    },
  ),

  /* ───────────────────────────── googleimg ───────────────────────────── */
  cmd(
    {
      name: "googleimg",
      alias: ["gimg", "gimage", "imgsearch"],
      react: "📸",
      category: "search",
      platform: "TG",
      usage: "<query>",
      exp: 30,
      desc: "Search images from the web with zero API key (sends up to 5 random images from top 8).",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `📸 ${b("Provide a keyword to search images!")}\n\n${quote(`Example: ${prefix + command} cyberpunk city neon`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchGoogleImages(query, { limit: 16 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ No images found for your query!", {
            message_id: waiting.message_id,
          }),
        };
      }

      const batch = await fetchVerifiedImageBatch(res.results, {
        maxPool: 8,
        pickCount: 5,
      });

      if (batch.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit("❎ Found image matches, but none could be fetched right now. Try another keyword!", {
            message_id: waiting.message_id,
          }),
        };
      }

      await msg.delete(waiting).catch(() => {});
      const sent = await sendTelegramImageBatch(msg, batch, {
        headerTitle: `📸 ${b("IMAGE SEARCH")}`,
        query,
      });
      return { executed: true, metadata: sent };
    },
  ),
  /* ───────────────────────────── lyrics ───────────────────────────── */
  cmd(
    {
      name: "lyrics",
      alias: ["lyric", "songlyrics"],
      react: "🎵",
      category: "search",
      platform: "TG",
      usage: "<song name>",
      exp: 25,
      desc: "Search and fetch full lyrics of a song.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `🎵 ${b("Provide a song name to search lyrics!")}\n\n${quote(`Example: ${prefix + command} Blinding Lights The Weeknd`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchLyrics(query);
      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${res.error || "Lyrics not found!"}`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const header = [
        `🎵 ${b("LYRICS")}`,
        "",
        `• ${b("Title :")} ${esc(res.title)}`,
        `• ${b("Artist :")} ${esc(res.artist)}`,
        ...(res.album ? [`• ${b("Album :")} ${esc(res.album)}`] : []),
        ...(res.duration ? [`• ${b("Duration :")} ${code(res.duration)}`] : []),
      ].join("\n");

      const safeLyrics = esc(res.lyrics.slice(0, 3500)) + (res.lyrics.length > 3500 ? "\n…" : "");
      const combined = `${header}\n\n${safeLyrics}`;
      const cover = res.artwork ? await downloadVerifiedImage(res.artwork) : null;

      if (cover?.buffer) {
        await msg.delete(waiting).catch(() => {});
        // tg/serialize.js automatically sends overflow text cleanly if caption > 1024 chars
        const sent = await msg.reply({
          photo: { source: cover.buffer, filename: `lyrics.${cover.ext || "jpg"}` },
          caption: combined,
          parse_mode: "HTML",
        });
        return { executed: true, metadata: sent };
      }

      const edited = await msg
        .edit(combined, { message_id: waiting.message_id, parse_mode: "HTML" })
        .catch(() => msg.html(combined));
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────────────── imdb ───────────────────────────── */
  cmd(
    {
      name: "imdb",
      alias: ["movie", "series", "film"],
      react: "🎬",
      category: "search",
      platform: "TG",
      usage: "<movie or show name>",
      exp: 25,
      desc: "Search IMDb for movies and TV series details, ratings, cast, and plot.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `🎬 ${b("Provide a movie or series name!")}\n\n${quote(`Example: ${prefix + command} Interstellar`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const d = await searchImdb(query);
      if (!d.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${d.error || "No IMDb match found!"}`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const caption = formatImdbTelegramHtml(d);
      const replyMarkup = d.url
        ? { inline_keyboard: [[{ text: "🎬 Open on IMDb", url: d.url }]] }
        : undefined;

      const poster = d.poster ? await downloadVerifiedImage(d.poster) : null;
      if (poster?.buffer) {
        await msg.delete(waiting).catch(() => {});
        const sent = await msg.reply({
          photo: { source: poster.buffer, filename: `imdb.${poster.ext || "jpg"}` },
          caption,
          parse_mode: "HTML",
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        return { executed: true, metadata: sent };
      }

      const edited = await msg
        .edit(caption, {
          message_id: waiting.message_id,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        })
        .catch(() =>
          msg.reply(caption, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          }),
        );
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────────────── weather ───────────────────────────── */
  cmd(
    {
      name: "weather",
      alias: ["forecast", "temp", "climate"],
      react: "🌦️",
      category: "search",
      platform: "TG",
      usage: "<city>",
      exp: 20,
      desc: "Get live weather conditions, temperature, wind, and sunrise/sunset for any city.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const city = textFromQuotedOrArgs(msg, args);
      if (!city) {
        return {
          executed: false,
          metadata: await msg.html(
            `🌦️ ${b("Provide a city name!")}\n\n${quote(`Example: ${prefix + command} Guwahati`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const w = await searchWeather(city);
      if (!w.ok) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ ${w.error || `City "${city}" not found!`}`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const safeCityCb = w.city.replace(/:/g, " ").slice(0, 32);
      const text = formatWeatherTelegramHtml(w);
      const markup = {
        inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `sr:wt:${msg.sender}:${safeCityCb}` }]],
      };

      const edited = await msg
        .edit(text, { message_id: waiting.message_id, parse_mode: "HTML", reply_markup: markup })
        .catch(() => msg.reply(text, { parse_mode: "HTML", reply_markup: markup }));
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────────────── ringtone ───────────────────────────── */
  cmd(
    {
      name: "ringtone",
      alias: ["ringtones", "rtone"],
      react: "🔔",
      category: "search",
      platform: "TG",
      usage: "<query>",
      exp: 25,
      desc: "Search and play ringtone audio previews with inline buttons.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `🔔 ${b("Provide a ringtone name to search!")}\n\n${quote(`Example: ${prefix + command} iPhone marimba`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchRingtones(query, { limit: 6 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ No ringtones found for "${query}"!`, {
            message_id: waiting.message_id,
          }),
        };
      }

      if (res.results.length === 1) {
        const chosen = res.results[0];
        const audio = await downloadRingtoneAudio(chosen.audio);
        if (!audio?.buffer) {
          return {
            executed: false,
            metadata: await msg.edit("❎ Could not download that ringtone audio right now.", {
              message_id: waiting.message_id,
            }),
          };
        }
        await msg.delete(waiting).catch(() => {});
        const sent = await msg.reply({
          audio: { source: audio.buffer, filename: `${chosen.title.replace(/[^\w\s-]/g, "").slice(0, 40) || "ringtone"}.${audio.ext}` },
          caption: `🔔 ${b(chosen.title)} ${chosen.artist ? i(`— ${chosen.artist}`) : ""}`,
          parse_mode: "HTML",
        });
        return { executed: true, metadata: sent };
      }

      const sid = saveRingtoneSession({ ownerId: String(msg.sender), query, results: res.results });
      const lines = [
        `🔔 ${b("RINGTONE SEARCH")}`,
        `• ${b("Query :")} ${code(query)}`,
        "",
        ...res.results.map(
          (r, idx) => `${b(`${idx + 1}.`)} ${esc(r.title)}${r.artist ? ` ${i(`(${r.artist})`)}` : ""}`,
        ),
        "",
        quote("Tap a number below to download & play the audio."),
      ];

      const numRow1 = res.results.slice(0, 3).map((_, idx) => ({
        text: `🔊 ${idx + 1}`,
        callback_data: `sr:rt:${sid}:${idx}`,
      }));
      const numRow2 = res.results.slice(3, 6).map((_, idx) => ({
        text: `🔊 ${idx + 4}`,
        callback_data: `sr:rt:${sid}:${idx + 3}`,
      }));
      const keyboard = [numRow1];
      if (numRow2.length) keyboard.push(numRow2);
      keyboard.push([{ text: "🗑️ Close", callback_data: `sr:rt:${sid}:close` }]);

      const text = lines.join("\n");
      const edited = await msg
        .edit(text, { message_id: waiting.message_id, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } })
        .catch(() => msg.reply(text, { parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } }));
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────────────── wattpad ───────────────────────────── */
  cmd(
    {
      name: "wattpad",
      alias: ["wpsearch", "wattpadsearch"],
      react: "📚",
      category: "search",
      platform: "TG",
      usage: "<story query>",
      exp: 25,
      desc: "Search Wattpad stories with direct links and one-tap PDF export.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const query = textFromQuotedOrArgs(msg, args);
      if (!query) {
        return {
          executed: false,
          metadata: await msg.html(
            `📚 ${b("Provide a story name to search on Wattpad!")}\n\n${quote(`Example: ${prefix + command} romance fantasy`)}`,
          ),
        };
      }

      const waiting = await msg.wa(Cg.RESPONSE.wait);
      const res = await searchWattpadStories(query, { limit: 6 });
      if (!res.ok || res.results.length === 0) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ No Wattpad stories found for "${query}"!`, {
            message_id: waiting.message_id,
          }),
        };
      }

      const sid = saveWattpadSession({ ownerId: String(msg.sender), query, results: res.results });
      const lines = [
        `📚 ${b("WATTPAD SEARCH")}`,
        `• ${b("Query :")} ${code(query)}  •  ${b("Found :")} ${code(String(res.results.length))}`,
        "",
      ];

      res.results.forEach((s, idx) => {
        const badge = s.completed ? "✅ Completed" : "📝 Ongoing";
        lines.push(
          `${b(`${idx + 1}.`)} ${link(s.title, s.url)}`,
          quote(`👤 ${s.author}  •  👁️ ${s.readsFmt}  •  ⭐ ${s.votesFmt}
📄 ${s.numParts} parts  •  ${badge}`),
          "",
        );
      });

      lines.push(quote(`Tap a number below to export as PDF (under safe limits) or run ${prefix}wattpaddl <url>.`));

      const row1 = res.results.slice(0, 3).map((_, idx) => ({
        text: `📥 PDF ${idx + 1}`,
        callback_data: `sr:wp:${sid}:${idx}`,
      }));
      const row2 = res.results.slice(3, 6).map((_, idx) => ({
        text: `📥 PDF ${idx + 4}`,
        callback_data: `sr:wp:${sid}:${idx + 3}`,
      }));
      const keyboard = [row1];
      if (row2.length) keyboard.push(row2);
      keyboard.push([{ text: "🗑️ Close", callback_data: `sr:wp:${sid}:close` }]);

      const text = lines.join("\n").trim();
      const edited = await msg
        .edit(text, {
          message_id: waiting.message_id,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: keyboard },
        })
        .catch(() =>
          msg.reply(text, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_markup: { inline_keyboard: keyboard },
          }),
        );
      return { executed: true, metadata: edited };
    },
  ),

  /* ───────────────────── search callbacks (weather refresh, ringtone & wattpad picker) ───────────────────── */
  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("sr:")) return;
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    const parts = data.split(":");
    const kind = parts[1];
    const tapperId = String(ctx.from?.id ?? "");
    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    if (kind === "wt") {
      const ownerId = parts[2];
      const city = parts.slice(3).join(":").trim();
      if (ownerId && ownerId !== tapperId) {
        return answer("⛔ Run /weather to check your own city!", false);
      }
      await answer("🔄 Refreshing weather...");
      const w = await searchWeather(city, { bypassCache: true });
      if (!w.ok) return;
      const text = formatWeatherTelegramHtml(w);
      await ctx.telegram
        .editMessageText(chatId, msgId, undefined, text, {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[{ text: "🔄 Refresh", callback_data: `sr:wt:${ownerId}:${city}` }]],
          },
        })
        .catch(() => {});
      return;
    }

    if (kind === "rt") {
      const sid = parts[2];
      const action = parts[3];
      const sess = ringtoneSessions.get(sid);
      if (!sess) return answer("⏳ Session expired — run /ringtone again.", true);
      if (sess.ownerId !== tapperId) return answer("⛔ Run /ringtone to search your own ringtones.", false);

      if (action === "close") {
        ringtoneSessions.delete(sid);
        await answer("🗑️ Closed");
        await ctx.telegram.deleteMessage(chatId, msgId).catch(() => {});
        return;
      }

      const idx = Number.parseInt(action, 10);
      const chosen = sess.results?.[idx];
      if (!chosen) return answer("⚠️ Invalid selection.", true);

      await answer(`🔔 Downloading "${chosen.title.slice(0, 30)}"...`);
      const audio = await downloadRingtoneAudio(chosen.audio);
      if (!audio?.buffer) {
        return ctx.telegram
          .sendMessage(chatId, `❎ Could not download audio for ${b(chosen.title)}. Try another number!`, {
            parse_mode: "HTML",
            reply_parameters: { message_id: msgId, allow_sending_without_reply: true },
          })
          .catch(() => {});
      }

      const safeFile = `${chosen.title.replace(/[^\w\s-]/g, "").slice(0, 40) || "ringtone"}.${audio.ext}`;
      await ctx.telegram
        .sendAudio(
          chatId,
          { source: audio.buffer, filename: safeFile },
          {
            caption: `🔔 ${b(chosen.title)}${chosen.artist ? ` ${i(`— ${chosen.artist}`)}` : ""}`,
            parse_mode: "HTML",
            title: chosen.title,
            performer: chosen.artist || undefined,
            reply_parameters: JSON.stringify({ message_id: msgId, allow_sending_without_reply: true }),
          },
        )
        .catch(() => {});
      return;
    }

    if (kind === "wp") {
      const sid = parts[2];
      const action = parts[3];
      const sess = wattpadSessions.get(sid);
      if (!sess) return answer("⏳ Session expired — run /wattpad again.", true);
      if (sess.ownerId !== tapperId) return answer("⛔ Run /wattpad to search your own stories.", false);

      if (action === "close") {
        wattpadSessions.delete(sid);
        await answer("🗑️ Closed");
        await ctx.telegram.deleteMessage(chatId, msgId).catch(() => {});
        return;
      }

      const idx = Number.parseInt(action, 10);
      const chosen = sess.results?.[idx];
      if (!chosen) return answer("⚠️ Invalid selection.", true);

      await answer(`📚 Exporting "${chosen.title.slice(0, 28)}"...`);
      const exp = await fetchWattpadStoryPdf(chosen.url);
      if (!exp.ok) {
        return ctx.telegram
          .sendMessage(chatId, `❎ ${esc(exp.error || "Failed to load Wattpad story.")}`, {
            parse_mode: "HTML",
            reply_parameters: { message_id: msgId, allow_sending_without_reply: true },
          })
          .catch(() => {});
      }

      const s = exp.story;
      if (exp.mode === "pdf" && exp.pdfBuffer) {
        const cap = [
          `📚 ${b(s.title)}`,
          `• ${b("Author :")} ${esc(s.author)}`,
          `• ${b("Exported :")} ${code(`${exp.chaptersIncluded} ch • ${exp.pageCount} pages • ${(exp.sizeBytes / 1024).toFixed(0)} KB`)}`,
        ].join("\n");
        await ctx.telegram
          .sendDocument(
            chatId,
            { source: exp.pdfBuffer, filename: exp.filename },
            {
              caption: cap,
              parse_mode: "HTML",
              reply_markup: { inline_keyboard: [[{ text: "📖 Read on Wattpad", url: s.url }]] },
              reply_parameters: JSON.stringify({ message_id: msgId, allow_sending_without_reply: true }),
            },
          )
          .catch(() => {});
        return;
      }

      const fallbackText = [
        `📚 ${b(s.title)}`,
        `• ${b("Author :")} ${esc(s.author)}  •  ${b("Parts :")} ${code(String(s.numParts))}`,
        "",
        quote(exp.reason || "Read this story directly on Wattpad."),
      ].join("\n");
      await ctx.telegram
        .sendMessage(chatId, fallbackText, {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: [[{ text: "📖 Read on Wattpad", url: s.url }]] },
          reply_parameters: { message_id: msgId, allow_sending_without_reply: true },
        })
        .catch(() => {});
    }
  }),
];

