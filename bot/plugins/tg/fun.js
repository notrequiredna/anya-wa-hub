import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import {
  b,
  esc,
  mention,
  quote,
  withSummoner,
  cbReplyParams,
  resolveTargets,
  getTelegramGroupMembers,
} from "#tg/utils.js";

async function fetchRandomFact() {
  const res = await fetch("https://nekos.life/api/v2/fact", { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.fact) throw new Error("empty");
  return data.fact;
}

const FACT_MARKUP = {
  inline_keyboard: [[{ text: "🤓 Next Fact", callback_data: "fn:fact" }]],
};

const COUPLE_MARKUP = {
  inline_keyboard: [[{ text: "👩🏻‍❤️‍👨🏻 Re-roll Couple", callback_data: "fn:couple" }]],
};

function formatCoupleMember(member) {
  if (!member) return "Unknown";
  if (member.id) return mention(member.id, member.name || member.id);
  return esc(member.name || "Unknown");
}

function formatCoupleHtml(member1, member2) {
  return (
    `${b("Ehh, something's SUS~~👀❤️")}\n\n` +
    `${formatCoupleMember(member1)}\n` +
    `- - - 👩🏼‍❤️‍👨🏼 - - -\n` +
    `${formatCoupleMember(member2)}`
  );
}

async function pickGroupCouple(telegram, chatId, { groupDoc = null, explicitTargets = [] } = {}) {
  if (explicitTargets.length >= 2) {
    return { ok: true, member1: explicitTargets[0], member2: explicitTargets[1] };
  }

  const members = await getTelegramGroupMembers(telegram, chatId, { groupDoc });

  if (explicitTargets.length === 1) {
    const fixed = explicitTargets[0];
    const pool = members.filter((m) => (fixed.id ? String(m.id) !== String(fixed.id) : m.name !== fixed.name));
    if (!pool.length) {
      return {
        ok: false,
        reason: "Need at least 2 active members in this group! Let another member send a message or tag two people.",
      };
    }
    return { ok: true, member1: fixed, member2: func.pickRandom(pool) };
  }

  if (members.length < 2) {
    return {
      ok: false,
      reason: "Need at least 2 active members in this group! Let members chat a bit first, or tag two people directly.",
    };
  }

  const member1 = func.pickRandom(members);
  const others = members.filter((m) => String(m.id) !== String(member1.id));
  const member2 = func.pickRandom(others);
  return { ok: true, member1, member2 };
}

export default [
  cmd(
    {
      name: "couple",
      alias: ["couples"],
      react: "👩🏻‍❤️‍👨🏻",
      category: "fun",
      platform: "TG",
      rule: 5,
      exp: 50,
      usage: "[@user | @user1 @user2]",
      desc: "Find couples in groups.",
    },
    async (_bot, msg, { args, group, prefix, command }) => {
      const explicitTargets = await resolveTargets(msg, args, { allowUnresolvedMention: true });
      const res = await pickGroupCouple(msg.telegram, msg.chat, {
        groupDoc: group,
        explicitTargets,
      });

      if (!res.ok) {
        return {
          executed: false,
          metadata: await msg.html(`❎ ${b(res.reason)}\n\n${quote(`Tip: ${prefix + command} @user1 @user2`)}`),
        };
      }

      return {
        executed: true,
        metadata: await msg.reply(formatCoupleHtml(res.member1, res.member2), {
          parse_mode: "HTML",
          reply_markup: COUPLE_MARKUP,
        }),
      };
    },
  ),

  cmd(
    {
      name: "fact",
      react: "🤓",
      category: "fun",
      platform: "TG",
      exp: 50,
      desc: "Find carrrzyy facts.",
    },
    async (_bot, msg) => {
      try {
        const fact = await fetchRandomFact();
        return {
          executed: true,
          metadata: await msg.reply(`<code>🚀 Fun Facts 🚀</code>\n\n➠ ${b(fact)}`, {
            parse_mode: "HTML",
            reply_markup: FACT_MARKUP,
          }),
        };
      } catch {
        return { executed: false, metadata: await msg.html(`❌ ${b("Failed to fetch a fact.")}`) };
      }
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (data !== "fn:fact" && data !== "fn:couple") return;
    const cbMsg = ctx.callbackQuery?.message;
    const chat = cbMsg?.chat;
    const chatId = chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined) return ctx.answerCbQuery().catch(() => null);

    if (data === "fn:couple") {
      if (!["group", "supergroup"].includes(chat?.type)) {
        return ctx.answerCbQuery("Group chat only!", { show_alert: true }).catch(() => null);
      }
      await ctx.answerCbQuery("👩🏻‍❤️‍👨🏻 Finding another couple...").catch(() => null);
      try {
        const groupDoc = (await global.db.get({ category: "GROUP.TG", id: String(chatId) })) || null;
        const res = await pickGroupCouple(ctx.telegram, chatId, { groupDoc });
        if (!res.ok) {
          await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, `❎ ${b(res.reason)}`), {
            parse_mode: "HTML",
            ...cbReplyParams(ctx),
          }).catch(() => {});
          return;
        }
        await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, formatCoupleHtml(res.member1, res.member2)), {
          parse_mode: "HTML",
          reply_markup: COUPLE_MARKUP,
          ...cbReplyParams(ctx),
        });
      } catch {
        await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, `❌ ${b("Failed to find a couple right now.")}`), {
          parse_mode: "HTML",
          ...cbReplyParams(ctx),
        }).catch(() => {});
      }
      return;
    }

    await ctx.answerCbQuery("🤓 Fetching next fact...").catch(() => null);
    try {
      const prevText = String(cbMsg?.text || "");
      let fact = await fetchRandomFact();
      if (prevText && prevText.includes(fact)) {
        fact = await fetchRandomFact().catch(() => fact);
      }
      const nextHtml = `<code>🚀 Fun Facts 🚀</code>\n\n➠ ${b(fact)}`;
      if (msgId !== undefined) {
        await ctx.telegram
          .editMessageText(chatId, msgId, undefined, nextHtml, {
            parse_mode: "HTML",
            reply_markup: FACT_MARKUP,
          })
          .catch(async (err) => {
            if (/message is not modified/i.test(String(err?.message || err))) return;
            await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, nextHtml), {
              parse_mode: "HTML",
              reply_markup: FACT_MARKUP,
              ...cbReplyParams(ctx),
            }).catch(() => {});
          });
      } else {
        await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, nextHtml), {
          parse_mode: "HTML",
          reply_markup: FACT_MARKUP,
          ...cbReplyParams(ctx),
        });
      }
    } catch {
      await ctx.answerCbQuery("❌ Failed to fetch a fact. Try again!", { show_alert: false }).catch(() => null);
    }
  }),
];
