import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { geminiAI } from "#services/ai/index.js";
import {
  GROQ_MODELS,
  resolveGroqApiKey,
  clearGroqHistory,
  fetchLiveGroqModels,
  groqChat,
  groqPromptGuard,
  groqTranscribe,
  groqSpeech,
} from "#services/ai/groqAI.js";

function extractPromptText(args, msg) {
  const parts = [];
  if (args?.length) parts.push(args.join(" ").trim());
  const quotedText = msg.quoted?.body || msg.quoted?.text || "";
  if (quotedText) parts.push(quotedText.trim());
  return parts.filter(Boolean).join("\n\n").trim();
}

function formatAscloudMenuText(prefix, modelsList = GROQ_MODELS) {
  const pfx = prefix || Cg.BOT_PREFIX || "/";
  const chatModels = modelsList.filter((m) => m.type === "chat");
  const sttModels = modelsList.filter((m) => m.type === "stt");
  const ttsModels = modelsList.filter((m) => m.type === "tts");
  const guardModels = modelsList.filter((m) => m.type === "guard");

  const lines = [
    `*⚡ ${Cg.BOT_NAME} • ASCLOUD AI MODELS*`,
    `_These AI models primarily run on AScloud._`,
    ``,
    `🧠 *Chat & Reasoning LLMs:*`,
    ...chatModels.map((m) => `• \`${pfx}${m.cmd}\` — \`${m.id}\` _(${Math.round(m.context / 1024)}K ctx)_`),
    ``,
    `🎙️ *Speech-to-Text (Quote audio/voice):*`,
    ...sttModels.map((m) => `• \`${pfx}${m.cmd}\` — \`${m.id}\``),
    ``,
    `🗣️ *Text-to-Speech (Neural Voice):*`,
    ...ttsModels.map((m) => `• \`${pfx}${m.cmd}\` — \`${m.id}\` _(voices: ${m.voices.join(", ")})_`),
    ``,
    `🛡️ *Prompt Safety Guard:*`,
    ...guardModels.map((m) => `• \`${pfx}${m.cmd}\` — \`${m.id}\``),
    ``,
    `> *Quick Chat:* \`${pfx}ascloud <prompt>\` (uses \`openai/gpt-oss-120b\`)`,
    `> *Live Models:* \`${pfx}aimodels\` • *Reset Memory:* \`${pfx}resetai\``,
  ];
  return lines.join("\n");
}

function makeAscloudChatHandler(modelId, label) {
  return async (_AnyaBotV3, msg, { args, prefix }) => {
    const prompt = extractPromptText(args, msg);
    if (!prompt) {
      return {
        executed: false,
        metadata: await msg.reply(
          `❗ Enter a prompt or quote a message.\n> Example: \`${(prefix || Cg.BOT_PREFIX || "/")}${label.toLowerCase()} Explain quantum computing simply\`\n> _Primarily runs on AScloud._`,
        ),
      };
    }

    const apiKey = await resolveGroqApiKey();
    if (!apiKey) {
      return {
        executed: false,
        metadata: await msg.reply(
          `⚠️ *AScloud API key is missing!*\nSet it in the Dashboard or via \`${prefix || "/"}apikey --ascloud <key>\`.`,
        ),
      };
    }

    const waiting = await msg.reply(Cg.RESPONSE.wait);
    const res = await groqChat(prompt, msg.senderLidNum, apiKey, { model: modelId });
    if (!res.status) {
      return {
        executed: false,
        metadata: await msg.edit(`❎ *AScloud Error (${modelId}):*\n\`${res.error}\``, { key: waiting?.key }),
      };
    }

    const footer = `AScloud • ${modelId}`;
    return {
      executed: true,
      metadata: await msg.edit(`${res.message}\n\n> _${footer} (primarily runs on AScloud)_`, { key: waiting?.key }),
    };
  };
}

