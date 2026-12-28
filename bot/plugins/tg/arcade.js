import Cg from "../../config.js";
import fs from "node:fs/promises";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { cooldownForSpecificCommands } from "#core/cooldown.js";
import {
  TicTacToe,
  QuizHandler,
  BombTile,
  registerTttTransport,
  joinOrCreateTtt,
  playTttMove,
  surrenderTtt,
  deleteTttSession,
  getPlayerTttRoom,
  getActiveWebTttSession,
  joinWebTtt,
  playWebTttMove,
  surrenderWebTtt,
  adaptHubRoomToLocal,
  adaptHubOutcomeToLocal,
  formatWebXPlayerName,
} from "#core/arcade/index.js";
import { getWebXHubUrl } from "#core/economy/hub-client.js";
import { Leveling } from "#core/leveling/manager.js";
import { b, i, code, quote, esc, mention, sleep, displayName, withSummoner, cbReplyParams } from "#tg/utils.js";
import path from "node:path";
import { STATIC_DATA_DIR } from "#core/paths.js";
import { consumeInlinePremiumCredit } from "#core/premium.js";

/**
 * Telegram port of plugins/wa/arcade.js.
 *
 *  - Truth / Dare ............ same data file as WhatsApp
 *  - Tic-Tac-Toe ............. interactive 3x3 inline buttons + WA<->TG cross-platform matchmaking
 *  - Quiz .................... native Telegram *quiz polls*
 *  - Russian Roulette ........ same odds / rewards
 *  - Bomb Tile ............... 5x5 interactive inline-button minefield with inline level picker
 *
 * Game state lives in the platform-scoped `ARCADE` category (ARCADE.TG).
 */

const ARCADE = "ARCADE";
const money = (amount) => ({ amount, id: "money", name: "money", update: "add", icon: "💵" });

if (!global.quizTimeouts) global.quizTimeouts = {};

/* ───────────────────────────── shared helpers ───────────────────────────── */

const locks = new Map();
async function withLock(key, fn) {
  while (locks.get(key)) await sleep(50);
  locks.set(key, true);
  try {
    return await fn();
  } finally {
    locks.set(key, false);
  }
}

const getTelegram = () => global.tgBot?.telegram;

async function safeEdit(telegram, chatId, messageId, text, extra = {}) {
  try {
    await telegram.editMessageText(chatId, messageId, undefined, text, {
      parse_mode: "HTML",
      ...extra,
    });
  } catch (error) {
    const description = error?.response?.description || error?.message || "";
    if (!/not modified|message to edit not found|message can't be edited/i.test(description)) throw error;
  }
}

const safeDelete = (telegram, chatId, messageId) =>
  telegram.deleteMessage(chatId, messageId).catch(() => null);

/* ───────────────────────────── tic-tac-toe (cross-platform + inline buttons) ───────────────────────────── */

const TG_CELL_NUMS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];

function tgPlayerLabel(player) {
  if (!player) return "Unknown";
  const plat = String(player.platform || "").toUpperCase();
  if (plat === "TG") return mention(player.id, player.name || player.id);
  if (plat === "WEBX" || plat === "WEB") return esc(formatWebXPlayerName(player));
  return `${esc(player.name || player.id)} ${code(`[${plat}]`)}`;
}

function tgPlayerBoldTurnLabel(player) {
  if (!player) return b("Unknown");
  const plat = String(player.platform || "").toUpperCase();
  if (plat === "WEBX" || plat === "WEB") return b(formatWebXPlayerName(player));
  return b(player.name || player.id);
}

function tgRewardText(reward) {
  if (!reward) return "";
  const fastWinStr = reward.isFastWin ? `\n⚡ ${b("Fast Win Bonus!")} (+250 💵 | +50 EXP)` : "";
  const lootStr = reward.loot
    ? `\n🎁 ${b("Loot Drop:")} 1x ${esc(reward.loot.type)} Mysterybox ${reward.loot.icon}`
    : "";
  return `\n\n${b("💰 Rewards Earned:")}${fastWinStr}\n+${reward.totalMoney} 💵 | +${reward.totalExp} EXP${lootStr}`;
}

function tgBoardKeyboard(roomId, board, { globalOwnerId = null } = {}) {
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const cell = board[idx];
      const label = cell === 1 ? "❌" : cell === 0 ? "⭕" : TG_CELL_NUMS[idx];
      const cb = globalOwnerId
        ? (cell === null ? `ttt:gmv:${globalOwnerId}:${idx}` : "ttt:noop")
        : `ttt:mv:${roomId}:${idx}`;
      row.push({ text: label, callback_data: cb });
    }
    rows.push(row);
  }
  rows.push([{ text: "🏳️ Surrender", callback_data: globalOwnerId ? `ttt:gsur:${globalOwnerId}` : `ttt:sur:${roomId}` }]);
  return { inline_keyboard: rows };
}

function tgWaitingKeyboard(roomId, { globalOwnerId = null } = {}) {
  return {
    inline_keyboard: [[{ text: "🗑️ Cancel Matchmaking", callback_data: globalOwnerId ? `ttt:gsur:${globalOwnerId}` : `ttt:cancel:${roomId}` }]],
  };
}

function tgTurnText(room, roomId, { viewerSlot, shared } = {}) {
  const turnPlayer = room.currentTurnKey === room.playerX.key ? room.playerX : room.playerO;

  const lines = [
    `🧮 ${b("𝗧𝗜𝗖 𝗧𝗔𝗖 𝗧𝗢𝗘")}`,
    "",
    `❌ ${tgPlayerLabel(room.playerX)}`,
    "vs",
    `⭕ ${tgPlayerLabel(room.playerO)}`,
    "",
    `⏱️ ${tgPlayerBoldTurnLabel(turnPlayer)}'s turn`,
    "",
    quote("Tap a tile below to play (or send 1–9)."),
  ];

  if (room.webUrl) {
    lines.push("", quote(`🌐 Web: ${room.webUrl}`));
  }
  return lines.join("\n");
}

/**
 * Renders any Global WebX Hub room using the EXACT same clean local TTT UI
 * (`tgTurnText`, `tgBoardKeyboard`, `tgFinalText`) — with only the subtle web URL quote.
 */
function buildTgUnifiedGlobalTttView(hubRoom, ownerId, { prefix = "/", command = "ttt" } = {}) {
  const localRoom = adaptHubRoomToLocal(hubRoom);
  const myKey = `TG:${ownerId}`;
  const viewerSlot = localRoom.playerX.key === myKey ? "X" : localRoom.playerO.key === myKey ? "O" : "X";

  if (localRoom.status === "WAITING") {
    const text = [
      `🧮 ${b("𝗧𝗜𝗖 𝗧𝗔𝗖 𝗧𝗢𝗘")}`,
      "",
      `⏳ ${b("Waiting for opponent...")}`,
      "",
      quote(`Room ID: ${localRoom.roomId}  •  Share ${prefix + command} ${localRoom.roomId} with a friend`),
      "",
      quote(`🌐 Web: ${localRoom.webUrl}`),
    ].join("\n");
    return { text, markup: tgWaitingKeyboard(localRoom.roomId, { globalOwnerId: ownerId }) };
  }

  if (localRoom.status === "PLAYING") {
    const text = tgTurnText(localRoom, localRoom.roomId, { viewerSlot, shared: false });
    const markup = tgBoardKeyboard(localRoom.roomId, localRoom.board, { globalOwnerId: ownerId });
    return { text, markup };
  }

  const outcome = adaptHubOutcomeToLocal(hubRoom, localRoom);
  const text = `${tgFinalText(localRoom, localRoom.roomId, viewerSlot, false, outcome)}\n\n${quote(`🌐 Web: ${getWebXHubUrl()}/games/tictactoe.html`)}`;
  return { text, markup: { inline_keyboard: [] } };
}

async function launchTgGlobalTtt({ telegram, chatId, userId, name, roomCode = null, createPrivate = false, replyToId = null, editMessageId = null, prefix = "/", command = "ttt" }) {
  let activeMsgId = editMessageId || null;
  const res = await joinWebTtt({
    platform: "TG",
    userId,
    name,
    chatId,
    roomCode,
    createPrivate,
    onUpdate: async (room) => {
      if (!activeMsgId) return;
      const v = buildTgUnifiedGlobalTttView(room, userId, { prefix, command });
      await safeEdit(telegram, chatId, activeMsgId, v.text, { reply_markup: v.markup, disable_web_page_preview: true });
    },
  });

  if (!res.ok) return res;

  const view = buildTgUnifiedGlobalTttView(res.room, userId, { prefix, command });
  let sent = null;
  if (editMessageId) {
    await safeEdit(telegram, chatId, editMessageId, view.text, {
      reply_markup: view.markup,
      disable_web_page_preview: true,
    });
    activeMsgId = editMessageId;
  } else {
    sent = await telegram.sendMessage(chatId, view.text, {
      parse_mode: "HTML",
      reply_markup: view.markup,
      disable_web_page_preview: true,
      ...(replyToId ? { reply_parameters: { message_id: Number(replyToId), allow_sending_without_reply: true } } : {}),
    });
    activeMsgId = sent?.message_id || null;
  }
  const sess = getActiveWebTttSession("TG", userId);
  if (sess) sess.messageId = activeMsgId;
  return { ok: true, room: res.room, sent, messageId: activeMsgId };
}

