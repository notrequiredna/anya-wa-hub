import fs from "node:fs";
import path from "node:path";
import { ROOT } from "#core/paths.js";

export const OFFICIAL_CHAT_PATH = path.join(ROOT, "data", "official_chat.json");

export function normalizeTargetPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 6 ? digits : "";
}

export function defaultOfficialChatState() {
  return {
    enabled: false,
    targetPhone: "",
    targetJid: "",
    contactLabel: "ANYEN 🍁",
    cardTitle: "✅ ANYEN 🍁 • Official Message",
    cardBody: "Verified Official Dispatch • AScloud",
    defaultStyle: "banner",
    autoWrapWa: true,
    messages: [],
  };
}

export function readOfficialChatState() {
  try {
    if (fs.existsSync(OFFICIAL_CHAT_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(OFFICIAL_CHAT_PATH, "utf8"));
      const base = defaultOfficialChatState();
      const targetPhone = normalizeTargetPhone(parsed.targetPhone);
      const rawStyle = parsed.defaultStyle === "plain" ? "plain" : "banner";
      return {
        ...base,
        ...parsed,
        defaultStyle: rawStyle,
        targetPhone,
        targetJid: targetPhone ? `${targetPhone}@s.whatsapp.net` : "",
        messages: Array.isArray(parsed.messages) ? parsed.messages.slice(-100) : [],
      };
    }
  } catch {
    // fallback to defaults
  }
  return defaultOfficialChatState();
}

export function writeOfficialChatState(nextState) {
  const cur = readOfficialChatState();
  const targetPhone =
    nextState.targetPhone !== undefined ? normalizeTargetPhone(nextState.targetPhone) : cur.targetPhone;
  const nextStyle =
    nextState.defaultStyle !== undefined
      ? nextState.defaultStyle === "plain"
        ? "plain"
        : "banner"
      : cur.defaultStyle;
  const merged = {
    ...cur,
    ...nextState,
    defaultStyle: nextStyle,
    targetPhone,
    targetJid: targetPhone ? `${targetPhone}@s.whatsapp.net` : "",
    messages: Array.isArray(nextState.messages) ? nextState.messages.slice(-100) : cur.messages,
  };
  fs.mkdirSync(path.dirname(OFFICIAL_CHAT_PATH), { recursive: true });
  fs.writeFileSync(OFFICIAL_CHAT_PATH, JSON.stringify(merged, null, 2));
  return merged;
}

export function appendOfficialChatMessage(entry) {
  const cur = readOfficialChatState();
  const list = Array.isArray(cur.messages) ? cur.messages : [];
  if (entry?.id && list.some((m) => m.id === entry.id)) {
    return cur;
  }
  const next = [...list, entry].slice(-100);
  return writeOfficialChatState({ messages: next });
}

export function buildOfficialQuotedHeader(label = "ANYEN 🍁", ownerNumber = "0") {
  const safeLabel = String(label || "ANYEN 🍁").trim() || "ANYEN 🍁";
  const ownerNum = normalizeTargetPhone(ownerNumber) || "0";
  return {
    key: {
      fromMe: false,
      participant: "0@s.whatsapp.net",
      remoteJid: "status@broadcast",
    },
    message: {
      contactMessage: {
        displayName: safeLabel,
        vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${safeLabel}\nORG:${safeLabel};\nTEL;type=CELL;waid=${ownerNum}:+${ownerNum}\nEND:VCARD`,
      },
    },
  };
}

export function buildOfficialMessagePayload({
  text = "",
  mediaBuffer = null,
  mediaType = "text",
  mimetype = "",
  fileName = "",
  style = "banner",
  contactLabel = "ANYEN 🍁",
  ownerNumber = "0",
  thumbnailBuffer = null,
} = {}) {
  const quoted = buildOfficialQuotedHeader(contactLabel, ownerNumber);
  const cleanText = String(text || "").trim();
  const resolvedStyle = style === "plain" ? "plain" : "banner";

  if (Buffer.isBuffer(mediaBuffer) && mediaBuffer.length > 0) {
    if (mediaType === "image") {
      return {
        quoted,
        payload: { image: mediaBuffer, caption: cleanText },
      };
    }
    if (mediaType === "video") {
      return {
        quoted,
        payload: { video: mediaBuffer, caption: cleanText, mimetype: mimetype || "video/mp4" },
      };
    }
    if (mediaType === "audio") {
      return {
        quoted,
        payload: {
          audio: mediaBuffer,
          mimetype: mimetype || "audio/mpeg",
          fileName: fileName || "official_audio.mp3",
          ptt: false,
        },
      };
    }
    return {
      quoted,
      payload: {
        document: mediaBuffer,
        mimetype: mimetype || "application/octet-stream",
        fileName: fileName || "attachment",
        caption: cleanText,
      },
    };
  }

  // Send real image + caption (never externalAdReply card) when banner/card style is requested
  if (resolvedStyle === "banner" && Buffer.isBuffer(thumbnailBuffer)) {
    return {
      quoted,
      payload: {
        image: thumbnailBuffer,
        caption: cleanText,
      },
    };
  }

  // "plain": Official Contact Quote WITHOUT any image, card, or Forwarded tag
  return {
    quoted,
    payload: {
      text: cleanText,
    },
  };
}