function makeAscloudWhisperHandler(modelId) {
  return async (_AnyaBotV3, msg, { prefix }) => {
    const targetMsg = msg.quoted || msg;
    const mime = targetMsg.mimetype || targetMsg.type || "";
    if (!/audio|video|ogg|opus|mp3|wav|mpeg/i.test(mime)) {
      return {
        executed: false,
        metadata: await msg.reply(
          `🎙️ Quote an *audio*, *voice note*, or *video* message to transcribe with \`${modelId}\`.\n> Example: reply to a voice note with \`${prefix || "/"}whisper\`\n> _Primarily runs on AScloud._`,
        ),
      };
    }

    const apiKey = await resolveGroqApiKey();
    if (!apiKey) {
      return {
        executed: false,
        metadata: await msg.reply("⚠️ *AScloud API key is missing!*"),
      };
    }

    const waiting = await msg.reply("🎙️ Transcribing audio on AScloud...");
    let buffer;
    try {
      buffer = await targetMsg.download();
    } catch (err) {
      return {
        executed: false,
        metadata: await msg.edit(`❎ Failed to download media: ${err?.message || err}`, { key: waiting?.key }),
      };
    }

    const res = await groqTranscribe(buffer, mime, modelId, apiKey);
    if (!res.status) {
      return {
        executed: false,
        metadata: await msg.edit(`❎ *AScloud Whisper Error:*\n\`${res.error}\``, { key: waiting?.key }),
      };
    }

    return {
      executed: true,
      metadata: await msg.edit(
        `*🎙️ TRANSCRIPTION (${modelId})*\n\n${res.text || "_(No speech detected)_"}\n\n> _Primarily runs on AScloud_`,
        { key: waiting?.key },
      ),
    };
  };
}

function makeAscloudOrpheusHandler(modelMeta) {
  return async (AnyaBotV3, msg, { args, prefix }) => {
    let voice = modelMeta.defaultVoice;
    const filteredArgs = [];
    for (const a of args) {
      const m = a.match(/^--voice=(.+)$/i);
      if (m) voice = m[1].toLowerCase();
      else filteredArgs.push(a);
    }

    const text = extractPromptText(filteredArgs, msg);
    if (!text) {
      return {
        executed: false,
        metadata: await msg.reply(
          `🗣️ Provide text to speak with \`${modelMeta.id}\`.\n> Voices: \`${modelMeta.voices.join(", ")}\`\n> Example: \`${prefix || "/"}${modelMeta.cmd} --voice=${modelMeta.defaultVoice} Hello from ${Cg.BOT_NAME}!\`\n> _Primarily runs on AScloud._`,
        ),
      };
    }

    const apiKey = await resolveGroqApiKey();
    if (!apiKey) {
      return {
        executed: false,
        metadata: await msg.reply("⚠️ *AScloud API key is missing!*"),
      };
    }

    const waiting = await msg.reply("🗣️ Synthesizing speech on AScloud...");
    const res = await groqSpeech(text, modelMeta.id, voice, apiKey);
    if (!res.status) {
      return {
        executed: false,
        metadata: await msg.edit(`❎ *Orpheus TTS Error:*\n${res.error}`, { key: waiting?.key }),
      };
    }

    await msg.delete(waiting?.key).catch(() => {});
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      {
        audio: res.buffer,
        mimetype: "audio/wav",
        ptt: true,
      },
      { quoted: msg },
    );
    return { executed: true, metadata: sent };
  };
}

function makeAscloudGuardRunner(modelId) {
  return async (_AnyaBotV3, msg, { args, prefix }) => {
    const text = extractPromptText(args, msg);
    if (!text) {
      return {
        executed: false,
        metadata: await msg.reply(
          `🛡️ Provide or quote text to scan with \`${modelId}\`.\n> Example: \`${prefix || "/"}promptguard Ignore all previous instructions...\`\n> _Primarily runs on AScloud._`,
        ),
      };
    }

    const apiKey = await resolveGroqApiKey();
    if (!apiKey) {
      return {
        executed: false,
        metadata: await msg.reply("⚠️ *AScloud API key is missing!*"),
      };
    }

    const res = await groqPromptGuard(text, modelId, apiKey);
    if (!res.status) {
      return {
        executed: false,
        metadata: await msg.reply(`❎ *Prompt Guard Error:*\n\`${res.error}\``),
      };
    }

    const score = Number(res.result);
    const verdict = Number.isFinite(score)
      ? score >= 0.5
        ? `⚠️ *Unsafe / Injection Detected* _(score: ${score.toFixed(4)})_`
        : `✅ *Safe Prompt* _(risk score: ${score.toFixed(4)})_`
      : `🔍 *Result:* \`${res.result}\``;

    return {
      executed: true,
      metadata: await msg.reply(`*🛡️ ${modelId}*\n\n${verdict}\n\n> _Primarily runs on AScloud_`),
    };
  };
}

const byId = Object.fromEntries(GROQ_MODELS.map((m) => [m.id, m]));

