process.env.YTDL_NO_UPDATE ||= "1";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import sharp from "sharp";
import Cg from "../../config.js";
if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
import { TEMP_DIR } from "#core/paths.js";
import { YT_HELPER, ytMaster } from "./index.js";

const INNERTUBE_CLIENTS = [
  {
    name: "IOS",
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    ctx: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "US",
    },
  },
  {
    name: "ANDROID_TESTSUITE",
    ua: "com.google.android.youtube/19.29.37 (Linux; U; Android 11) gzip",
    ctx: {
      clientName: "ANDROID_TESTSUITE",
      clientVersion: "1.9",
      androidSdkVersion: 30,
      osName: "Android",
      osVersion: "11",
      hl: "en",
      gl: "US",
    },
  },
  {
    name: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
    ua: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
    ctx: {
      clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
      clientVersion: "2.0",
      hl: "en",
      gl: "US",
    },
    extra: { thirdParty: { embedUrl: "https://www.youtube.com/" } },
  },
];

let cachedScClientId = null;
let cachedScClientIdAt = 0;

export function extractYoutubeId(input) {
  const s = String(input || "").trim();
  const parsed = YT_HELPER?.parseInput ? YT_HELPER.parseInput(s) : null;
  if (parsed?.type === "video" && parsed?.url) {
    const m = parsed.url.match(/[?&]v=([a-zA-Z0-9_-]{11})/) || parsed.url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[1];
  }
  const m = s.match(/(?:youtube\.com\/(?:watch\?.*?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  return null;
}

export async function searchYoutubeFast(query, limit = 5) {
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        query,
        context: {
          client: { clientName: "WEB", clientVersion: "2.20241126.01.00", hl: "en", gl: "US" },
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const json = await res.json();
      const contents =
        json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
      const items = [];
      for (const sec of contents) {
        for (const c of sec?.itemSectionRenderer?.contents || []) {
          const v = c?.videoRenderer;
          if (!v?.videoId) continue;
          const title = v.title?.runs?.map((r) => r.text).join("") || v.title?.simpleText || "";
          const channel = v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "";
          const duration = v.lengthText?.simpleText || "";
          const thumbs = v.thumbnail?.thumbnails || [];
          const thumbnail = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
          items.push({ id: v.videoId, title, channel, duration, thumbnail });
          if (items.length >= limit) return items;
        }
      }
      if (items.length) return items;
    }
  } catch {
    // fallback below
  }

  let results = await ytMaster.searchV2(query, limit).catch(() => null);
  if (!results || results.success === false || !results.length) {
    results = await ytMaster.searchV1(query, limit).catch(() => null);
  }
  if (!Array.isArray(results)) return [];
  return results.slice(0, limit);
}

function formatSeconds(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return "";
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function cleanTrackQuery(raw) {
  return String(raw || "")
    .replace(/\((?:official\s*(?:music\s*)?video|lyric\s*video|lyrics|audio|hd|4k|visualizer)\)/gi, "")
    .replace(/\[(?:official|lyrics|audio|mv|hd)\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function withTimeout(promise, ms, label = "Operation timed out") {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function transcodeSourceToMp3(inputSource, { isHlsUrl = false, inputExt = "m4a" } = {}) {
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const outPath = path.resolve(TEMP_DIR, `ytout_${id}.mp3`);
  const inPath = Buffer.isBuffer(inputSource) ? path.resolve(TEMP_DIR, `ytin_${id}.${inputExt}`) : null;
  try {
    if (inPath) await fs.writeFile(inPath, inputSource);
    await new Promise((resolve, reject) => {
      const proc = ffmpeg(inPath || inputSource);
      if (isHlsUrl) {
        proc.inputOptions(["-protocol_whitelist", "file,http,https,tcp,tls,crypto"]);
      }
      proc
        .noVideo()
        .audioCodec("libmp3lame")
        .audioBitrate(128)
        .audioFrequency(44100)
        .format("mp3")
        .on("end", resolve)
        .on("error", reject)
        .save(outPath);
    });
    const mp3 = await fs.readFile(outPath);
    if (!mp3.length) throw new Error("Empty MP3 after conversion");
    return mp3;
  } finally {
    if (inPath) await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

async function fetchValidAudioBuffer(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      Accept: "*/*",
      ...headers,
    },
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ctype = String(res.headers.get("content-type") || "").toLowerCase();
  if (ctype.includes("text/html") || ctype.includes("application/json")) {
    throw new Error(`Invalid audio response (${ctype})`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length < 4096) throw new Error(`Downloaded file too small (${buf.length} bytes)`);
  if (buf.length > 65 * 1024 * 1024) throw new Error("Audio exceeds 65 MB WhatsApp limit");
  return { buf, ctype };
}

export async function fetchThumbnailBuffer(url) {
  if (!url) return Cg.THUMBNAIL;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return Cg.THUMBNAIL;
    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.length <= 512) return Cg.THUMBNAIL;
    return await sharp(raw)
      .resize(300, 300, { fit: "cover" })
      .jpeg({ quality: 80 })
      .toBuffer()
      .catch(() => raw);
  } catch {
    return Cg.THUMBNAIL;
  }
}

async function getSoundCloudClientId(forceRefresh = false) {
  if (!forceRefresh && cachedScClientId && Date.now() - cachedScClientIdAt < 30 * 60 * 1000) {
    return cachedScClientId;
  }
  const htmlRes = await fetch("https://soundcloud.com", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    signal: AbortSignal.timeout(10000),
  });
  if (!htmlRes.ok) throw new Error(`SoundCloud home HTTP ${htmlRes.status}`);
  const html = await htmlRes.text();
  const scripts = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js/g)].map((m) => m[0]);
  for (const sUrl of scripts.slice(-5).reverse()) {
    try {
      const js = await (await fetch(sUrl, { signal: AbortSignal.timeout(8000) })).text();
      const match = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{20,64})"/);
      if (match) {
        cachedScClientId = match[1];
        cachedScClientIdAt = Date.now();
        return cachedScClientId;
      }
    } catch {
      // try next bundle
    }
  }
  throw new Error("SoundCloud client_id unavailable");
}

function scoreSoundCloudTrack(track, wantRemix) {
  if (!track?.media?.transcodings?.length || track.policy === "SNIP") return -1;
  const dur = Number(track.duration || 0);
  if (dur < 45000 || dur > 25 * 60 * 1000) return -1;
  let score = track.policy === "ALLOW" ? 50 : 10;
  const titleLower = String(track.title || "").toLowerCase();
  if (!wantRemix && /(slowed|reverb|8d|nightcore|sped up|speed up|tik\s*tok|remix|cover|karaoke|instrumental|loop)/i.test(titleLower)) {
    score -= 30;
  }
  if (track.media.transcodings.some((t) => t.format?.protocol === "progressive")) score += 20;
  if (Number(track.playback_count || 0) > 10000) score += 10;
  return score;
}

export async function searchSoundCloudAudio(query) {
  const cleanQ = cleanTrackQuery(query);
  if (!cleanQ) return { success: false, error: "Empty SoundCloud query" };
  let cid = await getSoundCloudClientId(false);
  let srRes = await fetch(
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(cleanQ)}&client_id=${cid}&limit=12`,
    { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) },
  );
  if (srRes.status === 401 || srRes.status === 403) {
    cid = await getSoundCloudClientId(true);
    srRes = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(cleanQ)}&client_id=${cid}&limit=12`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) },
    );
  }
  if (!srRes.ok) throw new Error(`SoundCloud search HTTP ${srRes.status}`);
  const data = await srRes.json();
  const wantRemix = /(slowed|reverb|8d|nightcore|remix|instrumental|cover|sped up)/i.test(cleanQ);
  const candidates = (data?.collection || [])
    .map((t) => ({ t, score: scoreSoundCloudTrack(t, wantRemix) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  for (const { t } of candidates) {
    const transcodings = [
      ...t.media.transcodings.filter((x) => x.format?.protocol === "progressive"),
      ...t.media.transcodings.filter((x) => x.format?.protocol === "hls" && String(x.format?.mime_type).includes("mpeg")),
      ...t.media.transcodings.filter((x) => x.format?.protocol === "hls"),
    ];
    for (const tr of transcodings) {
      try {
        const res = await fetch(`${tr.url}?client_id=${cid}`, {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const json = await res.json().catch(() => ({}));
        if (!json?.url) continue;

        let buffer;
        if (tr.format?.protocol === "progressive") {
          const dl = await fetchValidAudioBuffer(json.url, { "User-Agent": "Mozilla/5.0" });
          buffer = dl.ctype.includes("mpeg")
            ? dl.buf
            : await transcodeSourceToMp3(dl.buf, { inputExt: "m4a" });
        } else {
          buffer = await transcodeSourceToMp3(json.url, { isHlsUrl: true });
        }

        if (!buffer?.length || buffer.length < 4096) continue;
        const artwork = String(t.artwork_url || t.user?.avatar_url || "").replace("-large", "-t500x500");
        return {
          success: true,
          source: "soundcloud-v2",
          videoId: String(t.id),
          url: t.permalink_url || `https://soundcloud.com`,
          title: t.title || cleanQ,
          channel: t.user?.username || Cg.BOT_NAME,
          duration: formatSeconds(Math.round((t.duration || 0) / 1000)),
          thumbnail: artwork || "",
          buffer,
        };
      } catch {
        // try next transcoding or track
      }
    }
  }
  return { success: false, error: "No playable SoundCloud audio found" };
}

export async function searchAudiusAudio(query) {
  const cleanQ = cleanTrackQuery(query);
  if (!cleanQ) return { success: false, error: "Empty Audius query" };
  const res = await fetch(
    `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(cleanQ)}&app_name=ANYEN`,
    { signal: AbortSignal.timeout(9000) },
  );
  if (!res.ok) throw new Error(`Audius HTTP ${res.status}`);
  const json = await res.json();
  const tracks = (json?.data || []).filter((t) => t?.id && Number(t.duration || 0) >= 30);
  for (const t of tracks.slice(0, 3)) {
    try {
      const streamUrl = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(t.id)}/stream?app_name=ANYEN`;
      const { buf } = await fetchValidAudioBuffer(streamUrl);
      const thumb = t.artwork?.["480x480"] || t.artwork?.["150x150"] || "";
      return {
        success: true,
        source: "audius",
        videoId: String(t.id),
        url: t.permalink ? `https://audius.co${t.permalink}` : streamUrl,
        title: t.title || cleanQ,
        channel: t.user?.name || t.user?.handle || Cg.BOT_NAME,
        duration: formatSeconds(t.duration),
        thumbnail: thumb,
        buffer: buf,
      };
    } catch {
      // try next track
    }
  }
  return { success: false, error: "No Audius stream available" };
}

export async function searchItunesMeta(query, limit = 5) {
  const cleanQ = cleanTrackQuery(query);
  if (!cleanQ) return [];
  try {
    const r = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQ)}&limit=${limit}&entity=song`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (!r.ok) return [];
    const data = await r.json();
    return (data?.results || []).map((t) => ({
      title: `${t.artistName || "Unknown"} - ${t.trackName || cleanQ}`,
      trackName: t.trackName || cleanQ,
      artist: t.artistName || "Unknown Artist",
      album: t.collectionName || "",
      duration: formatSeconds(Math.round((t.trackTimeMillis || 0) / 1000)),
      thumbnail: String(t.artworkUrl100 || "").replace("100x100bb", "600x600bb"),
      url: t.trackViewUrl || "",
      genre: t.primaryGenreName || "",
      releaseDate: t.releaseDate ? String(t.releaseDate).slice(0, 10) : "",
    }));
  } catch {
    return [];
  }
}

export async function downloadViaInnertube(videoId) {
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const playerRes = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": client.ua,
        },
        body: JSON.stringify({
          videoId,
          context: { client: client.ctx, ...(client.extra || {}) },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!playerRes.ok) continue;
      const data = await playerRes.json();
      if (data?.playabilityStatus?.status !== "OK") continue;

      const details = data.videoDetails || {};
      const secs = Number(details.lengthSeconds || 0);
      if (secs > 1500) {
        throw new Error("Track is longer than 25 minutes.");
      }

      const audioFormats = (data?.streamingData?.adaptiveFormats || [])
        .filter((f) => String(f.mimeType || "").startsWith("audio/") && f.url)
        .sort((a, b) => {
          const aMp4 = String(a.mimeType).includes("audio/mp4") ? 1 : 0;
          const bMp4 = String(b.mimeType).includes("audio/mp4") ? 1 : 0;
          if (aMp4 !== bMp4) return bMp4 - aMp4;
          return (b.bitrate || 0) - (a.bitrate || 0);
        });

      for (const fmt of audioFormats.slice(0, 2)) {
        try {
          const { buf, ctype } = await fetchValidAudioBuffer(fmt.url, { "User-Agent": client.ua });
          const isWebm = ctype.includes("webm") || String(fmt.mimeType).includes("webm");
          const mp3Buf = await transcodeSourceToMp3(buf, { inputExt: isWebm ? "webm" : "m4a" });
          const thumbs = details.thumbnail?.thumbnails || [];
          return {
            success: true,
            source: `levanter-innertube:${client.name}`,
            videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: details.title || "Unknown Track",
            channel: details.author || Cg.BOT_NAME,
            duration: formatSeconds(details.lengthSeconds),
            thumbnail: thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
            buffer: mp3Buf,
          };
        } catch {
          // try next format
        }
      }
    } catch (err) {
      if (String(err?.message || "").includes("longer than")) throw err;
    }
  }
  return { success: false, error: "Innertube audio unavailable" };
}

export async function downloadYoutubeAudioSmart(videoUrl, fallbackMeta = {}) {
  const videoId = extractYoutubeId(videoUrl);
  const searchHint = cleanTrackQuery(fallbackMeta.query || fallbackMeta.title || "");
  const isExplicitUrl = Boolean(fallbackMeta.explicitUrl);
  let lastErr = null;

  const tryYtMaster = async () => {
    if (!videoUrl || !/youtu/i.test(videoUrl)) return null;
    const dlData = await withTimeout(
      ytMaster.download(videoUrl, "audio", "360p"),
      25000,
      "Primary YouTube bridge timed out",
    ).catch((e) => ({
      success: false,
      error: e?.message || String(e),
    }));

    if (dlData?.success) {
      let audioBuf = dlData.buffer;
      if (!audioBuf && dlData.url) {
        try {
          const downloaded = await fetchValidAudioBuffer(dlData.url);
          audioBuf = downloaded.buf;
        } catch (err) {
          lastErr = err?.message || String(err);
          audioBuf = null;
        }
      }
      if (audioBuf?.length) {
        const rawTitle = dlData.title && dlData.title !== "Untitled Video" ? dlData.title : fallbackMeta.title;
        return {
          success: true,
          source: "ytmaster-verified",
          videoId: videoId || dlData.id || "",
          url: videoUrl,
          title: rawTitle || searchHint || "Unknown Track",
          channel: fallbackMeta.channel || fallbackMeta.author || dlData.author || Cg.BOT_NAME,
          duration: fallbackMeta.duration || fallbackMeta.timestamp || dlData.duration || "",
          thumbnail: fallbackMeta.thumbnail || dlData.thumbnail || "",
          buffer: audioBuf,
        };
      }
    } else if (dlData?.error) {
      lastErr = dlData.error;
    }
    return null;
  };

  // Explicit YouTube links try YouTube extractors first
  if (isExplicitUrl) {
    const ytRes = await tryYtMaster();
    if (ytRes) return ytRes;
  }

  // Fast direct SoundCloud API v2 -> FFmpeg 128kbps MP3
  if (searchHint) {
    const scRes = await searchSoundCloudAudio(searchHint).catch((err) => ({
      success: false,
      error: err?.message || String(err),
    }));
    if (scRes?.success && scRes.buffer?.length) {
      return {
        ...scRes,
        title: scRes.title || fallbackMeta.title || searchHint,
        channel: scRes.channel || fallbackMeta.channel || Cg.BOT_NAME,
        duration: scRes.duration || fallbackMeta.duration || "",
        thumbnail: fallbackMeta.thumbnail || scRes.thumbnail || "",
      };
    }
    if (scRes?.error) lastErr = scRes.error;
  }

  // Audius Discovery API -> direct MP3 stream
  if (searchHint) {
    const auRes = await searchAudiusAudio(searchHint).catch((err) => ({
      success: false,
      error: err?.message || String(err),
    }));
    if (auRes?.success && auRes.buffer?.length) {
      return {
        ...auRes,
        title: auRes.title || fallbackMeta.title || searchHint,
        channel: auRes.channel || fallbackMeta.channel || Cg.BOT_NAME,
        duration: auRes.duration || fallbackMeta.duration || "",
        thumbnail: fallbackMeta.thumbnail || auRes.thumbnail || "",
      };
    }
  }

  // Fallback YouTube bridge (for query mode if SoundCloud/Audius missed)
  if (!isExplicitUrl) {
    const ytRes = await tryYtMaster();
    if (ytRes) return ytRes;
  }

  // Quaternary: Direct Innertube audio extraction + FFmpeg MP3 conversion
  if (videoId) {
    const itRes = await downloadViaInnertube(videoId).catch((err) => ({
      success: false,
      error: err?.message || String(err),
    }));
    if (itRes.success && itRes.buffer?.length) {
      return {
        ...itRes,
        title: itRes.title || fallbackMeta.title || "Unknown Track",
        channel: itRes.channel || fallbackMeta.channel || Cg.BOT_NAME,
        duration: itRes.duration || fallbackMeta.duration || "",
        thumbnail: itRes.thumbnail || fallbackMeta.thumbnail || "",
      };
    }
    if (itRes?.error) lastErr = itRes.error;
  }

  return { success: false, error: lastErr || "All audio extractors failed." };
}
