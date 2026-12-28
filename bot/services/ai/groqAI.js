import "dotenv/config";

const ASCLOUD_ENDPOINT = "https://api.groq.com/openai/v1";
const MAX_HISTORY_TURNS = 6;
const chatHistories = new Map();

/**
 * Complete catalog of AI models running primarily on AScloud,
 * mapped to dedicated 🍁 ANYEN 🍁 AI commands so every model appears in `/menu`.
 */
export const GROQ_MODELS = [
  {
    id: "openai/gpt-oss-120b",
    cmd: "gpt120b",
    alias: ["gptoss120b", "oss120b"],
    ownedBy: "OpenAI",
    context: 131072,
    type: "chat",
    react: "🧠",
    desc: "OpenAI GPT-OSS 120B flagship reasoning model (primarily runs on AScloud).",
  },
  {
    id: "openai/gpt-oss-20b",
    cmd: "gpt20b",
    alias: ["gptoss20b", "oss20b"],
    ownedBy: "OpenAI",
    context: 131072,
    type: "chat",
    react: "⚡",
    desc: "OpenAI GPT-OSS 20B fast reasoning model (primarily runs on AScloud).",
  },
  {
    id: "openai/gpt-oss-safeguard-20b",
    cmd: "safeguard",
    alias: ["gptsafe", "safeguard20b"],
    ownedBy: "OpenAI",
    context: 131072,
    type: "chat",
    react: "🛡️",
    desc: "OpenAI GPT-OSS Safeguard 20B safety-aligned model (primarily runs on AScloud).",
  },
  {
    id: "qwen/qwen3.8-27b",
    cmd: "qwen",
    alias: ["qwen3", "qwen27b"],
    ownedBy: "Alibaba Cloud",
    context: 131072,
    type: "chat",
    react: "🐉",
    desc: "Alibaba Qwen 3.8 27B reasoning & multilingual model (primarily runs on AScloud).",
  },
  {
    id: "allam-2-7b",
    cmd: "allam",
    alias: ["allam7b"],
    ownedBy: "SDAIA",
    context: 4096,
    type: "chat",
    react: "🌙",
    desc: "SDAIA Allam-2 7B Arabic & English chat model (primarily runs on AScloud).",
  },
  {
    id: "whisper-large-v3-turbo",
    cmd: "whisper",
    alias: ["transcribe", "stt"],
    ownedBy: "OpenAI",
    context: 448,
    type: "stt",
    react: "🎙️",
    desc: "Whisper Large v3 Turbo fast speech-to-text (primarily runs on AScloud).",
  },
  {
    id: "whisper-large-v3",
    cmd: "whisperv3",
    alias: ["sttv3"],
    ownedBy: "OpenAI",
    context: 448,
    type: "stt",
    react: "🎧",
    desc: "Whisper Large v3 high-accuracy transcription (primarily runs on AScloud).",
  },
  {
    id: "canopylabs/orpheus-v1-english",
    cmd: "orpheus",
    alias: ["orpheustts"],
    ownedBy: "Canopy Labs",
    context: 4000,
    type: "tts",
    defaultVoice: "autumn",
    voices: ["autumn", "diana", "hannah", "austin", "daniel", "troy"],
    react: "🗣️",
    desc: "Orpheus v1 English expressive neural TTS (primarily runs on AScloud).",
  },
  {
    id: "canopylabs/orpheus-arabic-saudi",
    cmd: "orpheusar",
    alias: ["ttsarabic"],
    ownedBy: "Canopy Labs",
    context: 4000,
    type: "tts",
    defaultVoice: "fahad",
    voices: ["fahad", "sultan", "lulwa", "noura"],
    react: "🎙️",
    desc: "Orpheus Saudi Arabic neural TTS (primarily runs on AScloud).",
  },
  {
    id: "meta-llama/llama-prompt-guard-2-86m",
    cmd: "promptguard",
    alias: ["pguard"],
    ownedBy: "Meta",
    context: 512,
    type: "guard",
    react: "🔒",
    desc: "Meta Llama Prompt Guard 2 (86M) injection detector (primarily runs on AScloud).",
  },
  {
    id: "meta-llama/llama-prompt-guard-2-22m",
    cmd: "pguard22m",
    alias: ["promptguard22m"],
    ownedBy: "Meta",
    context: 512,
    type: "guard",
    react: "🔐",
    desc: "Meta Llama Prompt Guard 2 (22M) fast safety classifier (primarily runs on AScloud).",
  },
];

/**
 * Resolves the active AScloud API key from `APIKEYS.WA` or `.env`.
 */