function tgFinalText(room, roomId, viewerSlot, shared, outcome) {
  const boardDisplay = TicTacToe.generateBoard(outcome.board || room.board);
  const viewerPlayer = viewerSlot === "X" ? room.playerX : viewerSlot === "O" ? room.playerO : null;

  if (outcome.kind === "tie") {
    const reason = outcome.unwinnable ? " (Unwinnable Board)" : "";
    return (
      `🤝 ${b(`It's a Tie!${reason}`)} ${code(roomId)}\n\n` +
      `${boardDisplay}\n\n` +
      `${i("Nobody wins this time!")}\n\n` +
      `${b("💰 Consolation:")} +${outcome.tieMoney} 💵 | +${outcome.tieExp} EXP (Both Players)`
    );
  }

  const winnerTag = tgPlayerLabel(outcome.winner);
  const loserTag = tgPlayerLabel(outcome.loser);
  const rewardStr = tgRewardText(outcome.reward);
  const isViewerWinner = viewerPlayer && viewerPlayer.key === outcome.winner.key;
  const isViewerLoser = viewerPlayer && viewerPlayer.key === outcome.loser.key;

  if (outcome.kind === "surrender") {
    const reason = outcome.reason || "surrendered";
    if (shared) {
      return `🏆 ${loserTag} ${b(`${reason}!`)} ${winnerTag} ${b("won!")}\n\n${boardDisplay}${rewardStr}`;
    }
    if (isViewerLoser) {
      return `🏳️ ${b(`You ${reason} to`)} ${winnerTag}${b("!")}\n\n${boardDisplay}`;
    }
    return `🏆 ${loserTag} ${b(`${reason}!`)} ${b("You won!")}\n\n${boardDisplay}${rewardStr}`;
  }

  if (outcome.kind === "timeout") {
    if (shared) {
      return `⏳ ${loserTag} ${b("took too long!")} ${winnerTag} ${b("wins by default!")}\n\n${boardDisplay}${rewardStr}`;
    }
    if (isViewerLoser) {
      return `⏳ ${b("Time's up!")} ${winnerTag} ${b("wins!")}\n\n${boardDisplay}`;
    }
    return `⏳ ${loserTag} ${b("took too long!")} ${b("You win by default!")}\n\n${boardDisplay}${rewardStr}`;
  }

  // Regular win
  if (shared || isViewerWinner) {
    return `🏆 ${winnerTag} ${b("Won the game!")}\n\n${boardDisplay}${rewardStr}`;
  }
  return `👎🏻 ${b("You got defeated by")} ${winnerTag}${b("!")}\n\n${boardDisplay}\n\n${b("Better luck next time!")}`;
}

registerTttTransport("TG", {
  supportsEditInPlace: true,

  async sendWaiting({ roomId, room, prefix, command, existingRef }) {
    const telegram = getTelegram();
    if (!telegram) return null;
    const text = [
      `🧮 ${b("𝗧𝗜𝗖 𝗧𝗔𝗖 𝗧𝗢𝗘")}`,
      "",
      `⏳ ${b("Waiting for opponent...")}`,
      "",
      quote(`Room ID: ${roomId}  •  Share ${prefix + command} ${roomId} with a friend`),
    ].join("\n");
    const reply_markup = tgWaitingKeyboard(roomId);

    if (existingRef?.id) {
      await safeEdit(telegram, existingRef.chat || room.playerX.chat, existingRef.id, text, {
        reply_markup,
        disable_web_page_preview: true,
      });
      return { chat: String(existingRef.chat || room.playerX.chat), id: existingRef.id };
    }
    const sent = await telegram.sendMessage(room.playerX.chat, text, {
      parse_mode: "HTML",
      reply_markup,
      disable_web_page_preview: true,
    });
    return { chat: String(room.playerX.chat), id: sent.message_id };
  },

  async deleteRef({ chat, ref }) {
    const telegram = getTelegram();
    if (!telegram || !ref) return;
    await safeDelete(telegram, ref.chat || chat, ref.id);
  },

  async sendMatchStart({ roomId, room, viewerSlot, shared, prevRef }) {
    const telegram = getTelegram();
    if (!telegram) return null;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    const text = tgTurnText(room, roomId, { viewerSlot, shared });
    const reply_markup = tgBoardKeyboard(roomId, room.board);

    if (prevRef?.id) {
      await safeEdit(telegram, prevRef.chat || targetChat, prevRef.id, text, {
        reply_markup,
        disable_web_page_preview: true,
      });
      return { chat: String(prevRef.chat || targetChat), id: prevRef.id };
    }
    const sent = await telegram.sendMessage(targetChat, text, {
      parse_mode: "HTML",
      reply_markup,
      disable_web_page_preview: true,
    });
    return { chat: String(targetChat), id: sent.message_id };
  },

  async updateBoard({ roomId, room, viewerSlot, shared, prevRef }) {
    const telegram = getTelegram();
    if (!telegram) return prevRef;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    const text = tgTurnText(room, roomId, { viewerSlot, shared });
    const reply_markup = tgBoardKeyboard(roomId, room.board);

    if (prevRef?.id) {
      await safeEdit(telegram, prevRef.chat || targetChat, prevRef.id, text, {
        reply_markup,
        disable_web_page_preview: true,
      });
      return prevRef;
    }
    const sent = await telegram.sendMessage(targetChat, text, {
      parse_mode: "HTML",
      reply_markup,
      disable_web_page_preview: true,
    });
    return { chat: String(targetChat), id: sent.message_id };
  },

  async sendFinal({ roomId, room, viewerSlot, shared, prevRef, outcome }) {
    const telegram = getTelegram();
    if (!telegram) return;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    const text = tgFinalText(room, roomId, viewerSlot, shared, outcome);
    if (prevRef?.id) {
      await safeEdit(telegram, prevRef.chat || targetChat, prevRef.id, text, {
        reply_markup: { inline_keyboard: [] },
        disable_web_page_preview: true,
      }).catch(async () => {
        await telegram.sendMessage(targetChat, text, { parse_mode: "HTML" }).catch(() => {});
      });
      return;
    }
    await telegram.sendMessage(targetChat, text, { parse_mode: "HTML" }).catch(() => {});
  },

  async sendWaitingTimeout({ roomId, room, prevRef }) {
    const telegram = getTelegram();
    if (!telegram) return;
    const text = `${b("⏳ Time's Up!")}\n\n${code("Matchmaking closed!")} <i>(no opponent joined!)</i>\n\n${quote(`Room ID : ${roomId}`)}`;
    if (prevRef?.id) {
      await safeEdit(telegram, prevRef.chat || room.playerX.chat, prevRef.id, text, {
        reply_markup: { inline_keyboard: [] },
      }).catch(() => {});
      return;
    }
    await telegram.sendMessage(room.playerX.chat, text, { parse_mode: "HTML" }).catch(() => {});
  },
});

/* ───────────────────────────── quiz (native polls) ───────────────────────────── */

async function loadQuiz() {
  const data = (await global.db.get({ category: ARCADE, id: "quiz_sessions" })) || { sessions: {} };
  data.sessions ||= {};
  let changed = false;
  for (const [sender, session] of Object.entries(data.sessions)) {
    if (Date.now() - session.startTime > session.timeLimit + 5000) {
      delete data.sessions[sender];
      clearTimeout(global.quizTimeouts[sender]);
      delete global.quizTimeouts[sender];
      changed = true;
    }
  }
  if (changed) await global.db.create({ category: ARCADE, id: "quiz_sessions", data });
  return data;
}

/* ───────────────────────────── bomb tile ───────────────────────────── */

const bombLevelText = () => b("Choose your Bomb Tile Level 💣");

const bombLevelKeyboard = (ownerId) => ({
  inline_keyboard: [
    [{ text: "500 💵 Entry | 3 Bombs", callback_data: `bt:${ownerId}:lvl:1` }],
    [{ text: "2,500 💵 Entry | 7 Bombs", callback_data: `bt:${ownerId}:lvl:2` }],
    [{ text: "10,000 💵 Entry | 13 Bombs", callback_data: `bt:${ownerId}:lvl:3` }],
    [{ text: "50,000 💵 Entry | 20 Bombs", callback_data: `bt:${ownerId}:lvl:4` }],
    [{ text: "📚 See instructions", callback_data: `bt:${ownerId}:info` }],
  ],
});