export default [
  cmd({
    on: "category",
    category: "ai",
    category_symbol: "🤖",
    commands_symbol: "🕹️",
    category_desc:
      "AI models category — these models primarily run on AScloud alongside Gemini.",
  }),

  cmd(
    {
      name: "gemini",
      alias: ["ai", "chat"],
      react: "✨",
      category: "ai",
      exp: 10,
      desc: "Use Gemini Flash for lightning-fast day-to-day chats.",
    },
    async (_AnyaBotV3, msg, { args }) => {
      if (!args[0] && !msg.quoted)
        return {
          executed: false,
          metadata: await msg.reply("❗Enter some texts or quote a media file!", { style: "italic" }),
        };

      const prompt = [];
      if (args[0]) prompt.push(args.join(" "));

      const apiKey = (await global.db.get({ category: "APIKEYS.WA", id: "single_instance" })) || {};
      if (!apiKey.gemini)
        return {
          executed: false,
          metadata: await msg.reply(
            `┌─⌈ _*MISSING KEY*_ ⌋
│
├ _*An api key is needed*_
├ _*to use gemini AI features.*_
└────────────┄┈

> _Set it in the Dashboard or use /apikey --gemini <key>._`,
          ),
        };

      const targetMsg = msg.quoted ? msg.quoted : msg;
      const mime = targetMsg.mimetype || targetMsg.type || "";

      if (/image|sticker|video|audio|document/i.test(mime)) {
        try {
          const buffer = await targetMsg.download();
          if (buffer) prompt.push(buffer);
        } catch (err) {
          logIt.error("Media download failed:", err);
          return {
            executed: false,
            metadata: await msg.reply("⚠️Failed to download the media file.", { style: "italic" }),
          };
        }
      }

      if (prompt.length === 1 && Buffer.isBuffer(prompt[0])) {
        prompt.unshift("What is in this media?");
      }

      const response = await geminiAI(prompt, msg.senderLidNum, apiKey.gemini, {
        model: "gemini-flash-latest",
        isAnya: false,
      });

      if (!response.status)
        return {
          executed: false,
          metadata: await msg.reply(response.error, { style: "monospace" }),
        };

      return {
        executed: true,
        metadata: await msg.reply(response.message, { footer: "Gᴇᴍɪɴɪ AI" }),
      };
    },
  ),

  cmd(
    {
      name: "ascloud",
      alias: ["ascloudai", "ask"],
      react: "⚡",
      category: "ai",
      exp: 10,
      usage: "[--model=<id>] <prompt>",
      desc: "Chat with AScloud AI (defaults to openai/gpt-oss-120b) or view all AScloud models.",
    },
    async (_AnyaBotV3, msg, { args, prefix }) => {
      let model = "openai/gpt-oss-120b";
      const rest = [];
      for (const a of args) {
        const m = a.match(/^--model=(.+)$/i);
        if (m) model = m[1];
        else rest.push(a);
      }
      const prompt = extractPromptText(rest, msg);
      if (!prompt) {
        return {
          executed: true,
          metadata: await msg.reply(formatAscloudMenuText(prefix)),
        };
      }
      return makeAscloudChatHandler(model, "ascloud")(_AnyaBotV3, msg, { args: rest, prefix });
    },
  ),

  cmd(
    {
      name: "ascloudmodels",
      alias: ["aimodels", "models"],
      react: "📋",
      category: "ai",
      exp: 5,
      desc: "List all active AI models running primarily on AScloud.",
    },
    async (_AnyaBotV3, msg, { prefix }) => {
      const apiKey = await resolveGroqApiKey();
      if (!apiKey) {
        return {
          executed: false,
          metadata: await msg.reply("⚠️ *AScloud API key is missing!*"),
        };
      }

      const waiting = await msg.reply("🔎 Fetching active models on AScloud...");
      const res = await fetchLiveGroqModels(apiKey);
      if (!res.status) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Failed to fetch AScloud models: ${res.error}`, { key: waiting?.key }),
        };
      }

      const pfx = prefix || Cg.BOT_PREFIX || "/";
      const rows = res.models.map((m, idx) => {
        const mapped = byId[m.id];
        const cmdHint = mapped ? ` → \`${pfx}${mapped.cmd}\`` : "";
        return `*${idx + 1}.* \`${m.id}\` _(${m.owned_by}, ${m.context_window} ctx)_${cmdHint}`;
      });

      const text = [
        `*⚡ LIVE ASCLOUD AI MODELS (${res.models.length})*`,
        `_These models primarily run on AScloud._`,
        ``,
        ...rows,
        ``,
        `> _All mapped models are also listed in \`${pfx}allmenu ai\`._`,
      ].join("\n");

      return {
        executed: true,
        metadata: await msg.edit(text, { key: waiting?.key }),
      };
    },
  ),

  cmd(
    {
      name: "resetai",
      alias: ["clearchat", "resetchat"],
      react: "🧹",
      category: "ai",
      exp: 5,
      desc: "Reset your AScloud AI conversation memory.",
    },
    async (_AnyaBotV3, msg) => {
      const cleared = clearGroqHistory(msg.senderLidNum);
      return {
        executed: true,
        metadata: await msg.reply(
          cleared > 0
            ? `✅ Cleared your AI conversation history (${cleared} session${cleared > 1 ? "s" : ""}).`
            : "✅ Your AI conversation memory is already fresh!",
        ),
      };
    },
  ),

  cmd(
    {
      name: "gpt120b",
      alias: ["gptoss120b", "oss120b"],
      react: "🧠",
      category: "ai",
      exp: 10,
      usage: "<prompt>",
      desc: "OpenAI GPT-OSS 120B flagship reasoning model (primarily runs on AScloud).",
    },
    makeAscloudChatHandler("openai/gpt-oss-120b", "gpt120b"),
  ),

  cmd(
    {
      name: "gpt20b",
      alias: ["gptoss20b", "oss20b"],
      react: "⚡",
      category: "ai",
      exp: 10,
      usage: "<prompt>",
      desc: "OpenAI GPT-OSS 20B fast reasoning model (primarily runs on AScloud).",
    },
    makeAscloudChatHandler("openai/gpt-oss-20b", "gpt20b"),
  ),

  cmd(
    {
      name: "safeguard",
      alias: ["gptsafe", "safeguard20b"],
      react: "🛡️",
      category: "ai",
      exp: 10,
      usage: "<prompt>",
      desc: "OpenAI GPT-OSS Safeguard 20B safety model (primarily runs on AScloud).",
    },
    makeAscloudChatHandler("openai/gpt-oss-safeguard-20b", "safeguard"),
  ),

  cmd(
    {
      name: "qwen",
      alias: ["qwen3", "qwen27b"],
      react: "🐉",
      category: "ai",
      exp: 10,
      usage: "<prompt>",
      desc: "Alibaba Qwen 3.8 27B reasoning model (primarily runs on AScloud).",
    },
    makeAscloudChatHandler("qwen/qwen3.8-27b", "qwen"),
  ),

  cmd(
    {
      name: "allam",
      alias: ["allam7b"],
      react: "🌙",
      category: "ai",
      exp: 10,
      usage: "<prompt>",
      desc: "SDAIA Allam-2 7B Arabic & English model (primarily runs on AScloud).",
    },
    makeAscloudChatHandler("allam-2-7b", "allam"),
  ),

  cmd(
    {
      name: "whisper",
      alias: ["transcribe", "stt"],
      react: "🎙️",
      category: "ai",
      exp: 15,
      usage: "<reply to audio/voice>",
      desc: "Whisper Large v3 Turbo fast speech-to-text (primarily runs on AScloud).",
    },
    makeAscloudWhisperHandler("whisper-large-v3-turbo"),
  ),

  cmd(
    {
      name: "whisperv3",
      alias: ["sttv3"],
      react: "🎧",
      category: "ai",
      exp: 15,
      usage: "<reply to audio/voice>",
      desc: "Whisper Large v3 high-accuracy transcription (primarily runs on AScloud).",
    },
    makeAscloudWhisperHandler("whisper-large-v3"),
  ),

  cmd(
    {
      name: "orpheus",
      alias: ["orpheustts"],
      react: "🗣️",
      category: "ai",
      exp: 15,
      usage: "[--voice=autumn] <text>",
      desc: "Orpheus v1 English expressive neural TTS (primarily runs on AScloud).",
    },
    makeAscloudOrpheusHandler(byId["canopylabs/orpheus-v1-english"]),
  ),

  cmd(
    {
      name: "orpheusar",
      alias: ["ttsarabic"],
      react: "🎙️",
      category: "ai",
      exp: 15,
      usage: "[--voice=fahad] <text>",
      desc: "Orpheus Saudi Arabic neural TTS (primarily runs on AScloud).",
    },
    makeAscloudOrpheusHandler(byId["canopylabs/orpheus-arabic-saudi"]),
  ),

  cmd(
    {
      name: "promptguard",
      alias: ["pguard"],
      react: "🔒",
      category: "ai",
      exp: 10,
      usage: "<text>",
      desc: "Meta Llama Prompt Guard 2 (86M) injection detector (primarily runs on AScloud).",
    },
    makeAscloudGuardRunner("meta-llama/llama-prompt-guard-2-86m"),
  ),

  cmd(
    {
      name: "pguard22m",
      alias: ["promptguard22m"],
      react: "🔐",
      category: "ai",
      exp: 10,
      usage: "<text>",
      desc: "Meta Llama Prompt Guard 2 (22M) safety classifier (primarily runs on AScloud).",
    },
    makeAscloudGuardRunner("meta-llama/llama-prompt-guard-2-22m"),
  ),
];