export async function resolveGroqApiKey() {
  try {
    const dbKeys = await global.db?.get?.({
      category: "APIKEYS.WA",
      id: "single_instance",
    });
    if (dbKeys?.ascloud) return String(dbKeys.ascloud).trim();
    if (dbKeys?.groq) return String(dbKeys.groq).trim();
  } catch {}
  return String(process.env.ASCLOUD_API_KEY || process.env.GROQ_API_KEY || "").trim();
}

export function clearGroqHistory(userId) {
  let cleared = 0;
  for (const key of [...chatHistories.keys()]) {
    if (key.startsWith(`${userId}:`)) {
      chatHistories.delete(key);
      cleared++;
    }
  }
  return cleared;
}

/**
 * Fetches live active models from AScloud.
 */
export async function fetchLiveGroqModels(apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${ASCLOUD_ENDPOINT}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    const list = Array.isArray(data?.data) ? data.data : [];
    list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return { status: true, models: list };
  } catch (err) {
    return { status: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function cleanModelOutput(choiceMsg) {
  let content = String(choiceMsg?.content || "").trim();
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!content && choiceMsg?.reasoning) {
    content = String(choiceMsg.reasoning).trim();
  }
  return content;
}

/**
 * Sends a chat completion request to an AScloud model with per-user memory.
 */
export async function groqChat(prompt, userId, apiKey, { model = "openai/gpt-oss-120b", keepHistory = true } = {}) {
  const histKey = `${userId}:${model}`;
  const history = keepHistory ? (chatHistories.get(histKey) || []) : [];

  const messages = [
    {
      role: "system",
      content:
        "You are 🍁 ANYEN 🍁 AI running on AScloud. Provide clear, concise, accurate responses formatted cleanly for WhatsApp.",
    },
    ...history,
    { role: "user", content: prompt },
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${ASCLOUD_ENDPOINT}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.7,
        max_tokens: 2048,
      }),
      signal: controller.signal,
    });

    const data = await res.json();
    if (!res.ok) {
      return { status: false, error: data?.error?.message || `AScloud HTTP ${res.status}` };
    }

    const msgObj = data?.choices?.[0]?.message;
    const text = cleanModelOutput(msgObj);
    if (!text) {
      return { status: false, error: "AScloud returned an empty response." };
    }

    if (keepHistory) {
      const nextHist = [...history, { role: "user", content: prompt }, { role: "assistant", content: text }];
      while (nextHist.length > MAX_HISTORY_TURNS * 2) nextHist.splice(0, 2);
      chatHistories.set(histKey, nextHist);
    }

    return {
      status: true,
      message: text,
      model: data?.model || model,
      usage: data?.usage || null,
    };
  } catch (err) {
    return { status: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Classifies prompt safety using Prompt Guard 2 models on AScloud.
 */
export async function groqPromptGuard(text, model, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${ASCLOUD_ENDPOINT}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: text }],
      }),
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok) {
      return { status: false, error: data?.error?.message || `AScloud HTTP ${res.status}` };
    }
    const raw = data?.choices?.[0]?.message?.content ?? JSON.stringify(data?.choices?.[0]?.message || data);
    return { status: true, result: String(raw).trim(), model };
  } catch (err) {
    return { status: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Transcribes an audio/video buffer using Whisper models on AScloud.
 */
export async function groqTranscribe(buffer, mimeType, model, apiKey) {
  const ext = /ogg|opus/i.test(mimeType)
    ? "ogg"
    : /mp4|m4a/i.test(mimeType)
      ? "m4a"
      : /wav/i.test(mimeType)
        ? "wav"
        : /webm/i.test(mimeType)
          ? "webm"
          : "mp3";

  const form = new FormData();
  form.append("file", new Blob([buffer], { type: mimeType || "audio/mpeg" }), `audio.${ext}`);
  form.append("model", model);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${ASCLOUD_ENDPOINT}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok) {
      return { status: false, error: data?.error?.message || `AScloud HTTP ${res.status}` };
    }
    return { status: true, text: String(data?.text || "").trim(), model };
  } catch (err) {
    return { status: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Synthesizes speech using Orpheus TTS models on AScloud.
 */
export async function groqSpeech(input, model, voice, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(`${ASCLOUD_ENDPOINT}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        input,
        voice,
        response_format: "wav",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      return { status: false, error: errData?.error?.message || `AScloud HTTP ${res.status}` };
    }
    const arr = await res.arrayBuffer();
    return { status: true, buffer: Buffer.from(arr), model, voice };
  } catch (err) {
    return { status: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}