const bombInstructionsText = (prefix = "/", command = "bombtile") =>
  `${b("💣 BOMB TILE - HOW TO PLAY")}\n\n` +
  `1️⃣ Start a game using ${code(`${prefix}${command}`)} and choose a level.\n` +
  `2️⃣ You get a 5x5 grid of boxes 📦 made of buttons.\n` +
  `3️⃣ Tap a box to open it.\n` +
  `4️⃣ A safe tile 💎 raises your multiplier!\n` +
  `5️⃣ A bomb 💣 ends the game and you lose your entry fee.\n` +
  `6️⃣ Tap ${b("Cash Out")} at any time to take your pending money and leave!`;

const bombInstructionsKeyboard = (ownerId) => ({
  inline_keyboard: [[{ text: "⬅️ Back to Levels", callback_data: `bt:${ownerId}:menu` }]],
});

const bombText = (session, { header = "🎰 BOMB TILE", note = "" } = {}) => {
  const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
  const pending = Math.floor(session.entry * mult);
  const safeLeft = Math.max(0, 25 - session.bombs - session.openedCount);
  return (
    `${b(`${header} [Multiplier: ${mult.toFixed(2)}x]`)}\n` +
    `${quote(`💥 Bombs : ${session.bombs}  |  💎 Safe Left : ${safeLeft}`)}\n\n` +
    `${b(`💰 Pending: ${pending.toLocaleString()} 💵`)}\n` +
    `${i("Tap a box below to open it, or tap Cash Out to claim your winnings.")}` +
    `${note ? `\n\n${note}` : ""}`
  );
};

const bombKeyboard = (session, ownerId) => {
  const rows = [];
  for (let r = 0; r < 5; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) {
      const idx = r * 5 + c;
      const tile = session.board[idx];
      if (tile.opened) {
        row.push({ text: "💎", callback_data: `bt:${ownerId}:noop` });
      } else {
        row.push({ text: "📦", callback_data: `bt:${ownerId}:t:${idx}` });
      }
    }
    rows.push(row);
  }

  const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
  const pending = Math.floor(session.entry * mult);
  rows.push([
    {
      text:
        session.openedCount > 0
          ? `💰 Cash Out (${pending.toLocaleString()} 💵)`
          : "🔒 Open 1 tile to Cash Out",
      callback_data: `bt:${ownerId}:cashout`,
    },
  ]);

  return { inline_keyboard: rows };
};

const bombEndKeyboard = (ownerId, won) => ({
  inline_keyboard: [
    [{ text: won ? "🔄 Replay" : "🔄 Retry", callback_data: `bt:${ownerId}:again` }],
  ],
});

async function bombClose(sender, dbData, session, telegram, text, { won = false } = {}) {
  delete dbData.sessions[sender];
  await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });
  await safeEdit(telegram, session.chatId, session.messageId, text, {
    reply_markup: bombEndKeyboard(sender, won),
  });
}

async function consumeBombPremiumCredit(ownerId) {
  return consumeInlinePremiumCredit({ platform: "TG", userId: ownerId, cost: 1 });
}

/* ───────────────────── truth / dare / quiz / russianroulette helpers ───────────────────── */

let tdDataCache = null;
async function getTruthDareData() {
  if (!tdDataCache) {
    tdDataCache = JSON.parse(await fs.readFile(path.join(STATIC_DATA_DIR, "truth&dare.json"), "utf8"));
  }
  return tdDataCache;
}

const TRUTH_MARKUP = {
  inline_keyboard: [[
    { text: "🎀 Next Truth", callback_data: "td:t" },
    { text: "🗿 Dare", callback_data: "td:d" },
  ]],
};

const DARE_MARKUP = {
  inline_keyboard: [[
    { text: "🗿 Next Dare", callback_data: "td:d" },
    { text: "🎀 Truth", callback_data: "td:t" },
  ]],
};

async function startTelegramQuiz({ telegram, chatId, sender, senderName, replyToId = null }) {
  const dbData = await loadQuiz();
  if (dbData.sessions[sender]) {
    return {
      ok: false,
      reason: "⚠️ You already have an active trivia question running! Answer it or let it timeout.",
    };
  }

  const qData = await QuizHandler.fetchQuestion();
  if (!qData) {
    return { ok: false, reason: "❌ Failed to fetch a question from the server. Try again later." };
  }

  const session = QuizHandler.buildSession(qData, sender, chatId);
  const options = [...qData.incorrect_answers, qData.correct_answer].sort(() => Math.random() - 0.5);
  const correctIndex = options.indexOf(qData.correct_answer);
  const diff = qData.difficulty === "hard" ? "🔴" : qData.difficulty === "medium" ? "🟡" : "🟢";
  const trim = (text, max) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

  const pollExtra = {
    type: "quiz",
    correct_option_id: correctIndex,
    is_anonymous: false,
    open_period: Math.round(session.timeLimit / 1000),
  };
  if (replyToId) {
    pollExtra.reply_parameters = { message_id: Number(replyToId), allow_sending_without_reply: true };
  }

  const poll = await telegram.sendPoll(
    chatId,
    trim(`${diff} [${qData.difficulty.toUpperCase()}] ${qData.question}`, 300),
    options.map((option) => trim(option, 100)),
    pollExtra,
  );

  const stored = {
    player: sender,
    chatId,
    pollId: poll.poll.id,
    messageId: poll.message_id,
    correctIndex,
    correctText: qData.correct_answer,
    difficulty: qData.difficulty,
    timeLimit: session.timeLimit,
    startTime: Date.now(),
  };
  dbData.sessions[sender] = stored;
  await global.db.create({ category: ARCADE, id: "quiz_sessions", data: dbData });

  const timer = setTimeout(async () => {
    await withLock("quiz", async () => {
      const fresh = await global.db.get({ category: ARCADE, id: "quiz_sessions" });
      if (fresh?.sessions?.[sender]?.pollId === stored.pollId) {
        delete fresh.sessions[sender];
        await global.db.create({ category: ARCADE, id: "quiz_sessions", data: fresh });
        await telegram
          .sendMessage(
            chatId,
            `${b("⏳ Time's Up!")}\n\n${mention(sender, senderName)} took too long to answer.\nThe correct answer was ${b(stored.correctText)}.`,
            {
              parse_mode: "HTML",
              reply_parameters: { message_id: poll.message_id, allow_sending_without_reply: true },
              reply_markup: {
                inline_keyboard: [[{ text: "🔄 Try Again", callback_data: `qz:${sender}:retry` }]],
              },
            },
          )
          .catch(() => {});
      }
    });
  }, session.timeLimit + 1500);
  timer.unref?.();
  global.quizTimeouts[sender] = timer;

  return { ok: true, poll };
}

function rrLevelMenuText(prefix = "/", command = "rr") {
  return (
    `${b("🔫 RUSSIAN ROULETTE")}\n\n` +
    `${i("Choose your risk level — higher bullets, bigger payouts:")}\n\n` +
    `${code("1️⃣ Level 1")} • 1 Bullet\n` +
    `${quote("Win 200–500  |  Lose 1,000–1,500  (Min: 1,000)")}\n` +
    `${code("2️⃣ Level 2")} • 2 Bullets\n` +
    `${quote("Win 1,000–1,500  |  Lose 3,000–5,000  (Min: 5,000)")}\n` +
    `${code("3️⃣ Level 3")} • 3 Bullets\n` +
    `${quote("Win 3,000–5,000  |  Lose 10,000–15,000  (Min: 15,000)")}\n` +
    `${code("💀 Level 4")} • 5 Bullets (DEATHWISH)\n` +
    `${quote("Win 50,000 + 2 Premium Boxes  |  Lose ALL account data  (Min: 50,000)")}\n\n` +
    `${i(`Tap a level below or run ${prefix + command} <1-4>`)}`
  );
}

function rrLevelKeyboard(ownerId) {
  return {
    inline_keyboard: [
      [
        { text: "1️⃣ Lv.1 (1 Bullet)", callback_data: `rr:${ownerId}:play:1` },
        { text: "2️⃣ Lv.2 (2 Bullets)", callback_data: `rr:${ownerId}:play:2` },
      ],
      [
        { text: "3️⃣ Lv.3 (3 Bullets)", callback_data: `rr:${ownerId}:play:3` },
        { text: "💀 Lv.4 (5 Bullets)", callback_data: `rr:${ownerId}:ask4` },
      ],
    ],
  };
}

function rrChamberBar(bullets, offset = 0) {
  const slots = Array.from({ length: 6 }, (_, idx) => ((idx + offset) % 6 < bullets ? "🔴" : "⚪"));
  return `[ ${slots.join(" ")} ]`;
}

async function runTelegramRoulette({ telegram, chatId, editMessageId = null, replyToId = null, sender, level }) {
  const check = cooldownForSpecificCommands(sender, "rr", 60 * 60 * 1000, 3);
  if (check?.cooldown) {
    return {
      ok: false,
      html: `${b("Russian Roulette Cooldown! 🧊")}\n\nLimit reached <i>(3 games in 1 hour)</i>.\nTry again after ${b(check.time)}.`,
    };
  }

  const lvl = await Leveling.init(sender);
  const currentMoney = lvl.user.money || 0;
  const currentExp = lvl.exp || 0;
  const currentRp = lvl.rp || 0;

  const minReq = { 1: 1000, 2: 5000, 3: 15000, 4: 50000 }[level];
  if (currentMoney < minReq || currentExp < minReq) {
    return {
      ok: false,
      html: `⚠️ ${b("Insufficient Stats!")}\n\nYou need at least ${b(minReq.toLocaleString())} Money &amp; EXP to risk Level ${level}.`,
    };
  }

  const bullets = level === 4 ? 5 : level;
  const isDead = Math.floor(Math.random() * 6) < bullets;
  const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

  const ranges = {
    1: { win: [400, 700], lose: [750, 1200] },
    2: { win: [1500, 2500], lose: [2500, 4000] },
    3: { win: [5000, 8000], lose: [6000, 10000] },
  };
  let win = { exp: 0, rp: 0, money: 0 };
  let lose = { exp: 0, rp: 0, money: 0 };
  if (ranges[level]) {
    const { win: w, lose: l } = ranges[level];
    win = { exp: rand(...w), rp: Math.round(rand(...w) * 0.5), money: rand(...w) };
    lose = { exp: rand(...l), rp: Math.round(rand(...l) * 0.5), money: rand(...l) };
  }
  if (level === 4 && !isDead) win = { exp: 15000, rp: 10000, money: 100000 };

  const header = `${code(`🎰 RUSSIAN ROULETTE [Level ${level}/4 • ${bullets} Bullet${bullets > 1 ? "s" : ""}]`)}`;
  const stages = [
    `${header}\n\n🔫 ${i(`Loading ${bullets} round${bullets > 1 ? "s" : ""} into the chamber...`)}\n\n${code(rrChamberBar(bullets, 0))}`,
    `${header}\n\n🌀 ${i("Spinning the cylinder...")}\n\n${code(rrChamberBar(bullets, 2))}`,
    `${header}\n\n🎯 ${i("Click... locking the cylinder in place...")}\n\n${code("[ ❓ ❓ ❓ ❓ ❓ ❓ ]")}`,
    `${header}\n\n👆 ${b("Pulling the trigger...")}\n\n${code("3... 2... 1...")}`,
  ];

  let activeMsgId = editMessageId;
  if (activeMsgId) {
    await safeEdit(telegram, chatId, activeMsgId, stages[0], { reply_markup: { inline_keyboard: [] } });
  } else {
    const sent = await telegram.sendMessage(chatId, stages[0], {
      parse_mode: "HTML",
      ...(replyToId ? { reply_parameters: { message_id: Number(replyToId), allow_sending_without_reply: true } } : {}),
    });
    activeMsgId = sent.message_id;
  }

  for (let sIdx = 1; sIdx < stages.length; sIdx++) {
    await sleep(1300);
    await safeEdit(telegram, chatId, activeMsgId, stages[sIdx]);
  }
  await sleep(1400);

  let result;
  if (isDead) {
    if (level === 4) {
      await global.db.delete({ category: "USER", id: sender });
      result =
        `${header}\n\n${code("💥💥 BANG! 💥💥")}\n\n` +
        `${b("💀 The chamber was loaded...")}\n\n` +
        `${b("🪦 YOUR ENTIRE DATABASE ACCOUNT HAS BEEN WIPED.")}\n` +
        `${i("All money, items, levels, and RP are permanently gone.")}`;
    } else {
      const lostExp = Math.min(currentExp, lose.exp);
      const lostRp = Math.min(currentRp, lose.rp);
      const lostMoney = Math.min(currentMoney, lose.money);
      await global.db.create({
        data: {
          id: sender,
          exp: Math.max(0, currentExp - lostExp),
          rp: Math.max(0, currentRp - lostRp),
          money: Math.max(0, currentMoney - lostMoney),
        },
        category: "USER",
      });
      result =
        `${header}\n\n${code("💥💥 BANG! 💥💥")}\n\n` +
        `${b("💀 The chamber was loaded...")}\n` +
        `${i("You survived the hospital trip, but the bills cost you:")}\n\n` +
        `${b("🔻 Stats Lost:")}\n• -${lostMoney.toLocaleString()} 💵\n• -${lostExp.toLocaleString()} EXP\n• -${lostRp.toLocaleString()} RP`;
    }
  } else if (level === 4) {
    await lvl.addExp(win.exp, { silent: true });
    await lvl.addRp(win.rp, { silent: true });
    await lvl.addUserItems([
      money(win.money),
      { amount: 2, id: "mysterybox_mythic", name: "mythic mysterybox", update: "add", icon: "✨" },
    ]);
    result =
      `${header}\n\n${code("💨💨 CLICK 💨💨")}\n\n` +
      `${b("😮‍💨 Empty chamber! You survived the Deathwish!")}\n\n` +
      `${b("💰 MASSIVE REWARDS EARNED:")}\n• +${win.money.toLocaleString()} 💵\n• +${win.exp.toLocaleString()} EXP\n• +${win.rp.toLocaleString()} RP\n• ✨ +2 Mythic Mysterybox`;
  } else {
    await lvl.addExp(win.exp, { silent: true });
    await lvl.addRp(win.rp, { silent: true });
    await lvl.addUserItems([money(win.money)]);
    result =
      `${header}\n\n${code("💨💨 CLICK 💨💨")}\n\n` +
      `${b("😮‍💨 Empty chamber! You live another day.")}\n\n` +
      `${b("💰 Rewards Earned:")}\n• +${win.money.toLocaleString()} 💵\n• +${win.exp.toLocaleString()} EXP\n• +${win.rp.toLocaleString()} RP`;
  }

  await safeEdit(telegram, chatId, activeMsgId, result, {
    reply_markup: {
      inline_keyboard: [[{ text: "🔄 Play Again", callback_data: `rr:${sender}:menu` }]],
    },
  });

  return { ok: true, messageId: activeMsgId };
}

/* ───────────────────────────── commands ───────────────────────────── */

export default [
  cmd(
    {
      name: "truth",
      alias: ["truths"],
      react: "🎀",
      category: "arcade",
      platform: "TG",
      desc: "Unique and bold questions.",
      exp: 50,
    },
    async (_bot, msg) => {
      const json = await getTruthDareData();
      const userTag = mention(msg.sender, msg.pushName || msg.sender);
      return {
        executed: true,
        metadata: await msg.reply(`🎀 <b>${userTag} Chose The Truth!</b>\n\n➥ ${b(func.pickRandom(json.truths))}`, {
          parse_mode: "HTML",
          reply_markup: TRUTH_MARKUP,
        }),
      };
    },
  ),

  cmd(
    {
      name: "dare",
      alias: ["dares"],
      react: "🗿",
      category: "arcade",
      platform: "TG",
      desc: "Unique and bold dares.",
      exp: 50,
    },
    async (_bot, msg) => {
      const json = await getTruthDareData();
      const userTag = mention(msg.sender, msg.pushName || msg.sender);
      return {
        executed: true,
        metadata: await msg.reply(`🗿 <b>${userTag} Chose The Dare!</b>\n\n➥ ${b(func.pickRandom(json.dares))}`, {
          parse_mode: "HTML",
          reply_markup: DARE_MARKUP,
        }),
      };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (data !== "td:t" && data !== "td:d") return;
    const chatId = ctx.callbackQuery?.message?.chat?.id;
    if (chatId === undefined) return ctx.answerCbQuery().catch(() => null);
    await ctx.answerCbQuery(data === "td:t" ? "🎀 Truth!" : "🗿 Dare!").catch(() => null);
    const json = await getTruthDareData();
    const userTag = ctx.from?.id ? mention(ctx.from.id, displayName(ctx.from)) : b("Someone");
    if (data === "td:t") {
      await ctx.telegram.sendMessage(chatId, `🎀 <b>${userTag} Chose The Truth!</b>\n\n➥ ${b(func.pickRandom(json.truths))}`, {
        parse_mode: "HTML",
        reply_markup: TRUTH_MARKUP,
        ...cbReplyParams(ctx),
      }).catch(() => {});
    } else {
      await ctx.telegram.sendMessage(chatId, `🗿 <b>${userTag} Chose The Dare!</b>\n\n➥ ${b(func.pickRandom(json.dares))}`, {
        parse_mode: "HTML",
        reply_markup: DARE_MARKUP,
        ...cbReplyParams(ctx),
      }).catch(() => {});
    }
  }),

  /* ───────────── tic tac toe ───────────── */
  cmd(
    {
      name: "tictactoe",
      alias: ["ttt"],
      react: "🧮",
      category: "arcade",
      platform: "TG",
      usage: "[--global|--local|--private|roomId|--surrender]",
      desc: "Play Global (WA + TG + Web) or Telegram-only Tic-Tac-Toe with inline buttons.",
      exp: 50,
    },
    async (_bot, msg, { args, prefix, command }) => {
      const arg0 = String(args[0] || "").trim();
      const wantsSurrender = args.some((a) => /^(--surrender|-s|surrender|quit|cancel)$/i.test(a));
      const wantsLocal = args.some((a) => /^(--local|-l|local)$/i.test(a));
      const wantsGlobal = args.some((a) => /^(--global|-g|global|web)$/i.test(a));
      const wantsPrivate = args.some((a) => /^(--private|-p|private|new)$/i.test(a));
      const explicitRoom = args.find((a) => a && !a.startsWith("-") && !/^(local|global|web|private|new|surrender|quit|cancel)$/i.test(a));

      // Handle surrender for active Global Hub match first
      if (wantsSurrender && getActiveWebTttSession("TG", msg.sender)) {
        const sr = await surrenderWebTtt({ platform: "TG", userId: msg.sender });
        if (!sr.ok) return { executed: false, metadata: await msg.html(`❌ ${esc(sr.error)}`) };
        return { executed: true, metadata: await msg.html("🏳️ Left your Global Tic-Tac-Toe match.") };
      }

      if (args.length === 0) {
        const activeGlobal = getActiveWebTttSession("TG", msg.sender);
        if (activeGlobal?.room) {
          const v = buildTgUnifiedGlobalTttView(activeGlobal.room, msg.sender, { prefix, command });
          return { executed: false, metadata: await msg.reply(v.text, { parse_mode: "HTML", reply_markup: v.markup, disable_web_page_preview: true }) };
        }
        const existing = await getPlayerTttRoom("TG", msg.sender);
        if (!existing) {
          const pickerText =
            `🧮 ${b("TIC-TAC-TOE")}\n\n` +
            `${i("Choose how you want to matchmake:")}\n\n` +
            `• 🌐 ${b("Global Matchmaking")} — WhatsApp + Telegram + Web\n` +
            `• 📱 ${b("Telegram Only")} — Match with Telegram players only\n\n` +
            `${quote(`Join a room: ${prefix + command} <roomId>  •  Private: ${prefix + command} --private  •  Web: ${getWebXHubUrl()}/games/tictactoe.html`)}`;
          return {
            executed: false,
            metadata: await msg.reply(pickerText, {
              parse_mode: "HTML",
              disable_web_page_preview: true,
              reply_markup: {
                inline_keyboard: [
                  [{ text: "🌐 Global Matchmaking (WA + TG + Web)", callback_data: `ttt:mode:${msg.sender}:global` }],
                  [{ text: "📱 Telegram Only", callback_data: `ttt:mode:${msg.sender}:local` }],
                ],
              },
            }),
          };
        }
      }

      // Global matchmaking (--global, --private, or explicit roomCode without --local)
      if (!wantsLocal && !wantsSurrender && (wantsGlobal || wantsPrivate || explicitRoom)) {
        const gRes = await launchTgGlobalTtt({
          telegram: msg.telegram,
          chatId: msg.chat,
          userId: msg.sender,
          name: msg.pushName || msg.sender,
          roomCode: explicitRoom ? explicitRoom.toUpperCase() : null,
          createPrivate: wantsPrivate,
          replyToId: msg.id,
        });
        if (gRes.ok) return { executed: true, metadata: gRes.sent };
        // Seamless automatic fallback to local cross-platform engine if WebX Hub is temporarily offline
      }

      const res = await joinOrCreateTtt({
        platform: "TG",
        id: msg.sender,
        name: msg.pushName || msg.sender,
        chat: msg.chat,
        args,
        prefix,
        command,
      });

      if (!res.ok) {
        if (res.code === "NO_ACTIVE_MATCH" || res.code === "NOT_PLAYING") {
          return { executed: false, metadata: await msg.html("❌ You aren't in an active match to surrender from.") };
        }
        if (res.code === "INVALID_ROOM_ID") {
          return { executed: false, metadata: await msg.html("⚠️ Room IDs may only use letters, numbers, <code>_</code> and <code>-</code> (max 24).") };
        }
        if (res.code === "ALREADY_WAITING") {
          return {
            executed: false,
            metadata: await msg.html(`${b("⏳ You are already waiting in a room!")}\n\n${code(`Room ID : ${res.roomId}`)}`),
          };
        }
        if (res.code === "ALREADY_PLAYING") {
          return {
            executed: false,
            metadata: await msg.html(
              `❗ You are already playing against ${tgPlayerLabel(res.opponent)} in room ${b(res.roomId)}.\n\n${quote(`Type ${prefix + command} --surrender to quit.`)}`,
            ),
          };
        }
        if (res.code === "ROOM_FULL") {
          return { executed: false, metadata: await msg.html(`⚠️ Room ${b(res.roomId)} is full.`) };
        }
        if (res.code === "LOCAL_ONLY_ROOM") {
          return {
            executed: false,
            metadata: await msg.html(`🔒 Room ${b(res.roomId)} is restricted to ${code(res.allowedPlatform)} players only (--local).`),
          };
        }
        return { executed: false, metadata: await msg.html("⚠️ Unable to start Tic-Tac-Toe right now.") };
      }

      return { executed: true, metadata: res.waitingRef || null };
    },
  ),

  cmd(
    {
      name: "deletettt",
      alias: ["deletetictactoe", "deltictactoe", "dttt"],
      react: "🗑️",
      category: "arcade",
      platform: "TG",
      desc: "Delete your active or waiting tic tac toe session.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const confirm = Boolean(args[0] && /^confirm$/i.test(args[0]));
      const activeGlobal = getActiveWebTttSession("TG", msg.sender);
      if (activeGlobal) {
        if (activeGlobal.room?.status === "PLAYING" && !confirm) {
          return {
            executed: false,
            metadata: await msg.html(
              `⚠️ You are currently in a running Global match!\n\nDeleting this session will count as a ${b("surrender")}. To confirm, type:\n${code(`${prefix + command} confirm`)}`,
            ),
          };
        }
        await surrenderWebTtt({ platform: "TG", userId: msg.sender });
        return { executed: true, metadata: await msg.html("✅ Your Global Tic-Tac-Toe session has been deleted.") };
      }

      const res = await deleteTttSession({
        platform: "TG",
        id: msg.sender,
        confirm,
      });

      if (!res.ok) {
        if (res.code === "CONFIRM_REQUIRED") {
          return {
            executed: false,
            metadata: await msg.html(
              `⚠️ You are currently in a running match!\n\nDeleting this session will count as a ${b("surrender")}. To confirm, please type:\n${code(`${prefix + command} confirm`)}`,
            ),
          };
        }
        return { executed: false, metadata: await msg.html("❌ You don't have any active Tic-Tac-Toe sessions to delete.") };
      }

      if (res.action === "cancelled_waiting") {
        return { executed: true, metadata: await msg.html("✅ Your pending matchmaking session has been successfully deleted.") };
      }
      return { executed: true, metadata: null };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("ttt:")) return;

    const parts = data.split(":");
    const action = parts[1];
    const roomId = parts[2];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (action === "noop") return answer();

    if (action === "gmv" && roomId && parts[3] !== undefined) {
      const ownerId = roomId;
      if (tapperId !== ownerId) return answer("⛔ This isn't your Global TTT board!", false);
      const cell = Number.parseInt(parts[3], 10);
      const res = await playWebTttMove({ platform: "TG", userId: ownerId, cell });
      if (!res.ok) return answer(res.error.slice(0, 180), true);
      await answer(`✅ Placed on ${TG_CELL_NUMS[cell]}`);
      const cbMsg = ctx.callbackQuery?.message;
      if (cbMsg?.chat?.id !== undefined && cbMsg?.message_id !== undefined) {
        const v = buildTgUnifiedGlobalTttView(res.room, ownerId);
        await safeEdit(ctx.telegram, cbMsg.chat.id, cbMsg.message_id, v.text, { reply_markup: v.markup, disable_web_page_preview: true });
      }
      return;
    }

    if (action === "gsur" && roomId) {
      const ownerId = roomId;
      if (tapperId !== ownerId) return answer("⛔ This isn't your Global TTT match!", false);
      const res = await surrenderWebTtt({ platform: "TG", userId: ownerId });
      await answer(res.ok ? "🏳️ Match ended." : res.error.slice(0, 180), !res.ok);
      const cbMsg = ctx.callbackQuery?.message;
      if (cbMsg?.chat?.id !== undefined && cbMsg?.message_id !== undefined) {
        await safeEdit(ctx.telegram, cbMsg.chat.id, cbMsg.message_id, `🏳️ ${b("Global Tic-Tac-Toe ended.")}`, { reply_markup: { inline_keyboard: [] } });
      }
      return;
    }

    if (action === "mode" && roomId && parts[3]) {
      const ownerId = roomId;
      const scope = parts[3];
      if (tapperId !== ownerId) {
        return answer("⛔ Run /ttt to start your own Tic-Tac-Toe game!", false);
      }
      const cbMsg = ctx.callbackQuery?.message;
      const cbChatId = cbMsg?.chat?.id;
      const cbMsgId = cbMsg?.message_id;
      if (cbChatId === undefined) return answer();

      if (scope === "global") {
        const gRes = await launchTgGlobalTtt({
          telegram: ctx.telegram,
          chatId: cbChatId,
          userId: tapperId,
          name: displayName(ctx.from),
          editMessageId: cbMsgId,
        });
        if (gRes.ok) {
          await answer("🌐 Global Matchmaking (WA + TG + Web)");
          return;
        }
        // Fallback smoothly to local WA+TG matchmaking if WebX Hub is unreachable
      }

      const scopeLabel = scope === "local" ? "📱 Telegram Only" : "🌐 Global (Local Fallback)";
      const existingRef = cbMsgId !== undefined ? { chat: String(cbChatId), id: cbMsgId } : null;
      const res = await joinOrCreateTtt({
        platform: "TG",
        id: tapperId,
        name: displayName(ctx.from),
        chat: cbChatId,
        args: scope === "local" ? ["--local"] : [],
        prefix: "/",
        command: "ttt",
        existingRef,
      });

      if (!res.ok) {
        if (res.code === "ALREADY_WAITING") {
          return answer(`⏳ Already waiting in room ${res.roomId}!`, true);
        }
        if (res.code === "ALREADY_PLAYING") {
          return answer(`❗ Already playing in room ${res.roomId}.`, true);
        }
        return answer("⚠️ Unable to start Tic-Tac-Toe right now.", true);
      }

      await answer(`🧮 ${scopeLabel}`);
      return;
    }

    if (action === "cancel" && roomId) {
      const res = await deleteTttSession({ platform: "TG", id: tapperId, roomId });
      if (!res.ok) {
        return answer(res.code === "NOT_PARTICIPANT" ? "⛔ That isn't your matchmaking room." : "ℹ️ Room already closed.", false);
      }
      return answer("✅ Matchmaking cancelled.", false);
    }

    if (action === "sur" && roomId) {
      const res = await surrenderTtt({ platform: "TG", id: tapperId, roomId });
      if (!res.ok) {
        if (res.code === "NOT_PARTICIPANT") return answer("⛔ You aren't playing in this match.", false);
        return answer("ℹ️ This match has already ended.", false);
      }
      return answer("🏳️ You surrendered.", false);
    }

    if (action === "mv" && roomId && parts[3] !== undefined) {
      const cellIndex = Number.parseInt(parts[3], 10);
      const res = await playTttMove({ platform: "TG", id: tapperId, cellIndex, roomId });
      if (!res.ok) {
        if (res.code === "NOT_PARTICIPANT") return answer("⛔ You aren't playing in this match.", false);
        if (res.code === "NOT_YOUR_TURN") return answer("⏳ Wait for your opponent's turn!", false);
        if (res.code === "CELL_TAKEN") return answer("⚠️ That tile is already taken!", false);
        return answer("ℹ️ This match has already ended.", false);
      }
      if (res.result === "win") return answer("🏆 Victory!", false);
      if (res.result === "tie") return answer("🤝 It's a tie!", false);
      return answer(`✅ Placed on ${TG_CELL_NUMS[cellIndex]}`, false);
    }

    return answer();
  }),

  cmd({ on: "text", platform: "TG" }, async (_bot, msg) => {
    const text = (msg.body || "").toLowerCase().trim();
    if (!/^[1-9]$/.test(text) && !/^surrender$/i.test(text)) return;

    const gSess = getActiveWebTttSession("TG", msg.sender);
    if (gSess && String(gSess.chatId) === String(msg.chat)) {
      if (/^surrender$/i.test(text)) {
        await surrenderWebTtt({ platform: "TG", userId: msg.sender });
        await msg.html("🏳️ Left your Global Tic-Tac-Toe match.").catch(() => {});
        return;
      }
      const cell = parseInt(text, 10) - 1;
      const gRes = await playWebTttMove({ platform: "TG", userId: msg.sender, cell });
      if (!gRes.ok) {
        await msg.html(`⚠️ ${esc(gRes.error)}`).catch(() => {});
        return;
      }
      const v = buildTgUnifiedGlobalTttView(gRes.room, msg.sender);
      if (gSess.messageId) {
        await safeEdit(msg.telegram, msg.chat, gSess.messageId, v.text, { reply_markup: v.markup, disable_web_page_preview: true });
      } else {
        await msg.reply(v.text, { parse_mode: "HTML", reply_markup: v.markup, disable_web_page_preview: true });
      }
      return;
    }

    if (/^surrender$/i.test(text)) {
      await surrenderTtt({ platform: "TG", id: msg.sender });
      return;
    }

    const res = await playTttMove({
      platform: "TG",
      id: msg.sender,
      cellIndex: parseInt(text, 10) - 1,
    });
    if (!res.ok) {
      if (res.code === "NOT_YOUR_TURN") await msg.html("⏳ It's not your turn!");
      else if (res.code === "CELL_TAKEN") await msg.html("⚠️ That spot is already taken! Pick another number (1–9).");
    }
  }),

  /* ───────────── quiz ───────────── */
  cmd(
    {
      name: "quiz",
      alias: ["quize", "trivia"],
      react: "🧠",
      category: "arcade",
      platform: "TG",
      desc: "Test your knowledge with global trivia using Telegram quiz polls!",
      premium: true,
    },
    async (_bot, msg) =>
      withLock("quiz", async () => {
        const res = await startTelegramQuiz({
          telegram: msg.telegram,
          chatId: msg.chat,
          sender: msg.sender,
          senderName: msg.pushName || msg.sender,
          replyToId: msg.id,
        });
        if (!res.ok) return { executed: false, metadata: await msg.html(res.reason) };
        return { executed: true, metadata: res.poll, usePremiumCredit: 1 };
      }),
  ),

  cmd({ on: "poll_answer", platform: "TG" }, async (_bot, ctx, { answer }) => {
    if (!answer?.user || answer.option_ids?.length === undefined) return;
    const sender = String(answer.user.id);

    await withLock("quiz", async () => {
      const dbData = await global.db.get({ category: ARCADE, id: "quiz_sessions" });
      const session = dbData?.sessions?.[sender];
      if (!session || session.pollId !== answer.poll_id) return;

      clearTimeout(global.quizTimeouts[sender]);
      delete global.quizTimeouts[sender];
      delete dbData.sessions[sender];
      await global.db.create({ category: ARCADE, id: "quiz_sessions", data: dbData });

      const reply = (text, markup) =>
        ctx.telegram.sendMessage(session.chatId, text, {
          parse_mode: "HTML",
          reply_parameters: { message_id: session.messageId, allow_sending_without_reply: true },
          ...(markup ? { reply_markup: markup } : {}),
        });

      if (answer.option_ids[0] !== session.correctIndex) {
        return reply(
          `${b("❌ Wrong Answer!")}\n\nThe correct answer was ${b(session.correctText)}. No rewards for you!`,
          { inline_keyboard: [[{ text: "🔄 Try Again", callback_data: `qz:${sender}:retry` }]] },
        );
      }

      const reward = QuizHandler.calculateReward(session.difficulty, session.startTime);
      try {
        const lvl = await Leveling.init(sender);
        await lvl.addExp(reward.exp, { silent: true });
        if (reward.rp) await lvl.addRp(reward.rp, { silent: true });
        await lvl.addUserItems([money(reward.money)]);
      } catch (error) {
        global.logIt.error("Failed to add Trivia rewards:", error);
      }

      const speedText = reward.isFast
        ? `⚡ ${i(`Fast Answer Bonus Applied! (${reward.timeTaken}s)`)}`
        : `⏱️ ${i(`Answered in ${reward.timeTaken}s`)}`;
      return reply(
        `${b("✅ Correct Answer!")}\n${speedText}\n\n${b("💰 Rewards Earned:")}\n+${reward.money} 💵 | +${reward.exp} EXP | +${reward.rp || 0} RP`,
        { inline_keyboard: [[{ text: "➡️ Next Quiz", callback_data: `qz:${sender}:next` }]] },
      );
    });
  }),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("qz:")) return;

    const tapperId = String(ctx.from?.id ?? "");
    const tapperName = displayName(ctx.from);
    const chatId = ctx.callbackQuery?.message?.chat?.id;
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);
    if (chatId === undefined) return answer();

    const prem = await consumeInlinePremiumCredit({ platform: "TG", userId: tapperId, cost: 1 });
    if (!prem.ok) return answer(prem.reason, true);

    await answer("🧠 Loading quiz...");
    await withLock("quiz", async () => {
      const res = await startTelegramQuiz({
        telegram: ctx.telegram,
        chatId,
        sender: tapperId,
        senderName: tapperName,
        replyToId: ctx.callbackQuery?.message?.message_id ?? null,
      });
      if (!res.ok) {
        await ctx.telegram.sendMessage(chatId, withSummoner(ctx.from, res.reason), {
          parse_mode: "HTML",
          ...cbReplyParams(ctx),
        }).catch(() => {});
      }
    });
  }),

  /* ───────────── russian roulette ───────────── */
  cmd(
    {
      name: "russianroulette",
      alias: ["rr", "roulette"],
      react: "🔫",
      category: "arcade",
      platform: "TG",
      premium: { ignoreOwner: true, forcePremium: true },
      desc: "High stakes Russian Roulette with your database stats! 4 levels of risk.",
    },
    async (_bot, msg, { args, prefix, command }) => {
      const level = parseInt(args[0]);
      if (![1, 2, 3, 4].includes(level)) {
        return {
          executed: false,
          metadata: await msg.reply(rrLevelMenuText(prefix, command), {
            parse_mode: "HTML",
            reply_markup: rrLevelKeyboard(msg.sender),
          }),
        };
      }

      const res = await runTelegramRoulette({
        telegram: msg.telegram,
        chatId: msg.chat,
        replyToId: msg.id,
        sender: msg.sender,
        level,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(res.html) };
      return { executed: true, metadata: { message_id: res.messageId }, usePremiumCredit: 1 };
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("rr:")) return;

    const parts = data.split(":");
    const ownerId = parts[1];
    const action = parts[2];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (!ownerId || tapperId !== ownerId) {
      return answer("⛔ Run /rr to spin your own revolver!", false);
    }

    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    if (chatId === undefined || msgId === undefined) return answer();

    if (action === "menu") {
      await answer("🔫 Choose a level");
      await safeEdit(ctx.telegram, chatId, msgId, rrLevelMenuText("/", "rr"), {
        reply_markup: rrLevelKeyboard(ownerId),
      });
      return;
    }

    if (action === "ask4") {
      await answer("⚠️ Deathwish confirmation");
      await safeEdit(
        ctx.telegram,
        chatId,
        msgId,
        `${b("💀 LEVEL 4 — DEATHWISH WARNING")}\n\n` +
          `${quote("5 out of 6 chambers are loaded. Losing wipes your ENTIRE account data (money, items, levels, RP). Winning awards +50,000 Money, EXP, RP & 2 Premium Mysteryboxes.")}\n\n` +
          `${i("Tap below only if you are ready to pull the trigger.")}`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "💀 Pull Trigger (Level 4)", callback_data: `rr:${ownerId}:play:4` }],
              [{ text: "⬅️ Back to Levels", callback_data: `rr:${ownerId}:menu` }],
            ],
          },
        },
      );
      return;
    }

    if (action === "play") {
      const level = Number.parseInt(parts[3], 10);
      if (![1, 2, 3, 4].includes(level)) return answer();

      const sysBot = (await global.db.get({ category: "SYSTEM.TG", id: "single_instance" })) || {};
      if (!sysBot.premium) {
        return answer("⚠️ Premium system must be enabled to play Russian Roulette!", true);
      }

      const prem = await consumeInlinePremiumCredit({
        platform: "TG",
        userId: tapperId,
        cost: 1,
        ignoreOwner: true,
      });
      if (!prem.ok) return answer(prem.reason, true);

      await answer(`🔫 Level ${level} locked in!`);
      const res = await runTelegramRoulette({
        telegram: ctx.telegram,
        chatId,
        editMessageId: msgId,
        sender: tapperId,
        level,
      });
      if (!res.ok) {
        await safeEdit(ctx.telegram, chatId, msgId, res.html, {
          reply_markup: { inline_keyboard: [[{ text: "⬅️ Back to Levels", callback_data: `rr:${ownerId}:menu` }]] },
        });
      }
    }
  }),

  /* ───────────── bomb tile ───────────── */
  cmd(
    {
      name: "bombtile",
      alias: ["mines", "bomb"],
      react: "💣",
      category: "arcade",
      platform: "TG",
      premium: true,
      desc: "Push your luck in a 5x5 minefield. Open safe tiles to multiply your entry fee!",
    },
    async (_bot, msg, { args, prefix, command }) => {
      if (args[0] && /^--info$/i.test(args[0])) {
        return {
          executed: false,
          metadata: await msg.html(bombInstructionsText(prefix, command)),
        };
      }

      return withLock("bomb", async () => {
        const dbData = (await global.db.get({ category: ARCADE, id: "bombtile_sessions" })) || { sessions: {} };
        dbData.sessions ||= {};
        const sender = msg.sender;
        const telegram = msg.telegram;
        const existing = dbData.sessions[sender];

        if (existing) {
          if (existing.messageId) {
            await safeEdit(
              telegram,
              existing.chatId,
              existing.messageId,
              `${i("This board was replaced by a newer message below.")}`,
              { reply_markup: { inline_keyboard: [] } },
            ).catch(() => null);
          }
          const resumed = await msg.reply(
            bombText(existing, { note: b("⚠️ You already have an active game running!") }),
            { parse_mode: "HTML", reply_markup: bombKeyboard(existing, sender) },
          );
          existing.chatId = msg.chat;
          existing.messageId = resumed.message_id;
          await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });
          return { executed: false, metadata: resumed };
        }

        const level = parseInt(args[0]);
        if (![1, 2, 3, 4].includes(level)) {
          return {
            executed: false,
            metadata: await msg.reply(bombLevelText(), {
              parse_mode: "HTML",
              reply_markup: bombLevelKeyboard(sender),
            }),
          };
        }

        const check = cooldownForSpecificCommands(sender, "bombtile", 60 * 1000, 3);
        if (check?.cooldown) {
          return {
            executed: false,
            metadata: await msg.html(`${b("Bomb Tile Cooldown! 🧊")}\n\nLimit reached <i>(3 games in 1 minute)</i>.\nTry again after ${b(check.time)}.`),
          };
        }

        const cfg = BombTile.config[level];
        const lvl = await Leveling.init(sender);
        if ((lvl.user.money || 0) < cfg.entry) {
          return { executed: false, metadata: await msg.html(`⚠️ ${b("Insufficient Funds!")}\n\nYou need at least ${cfg.entry.toLocaleString()} 💵 to play Level ${level}.`) };
        }
        await lvl.addUserItems([{ amount: cfg.entry, id: "money", name: "money", update: "deduct", icon: "💵" }]);

        const session = {
          chatId: msg.chat,
          level,
          entry: cfg.entry,
          bombs: cfg.bombs,
          board: BombTile.createBoard(cfg.bombs),
          openedCount: 0,
          startTime: Date.now(),
        };
        const sent = await msg.reply(bombText(session), {
          parse_mode: "HTML",
          reply_markup: bombKeyboard(session, sender),
        });
        session.messageId = sent.message_id;
        dbData.sessions[sender] = session;
        await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });

        return { executed: true, metadata: sent, usePremiumCredit: 1 };
      });
    },
  ),

  cmd({ on: "callback_query", platform: "TG" }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("bt:")) return;

    const parts = data.split(":");
    const owner = parts[1];
    const action = parts[2];
    const tapperId = String(ctx.from?.id ?? "");
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);

    if (!owner || tapperId !== owner) {
      return answer("⛔ This isn't your Bomb Tile game!", false);
    }

    if (action === "noop") {
      return answer("💎 Tile already opened!", false);
    }

    const telegram = ctx.telegram;
    const cbMsg = ctx.callbackQuery?.message;
    const cbChatId = cbMsg?.chat?.id;
    const cbMsgId = cbMsg?.message_id;

    if (action === "info") {
      await answer();
      if (cbChatId !== undefined && cbMsgId !== undefined) {
        await safeEdit(telegram, cbChatId, cbMsgId, bombInstructionsText(), {
          reply_markup: bombInstructionsKeyboard(owner),
        });
      }
      return;
    }

    if (action === "menu") {
      await answer();
      if (cbChatId !== undefined && cbMsgId !== undefined) {
        await safeEdit(telegram, cbChatId, cbMsgId, bombLevelText(), {
          reply_markup: bombLevelKeyboard(owner),
        });
      }
      return;
    }

    if (action === "again") {
      if (cbChatId === undefined) return answer();

      await withLock("bomb", async () => {
        const [bot, user, group] = await Promise.all([
          global.db.get({ category: "SYSTEM.TG", id: "single_instance" }),
          global.db.get({ category: "USER.TG", id: owner }),
          global.db.get({ category: "GROUP.TG", id: String(cbChatId) }),
        ]);
        if (bot?.sleep) return answer("💤 Bot is currently sleeping.", true);
        if (user?.banned) return answer("⛔ You are banned from using this bot.", true);
        if (group?.banned) return answer("⛔ This group is banned from using this bot.", true);

        if (cbMsgId !== undefined) {
          await telegram
            .editMessageReplyMarkup(cbChatId, cbMsgId, undefined, { inline_keyboard: [] })
            .catch(() => null);
        }

        const dbData = (await global.db.get({ category: ARCADE, id: "bombtile_sessions" })) || { sessions: {} };
        dbData.sessions ||= {};
        const existing = dbData.sessions[owner];

        if (existing) {
          if (existing.messageId) {
            await safeEdit(
              telegram,
              existing.chatId,
              existing.messageId,
              `${i("This board was replaced by a newer message below.")}`,
              { reply_markup: { inline_keyboard: [] } },
            ).catch(() => null);
          }
          const resumed = await telegram.sendMessage(
            cbChatId,
            withSummoner(ctx.from, bombText(existing, { note: b("⚠️ You already have an active game running!") })),
            { parse_mode: "HTML", reply_markup: bombKeyboard(existing, owner), ...cbReplyParams(ctx) },
          );
          existing.chatId = String(cbChatId);
          existing.messageId = resumed.message_id;
          await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });
          await answer("⚠️ Resuming your active game!", false);
          return;
        }

        await answer();
        await telegram.sendMessage(cbChatId, withSummoner(ctx.from, bombLevelText()), {
          parse_mode: "HTML",
          reply_markup: bombLevelKeyboard(owner),
          ...cbReplyParams(ctx),
        });
      });
      return;
    }

    if (action === "lvl") {
      const level = Number.parseInt(parts[3], 10);
      if (![1, 2, 3, 4].includes(level)) return answer();
      if (cbChatId === undefined || cbMsgId === undefined) return answer();

      await withLock("bomb", async () => {
        const dbData = (await global.db.get({ category: ARCADE, id: "bombtile_sessions" })) || { sessions: {} };
        dbData.sessions ||= {};
        const existing = dbData.sessions[owner];

        if (existing) {
          if (existing.messageId && Number(existing.messageId) !== Number(cbMsgId)) {
            await safeEdit(
              telegram,
              existing.chatId,
              existing.messageId,
              `${i("This board was replaced by a newer message below.")}`,
              { reply_markup: { inline_keyboard: [] } },
            ).catch(() => null);
          }
          existing.chatId = String(cbChatId);
          existing.messageId = cbMsgId;
          await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });
          await answer("⚠️ Resuming your active game!", false);
          await safeEdit(
            telegram,
            cbChatId,
            cbMsgId,
            bombText(existing, { note: b("⚠️ You already have an active game running!") }),
            { reply_markup: bombKeyboard(existing, owner) },
          );
          return;
        }

        const check = cooldownForSpecificCommands(owner, "bombtile", 60 * 1000, 3);
        if (check?.cooldown) {
          return answer(`🧊 Cooldown! Limit reached (3 games/min). Try again in ${check.time}.`, true);
        }

        const cfg = BombTile.config[level];
        const lvl = await Leveling.init(owner);
        if ((lvl.user.money || 0) < cfg.entry) {
          return answer(`⚠️ Insufficient Funds! You need at least ${cfg.entry.toLocaleString()} 💵 for Level ${level}.`, true);
        }

        const prem = await consumeBombPremiumCredit(owner);
        if (!prem.ok) {
          return answer(prem.reason, true);
        }

        await lvl.addUserItems([{ amount: cfg.entry, id: "money", name: "money", update: "deduct", icon: "💵" }]);

        const session = {
          chatId: String(cbChatId),
          messageId: cbMsgId,
          level,
          entry: cfg.entry,
          bombs: cfg.bombs,
          board: BombTile.createBoard(cfg.bombs),
          openedCount: 0,
          startTime: Date.now(),
        };
        dbData.sessions[owner] = session;
        await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });

        await answer(`💣 Level ${level} started!`, false);
        await safeEdit(telegram, cbChatId, cbMsgId, bombText(session), {
          reply_markup: bombKeyboard(session, owner),
        });
      });
      return;
    }

    await withLock("bomb", async () => {
      const dbData = await global.db.get({ category: ARCADE, id: "bombtile_sessions" });
      const session = dbData?.sessions?.[owner];

      if (
        !session ||
        (cbChatId !== undefined && String(session.chatId) !== String(cbChatId)) ||
        (cbMsgId !== undefined && Number(session.messageId) !== Number(cbMsgId))
      ) {
        await answer("⏳ This Bomb Tile game has already ended.", false);
        if (cbChatId !== undefined && cbMsgId !== undefined) {
          await telegram.editMessageReplyMarkup(cbChatId, cbMsgId, undefined, { inline_keyboard: [] }).catch(() => null);
        }
        return;
      }

      const lvl = await Leveling.init(owner);

      if (action === "cashout") {
        if (session.openedCount === 0) {
          return answer("⚠️ Open at least one tile before cashing out!", true);
        }
        const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
        const payout = Math.floor(session.entry * mult);
        await lvl.addUserItems([money(payout)]);
        const boardDisplay = BombTile.renderBoard(session.board, true, -1);
        await answer(`💰 Cashed out ${payout.toLocaleString()} 💵!`, false);
        return bombClose(
          owner,
          dbData,
          session,
          telegram,
          `${b("💰 CASHOUT SUCCESSFUL!")}\n\n${b("Multiplier:")} ${code(`${mult.toFixed(2)}x`)}\n${b("Profit:")} +${(payout - session.entry).toLocaleString()} 💵\n\n${b(`Total Payout: ${payout.toLocaleString()} 💵`)}\n\n${boardDisplay}`,
          { won: true },
        );
      }

      if (action !== "t") return answer();
      const idx = Number.parseInt(parts[3], 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= 25) return answer();

      if (session.board[idx]?.opened) {
        return answer("💎 Tile already opened!", false);
      }

      if (session.board[idx].type === "bomb") {
        const boardDisplay = BombTile.renderBoard(session.board, true, idx);
        await answer("💥 KABOOM! You hit a bomb!", false);
        return bombClose(
          owner,
          dbData,
          session,
          telegram,
          `${code("💥💥 KABOOM! 💥💥")}\n\n${b("You hit a bomb! Game Over.")}\n${i(`You lost your ${session.entry.toLocaleString()} 💵 entry fee.`)}\n\n${b("Board Autopsy:")}\n${boardDisplay}`,
          { won: false },
        );
      }

      session.board[idx].opened = true;
      session.openedCount++;

      if (session.openedCount === 25 - session.bombs) {
        const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
        const payout = Math.floor(session.entry * mult);
        const boxType = session.level >= 4 ? "mythic" : session.level === 3 ? "premium" : session.level === 2 ? "epic" : "rare";
        await lvl.addExp(2500, { silent: true });
        await lvl.addRp(300, { silent: true });
        await lvl.addUserItems([
          money(payout),
          { amount: 1, id: `mysterybox_${boxType}`, name: `${boxType} mysterybox`, update: "add", icon: "🎁" },
        ]);
        const boardDisplay = BombTile.renderBoard(session.board, true, -1);
        await answer("🏆 PERFECT CLEAR JACKPOT!", false);
        return bombClose(
          owner,
          dbData,
          session,
          telegram,
          `${b("🏆 PERFECT CLEAR JACKPOT! 🏆")}\n\n${b("You cleared the entire board!")}\n${b("Multiplier:")} ${code(`${mult.toFixed(2)}x`)}\n\n` +
            `${b("💰 MASSIVE REWARDS:")}\n+ ${payout.toLocaleString()} 💵\n+ 2,500 EXP | + 300 RP\n🎁 + 1 ${boxType} Mysterybox\n\n${boardDisplay}`,
          { won: true },
        );
      }

      await global.db.create({ category: ARCADE, id: "bombtile_sessions", data: dbData });
      const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
      const pending = Math.floor(session.entry * mult);
      await answer(`💎 Safe! ${mult.toFixed(2)}x (${pending.toLocaleString()} 💵)`, false);
      await safeEdit(telegram, session.chatId, session.messageId, bombText(session), {
        reply_markup: bombKeyboard(session, owner),
      });
    });
  }),
];
