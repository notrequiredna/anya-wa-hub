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
import { items_metadata } from "#core/leveling/index.js";
import { Leveling } from "#core/leveling/manager.js"; 
import path from "node:path";
import { STATIC_DATA_DIR } from "#core/paths.js";

const getWaSocket = () => global.waBot || global.AnyaBotV3;

/**
 * Renders any Global WebX Hub room using the EXACT same clean local WA UI
 * (`waTurnText` / `waFinalText` + `TicTacToe.generateBoard`), with only the subtle web URL quote.
 */
function formatWaUnifiedGlobalTttText(hubRoom, selfId, { prefix = ".", command = "ttt" } = {}) {
  const localRoom = adaptHubRoomToLocal(hubRoom);
  const myKey = `WA:${selfId}`;
  const viewerSlot = localRoom.playerX.key === myKey ? "X" : localRoom.playerO.key === myKey ? "O" : "X";

  if (localRoom.status === "WAITING") {
    return (
      `*⏳ Waiting for opponent...*\n\n` +
      `\`\`\`Room ID : ${localRoom.roomId}\`\`\`\n` +
      `🌐 *Mode :* \`Global (WA + TG + Web)\`\n\n` +
      `> _🌐 Play on web: ${localRoom.webUrl}_\n` +
      `> _ℹ️ Share \`${prefix + command} ${localRoom.roomId}\` with a friend!_`
    );
  }

  if (localRoom.status === "PLAYING") {
    return waTurnText(localRoom, localRoom.roomId, { viewerSlot, shared: false, prefix, command });
  }

  const outcome = adaptHubOutcomeToLocal(hubRoom, localRoom);
  return `${waFinalText(localRoom, viewerSlot, false, outcome)}\n\n> _🌐 Web: ${getWebXHubUrl()}/games/tictactoe.html_`;
}

function waPlayerLabel(player) {
  if (!player) return "Unknown";
  const plat = String(player.platform || "").toUpperCase();
  if (plat === "WA") return `@${String(player.id).split("@")[0]}`;
  if (plat === "WEBX" || plat === "WEB") return formatWebXPlayerName(player);
  return `${player.name || player.id} \`[${plat}]\``;
}

function waPlayerBoldTurnLabel(player) {
  if (!player) return "*Unknown*";
  const plat = String(player.platform || "").toUpperCase();
  if (plat === "WA") return `*@${String(player.id).split("@")[0]}*`;
  if (plat === "WEBX" || plat === "WEB") return `*${formatWebXPlayerName(player)}*`;
  return `*${player.name || player.id}*`;
}

function waMentions(...players) {
  return [...new Set(players.filter((p) => p && p.platform === "WA" && p.id).map((p) => p.id))];
}

function waRewardText(reward) {
  if (!reward) return "";
  const fastWinStr = reward.isFastWin ? `\n⚡ *Fast Win Bonus!* (+250 💵 | +50 EXP)` : "";
  const lootStr = reward.loot ? `\n🎁 *Loot Drop:* 1x ${reward.loot.type} Mysterybox ${reward.loot.icon}` : "";
  return `\n\n*💰 Rewards Earned:*${fastWinStr}\n+${reward.totalMoney} 💵 | +${reward.totalExp} EXP${lootStr}`;
}

function waTurnText(room, roomId, { prefix = ".", command = "ttt" } = {}) {
  const turnPlayer = room.currentTurnKey === room.playerX.key ? room.playerX : room.playerO;
  const boardDisplay = TicTacToe.generateBoard(room.board);
  const lines = [
    `🧮 *𝗧𝗜𝗖 𝗧𝗔𝗖 𝗧𝗢𝗘*`,
    "",
    `❌ ${waPlayerLabel(room.playerX)}`,
    "vs",
    `⭕ ${waPlayerLabel(room.playerO)}`,
    "",
    `⏱️ ${waPlayerBoldTurnLabel(turnPlayer)}'s turn`,
    "",
    boardDisplay,
    "",
    `> Reply a number (1–9) to play, or type *surrender*.`,
  ];
  if (room.webUrl) {
    lines.push("", `> 🌐 Web: ${room.webUrl}`);
  }
  return lines.join("\n");
}

function waFinalText(room, viewerSlot, shared, outcome) {
  const boardDisplay = TicTacToe.generateBoard(outcome.board || room.board);
  const viewerPlayer = viewerSlot === "X" ? room.playerX : viewerSlot === "O" ? room.playerO : null;

  if (outcome.kind === "tie") {
    const tieReason = outcome.unwinnable ? " (Unwinnable Board)" : "";
    return `🤝 *It's a Tie!${tieReason}*\n\n${boardDisplay}\n\n_Nobody wins this time!_\n\n*💰 Consolation:* +${outcome.tieMoney} 💵 | +${outcome.tieExp} EXP (Both Players)`;
  }

  const winnerTag = waPlayerLabel(outcome.winner);
  const loserTag = waPlayerLabel(outcome.loser);
  const rewardStr = waRewardText(outcome.reward);
  const isViewerWinner = viewerPlayer && viewerPlayer.key === outcome.winner.key;
  const isViewerLoser = viewerPlayer && viewerPlayer.key === outcome.loser.key;

  if (outcome.kind === "surrender") {
    const reason = outcome.reason || "surrendered";
    if (shared) return `🏆 ${loserTag} ${reason}! ${winnerTag} won!${rewardStr}`;
    if (isViewerLoser) return `🏳️ You ${reason} to ${winnerTag}!`;
    return `🏆 ${loserTag} ${reason}! You won!${rewardStr}`;
  }

  if (outcome.kind === "timeout") {
    if (shared) return `⏳ *${loserTag} took too long!* ${winnerTag} wins by default!${rewardStr}`;
    if (isViewerLoser) return `⏳ *Time's up!* ${winnerTag} wins!`;
    return `⏳ *${loserTag} took too long!* You win by default!${rewardStr}`;
  }

  if (shared || isViewerWinner) {
    return `🏆 *${winnerTag} Won the game!*\n\n${boardDisplay}${rewardStr}`;
  }
  return `👎🏻 *You got defeated by ${winnerTag}!*\n\n${boardDisplay}\n\n*Better luck next time!*`;
}

registerTttTransport("WA", {
  async sendWaiting({ roomId, room, prefix, command }) {
    const sock = getWaSocket();
    if (!sock) return null;
    const modeLine =
      room.scope === "local"
        ? `📍 *Mode :* \`WhatsApp Only (--local)\``
        : `🌐 *Mode :* \`Global (WA + TG + Web)\``;
    const text =
      `*⏳ Waiting for opponent...*\n\n` +
      `\`\`\`Room ID : ${roomId}\`\`\`\n${modeLine}\n\n` +
      `> _ℹ️ Type *${prefix + command} <ROOM_ID>* for a private room, or *${prefix + command} --local* for WhatsApp-only matchmaking._`;
    const sent = await sock.sendMessage(room.playerX.chat, { text });
    return sent?.key || null;
  },

  async deleteRef({ chat, ref }) {
    const sock = getWaSocket();
    if (!sock || !ref) return;
    await sock.sendMessage(chat, { delete: ref }).catch(() => null);
  },

  async sendMatchStart({ roomId, room, viewerSlot, shared, prefix, command }) {
    const sock = getWaSocket();
    if (!sock) return null;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    const isCross = room.playerX.platform !== room.playerO.platform;
    const mentions = waMentions(room.playerX, room.playerO);

    const joinText =
      `*🎉 Match started!${isCross ? " (Cross-Platform 🌐)" : ""}*\n\n` +
      `\`\`\`ID : ${roomId}\`\`\`\n\n` +
      `*❌ :* ${waPlayerLabel(room.playerX)}\n      _vs_\n*⭕ :* ${waPlayerLabel(room.playerO)}`;
    const joinMsg = await sock.sendMessage(targetChat, { text: joinText, mentions });
    const boardText = waTurnText(room, roomId, { viewerSlot, shared, predictions: null, prefix, command });
    const boardMsg = await sock.sendMessage(targetChat, { text: boardText, mentions }, { quoted: joinMsg });
    return boardMsg?.key || null;
  },

  async updateBoard({ roomId, room, viewerSlot, shared, prevRef, predictions, prefix, command }) {
    const sock = getWaSocket();
    if (!sock) return prevRef;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    if (prevRef) await sock.sendMessage(targetChat, { delete: prevRef }).catch(() => null);
    const mentions = waMentions(room.playerX, room.playerO);
    const text = waTurnText(room, roomId, { viewerSlot, shared, predictions, prefix, command });
    const sent = await sock.sendMessage(targetChat, { text, mentions });
    return sent?.key || null;
  },

  async sendFinal({ room, viewerSlot, shared, prevRef, outcome }) {
    const sock = getWaSocket();
    if (!sock) return;
    const targetChat = viewerSlot === "O" ? room.playerO.chat : room.playerX.chat;
    if (prevRef) await sock.sendMessage(targetChat, { delete: prevRef }).catch(() => null);
    const mentions = waMentions(room.playerX, room.playerO);
    const text = waFinalText(room, viewerSlot, shared, outcome);
    await sock.sendMessage(targetChat, { text, mentions }).catch(() => null);
  },

  async sendWaitingTimeout({ roomId, room }) {
    const sock = getWaSocket();
    if (!sock) return;
    await sock.sendMessage(room.playerX.chat, {
      text: `*⏳ Time's Up!*\n\n\`\`\`Matchmaking closed!\`\`\` _(no opponent joined!)_\n\n> \`\`\`Room ID : ${roomId}\`\`\``,
    }).catch(() => null);
  },
});

async function cleanStaleQuizSessions(dbData) {
    let changed = false;
    const now = Date.now();
    
    for (const [sender, session] of Object.entries(dbData.sessions)) {
        if (now - session.startTime > session.timeLimit + 5000) {
            delete dbData.sessions[sender];
            if (global.quizTimeouts && global.quizTimeouts[sender]) {
                clearTimeout(global.quizTimeouts[sender]);
                delete global.quizTimeouts[sender];
            }
            changed = true;
        }
    }
    
    if (changed) {
        await global.db.create({ category: "ARCADE.WA", id: "quiz_sessions", data: dbData });
    }
    return dbData;
}

export default [
    cmd({
        on: "category",
        category: "arcade",
        category_symbol: "🎲",
        commands_symbol: "🧩",
        category_desc: "Various types of fun arcade games.",
    }),

    cmd({
        name: "truth",
        alias: ["truths"],
        react: "🎀",
        category: "arcade",
        desc: "Unique and bold questions.",
        exp: 50,
    }, async (AnyaBotV3, msg) => {
const json = JSON.parse(
  await fs.readFile(path.join(STATIC_DATA_DIR, "truth&dare.json"), "utf8"),
);
            const random = func.pickRandom(json.truths);
            return {
            executed: true,
            metadata: await msg.reply(
              `🎀 *@${msg.senderLidNum} Chose The Truth!*\n\n➥ *${random}*\n\n_*Reply with a number below:*_\n\`1️⃣\` Next Truth   \`2️⃣\` Dare\n\n> _qa3#28_`,
              { mentions: [msg.sender] },
            )
            };
}),

    cmd({
        name: "dare",
        alias: ["dares"],
        react: "🗿",
        category: "arcade",
        desc: "Unique and bold dares.",
        exp: 50,
    }, async (AnyaBotV3, msg) => {
const json = JSON.parse(
  await fs.readFile(path.join(STATIC_DATA_DIR, "truth&dare.json"), "utf8"),
);
            const random = func.pickRandom(json.dares);
            return {
            executed: true,
            metadata: await msg.reply(
              `🗿 *@${msg.senderLidNum} Chose The Dare!*\n\n➥ *${random}*\n\n_*Reply with a number below:*_\n\`1️⃣\` Next Dare   \`2️⃣\` Truth\n\n> _qa3#29_`,
              { mentions: [msg.sender] },
            )
            };
}),

    cmd({
        name: "tictactoe",
        alias: ["ttt"],
        react: "🧮",
        category: "arcade",
        usage: "[--global|--local|--private|roomId|--surrender]",
        desc: "Play Global (WA + TG + Web) or WhatsApp-only Tic-Tac-Toe.",
        exp: 50,
    }, async (AnyaBotV3, msg, { args, prefix, command }) => {
        global.waBot = AnyaBotV3;
        global.AnyaBotV3 = AnyaBotV3;

        const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
        const wantsSurrender = args.some((a) => /^(--surrender|-s|surrender|quit|cancel)$/i.test(a));
        const wantsLocal = args.some((a) => /^(--local|-l|local)$/i.test(a));
        const wantsGlobal = args.some((a) => /^(--global|-g|global|web)$/i.test(a));
        const wantsPrivate = args.some((a) => /^(--private|-p|private|new)$/i.test(a));
        const explicitRoom = args.find((a) => a && !a.startsWith("-") && !/^(local|global|web|private|new|surrender|quit|cancel)$/i.test(a));

        if (wantsSurrender && getActiveWebTttSession("WA", selfId)) {
            const sr = await surrenderWebTtt({ platform: "WA", userId: selfId });
            if (!sr.ok) return { executed: false, metadata: await msg.reply(`❌ ${sr.error}`) };
            return { executed: true, metadata: await msg.reply("🏳️ Left your Global Tic-Tac-Toe match.") };
        }

        if (args.length === 0) {
            const activeGlobal = getActiveWebTttSession("WA", selfId);
            if (activeGlobal?.room) {
                return { executed: false, metadata: await msg.reply(formatWaUnifiedGlobalTttText(activeGlobal.room, selfId, { prefix, command })) };
            }
            const existing = await getPlayerTttRoom("WA", msg.sender);
            if (!existing) {
                const picker =
                    `🧮 *TIC-TAC-TOE*\n\n` +
                    `_Choose how you want to matchmake:_\n\n` +
                    `_*Reply with a number below:*_\n` +
                    `\`1️⃣\` 🌐 Global Matchmaking _(WA + TG + Web)_\n` +
                    `\`2️⃣\` 📱 WhatsApp Only\n\n` +
                    `> _Join room: \`${prefix + command} <roomId>\` • Private: \`${prefix + command} --private\`_\n` +
                    `> _Web: ${getWebXHubUrl()}/games/tictactoe.html_\n> _qa3#56_`;
                return { executed: false, metadata: await msg.reply(picker) };
            }
        }

        if (!wantsLocal && !wantsSurrender && (wantsGlobal || wantsPrivate || explicitRoom)) {
            const gRes = await joinWebTtt({
                platform: "WA",
                userId: selfId,
                name: msg.pushName || `@${selfId}`,
                chatId: msg.chat,
                roomCode: explicitRoom ? explicitRoom.toUpperCase() : null,
                createPrivate: wantsPrivate,
                onUpdate: async (room) => {
                    await msg.reply(formatWaUnifiedGlobalTttText(room, selfId, { prefix, command })).catch(() => {});
                },
            });
            if (gRes.ok) {
                return { executed: true, metadata: await msg.reply(formatWaUnifiedGlobalTttText(gRes.room, selfId, { prefix, command })) };
            }
            // Seamless automatic fallback to local WA+TG engine if WebX Hub is unreachable
        }

        const res = await joinOrCreateTtt({
            platform: "WA",
            id: msg.sender,
            name: msg.pushName || msg.senderLidNum || String(msg.sender).split("@")[0],
            chat: msg.chat,
            args,
            prefix,
            command,
        });

        if (!res.ok) {
            if (res.code === "NO_ACTIVE_MATCH" || res.code === "NOT_PLAYING") {
                return { executed: false, metadata: await msg.reply("❌ You aren't in an active match to surrender from.") };
            }
            if (res.code === "INVALID_ROOM_ID") {
                return { executed: false, metadata: await msg.reply("⚠️ Room IDs may only use letters, numbers, `_` and `-` (max 24).") };
            }
            if (res.code === "ALREADY_WAITING") {
                return { executed: false, metadata: await msg.reply(`*⏳ You are already waiting in a room!*\n\n\`\`\`Room ID : ${res.roomId}\`\`\``) };
            }
            if (res.code === "ALREADY_PLAYING") {
                return {
                    executed: false,
                    metadata: await msg.reply(
                        `❗ You are already playing against ${waPlayerLabel(res.opponent)} in room *${res.roomId}*.\n\n> Type \`${prefix + command} --surrender\` to quit.`,
                        { mentions: waMentions(res.opponent) },
                    ),
                };
            }
            if (res.code === "ROOM_FULL") {
                return { executed: false, metadata: await msg.reply(`⚠️ Room *${res.roomId}* is full.`) };
            }
            if (res.code === "LOCAL_ONLY_ROOM") {
                return {
                    executed: false,
                    metadata: await msg.reply(`🔒 Room *${res.roomId}* is restricted to \`${res.allowedPlatform}\` players only (--local).`),
                };
            }
            return { executed: false, metadata: await msg.reply("⚠️ Unable to start Tic-Tac-Toe right now.") };
        }

        return { executed: true, metadata: res.waitingRef || null };
    }),

    cmd({
        name: "deletettt",
        alias: ["deletetictactoe", "deltictactoe", "dttt"],
        react: "🗑️",
        category: "arcade",
        desc: "Delete your active or waiting tic tac toe session.",
    }, async (AnyaBotV3, msg, { args, prefix, command }) => {
        global.waBot = AnyaBotV3;
        global.AnyaBotV3 = AnyaBotV3;

        const confirm = Boolean(args[0] && /^confirm$/i.test(args[0]));
        const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
        const activeGlobal = getActiveWebTttSession("WA", selfId);
        if (activeGlobal) {
            if (activeGlobal.room?.status === "PLAYING" && !confirm) {
                return {
                    executed: false,
                    metadata: await msg.reply(`⚠️ You are currently in a running Global match!\n\nDeleting this session will count as a *surrender*. To confirm, type:\n\`${prefix + command} confirm\``),
                };
            }
            await surrenderWebTtt({ platform: "WA", userId: selfId });
            return { executed: true, metadata: await msg.reply("✅ Your Global Tic-Tac-Toe session has been deleted.") };
        }

        const res = await deleteTttSession({
            platform: "WA",
            id: msg.sender,
            confirm,
        });

        if (!res.ok) {
            if (res.code === "CONFIRM_REQUIRED") {
                return {
                    executed: false,
                    metadata: await msg.reply(`⚠️ You are currently in a running match!\n\nDeleting this session will count as a *surrender*. To confirm, please type:\n\`${prefix + command} confirm\``),
                };
            }
            return { executed: false, metadata: await msg.reply("❌ You don't have any active Tic-Tac-Toe sessions to delete.") };
        }

        if (res.action === "cancelled_waiting") {
            return { executed: true, metadata: await msg.reply("✅ Your pending matchmaking session has been successfully deleted.") };
        }
        return { executed: true, metadata: null };
    }),

    cmd({ on: "text" }, async (AnyaBotV3, msg) => {
        const text = msg.body?.toLowerCase().trim();
        if (!/^[1-9]$/.test(text) && !/^surrender$/i.test(text)) return;

        global.waBot = AnyaBotV3;
        global.AnyaBotV3 = AnyaBotV3;

        const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
        const gSess = getActiveWebTttSession("WA", selfId);
        if (gSess && String(gSess.chatId) === String(msg.chat)) {
            if (/^surrender$/i.test(text)) {
                await surrenderWebTtt({ platform: "WA", userId: selfId });
                await msg.reply("🏳️ Left your Global Tic-Tac-Toe match.").catch(() => {});
                return;
            }
            const cell = parseInt(text, 10) - 1;
            const gRes = await playWebTttMove({ platform: "WA", userId: selfId, cell });
            if (!gRes.ok) return msg.reply(`⚠️ ${gRes.error}`).catch(() => {});
            await msg.reply(formatWaUnifiedGlobalTttText(gRes.room, selfId)).catch(() => {});
            return;
        }

        if (/^surrender$/i.test(text)) {
            await surrenderTtt({ platform: "WA", id: msg.sender });
            return;
        }

        const res = await playTttMove({
            platform: "WA",
            id: msg.sender,
            cellIndex: parseInt(text, 10) - 1,
        });
        if (!res.ok) {
            if (res.code === "NOT_YOUR_TURN") await msg.reply("⏳ It's not your turn!", { quoted: msg });
            else if (res.code === "CELL_TAKEN") await msg.reply("⚠️ That spot is already taken!", { quoted: msg });
        }
    }),

    cmd({
        name: "quiz",
        alias: ["quize", "trivia"],
        react: "🧠",
        category: "arcade",
        desc: "Test your knowledge with global trivia!",
        premium: true, 
    }, async (AnyaBotV3, msg) => {
        while (global.quizMatchmakingLock) await new Promise(resolve => setTimeout(resolve, 50));
        global.quizMatchmakingLock = true;
        
        try {
            let rawData = (await global.db.get({ category: "ARCADE.WA", id: "quiz_sessions" })) || { sessions: {} };
let dbData = await cleanStaleQuizSessions(rawData);
            const sender = msg.sender;

            if (dbData.sessions[sender]) {
                return { executed: false, metadata: await msg.reply("⚠️ You already have an active trivia question running! Answer it or let it timeout.") };
            }

            const qData = await QuizHandler.fetchQuestion();
            if (!qData) return { executed: false, metadata: await msg.reply("❌ Failed to fetch a question from the server. Try again later.") };

            const sessionData = QuizHandler.buildSession(qData, sender, msg.chat);
            const questionMsg = await msg.reply(sessionData.uiText);
            sessionData.msgKey = questionMsg.key;
            dbData.sessions[sender] = sessionData;
            await global.db.create({ category: "ARCADE.WA", id: "quiz_sessions", data: dbData });

            if (!global.quizTimeouts) global.quizTimeouts = {};
            global.quizTimeouts[sender] = setTimeout(async () => {
                let freshDb = await global.db.get({ category: "ARCADE.WA", id: "quiz_sessions" });
                if (freshDb && freshDb.sessions[sender]) {
                    delete freshDb.sessions[sender];
                    await global.db.create({ category: "ARCADE.WA", id: "quiz_sessions", data: freshDb });
                    await msg.reply(`⏳ *Time's Up!*\n\n@${msg.senderLidNum} took too long to answer. The correct answer was option *${sessionData.correctIndex}*. No rewards given!\n\n_*Reply with a number below:*_\n\`1️⃣\` Try Again\n\n> _qa3#31_`, { quoted: questionMsg, mentions: [sender] });
                }
            }, sessionData.timeLimit);

            return { executed: true, metadata: questionMsg, usePremiumCredit: 1 };
        } finally {
            global.quizMatchmakingLock = false;
        }
    }),

    cmd({ on: "text" }, async (AnyaBotV3, msg) => {
        const text = msg.body?.trim();
        if (!/^[1-5]$/.test(text)) return; 

        let rawData = await global.db.get({ category: "ARCADE.WA", id: "quiz_sessions" });
if (!rawData || !rawData.sessions) return;

let dbData = await cleanStaleQuizSessions(rawData);
const sender = msg.sender;
const session = dbData.sessions[sender];
        
        if (!session || session.chatId !== msg.chat) return;

        const answerInt = parseInt(text);
        if (answerInt > session.surrenderIndex) return msg.reply("⚠️ Invalid option! Please select a valid number.");

        while (global.quizMatchmakingLock) await new Promise(resolve => setTimeout(resolve, 50));
        global.quizMatchmakingLock = true;

        try {
            if (global.quizTimeouts && global.quizTimeouts[sender]) {
                clearTimeout(global.quizTimeouts[sender]);
                delete global.quizTimeouts[sender];
            }
            delete dbData.sessions[sender];
            await global.db.create({ category: "ARCADE.WA", id: "quiz_sessions", data: dbData });

            if (answerInt === session.surrenderIndex) {
                return msg.reply(`🏳️ You gave up!\n\nThe correct answer was option *${session.correctIndex}*. Better luck next time!`, { quoted: msg });
            }

            if (answerInt !== session.correctIndex) {
                return msg.reply(`❌ *Wrong Answer!*\n\nThe correct answer was option *${session.correctIndex}*. No rewards for you!\n\n_*Reply with a number below:*_\n\`1️⃣\` Try Again\n\n> _qa3#31_`, { quoted: msg });
            }

            const reward = QuizHandler.calculateReward(session.difficulty, session.startTime);
            
            try {
                const lvl = await Leveling.init(sender);
                await lvl.addExp(reward.exp, { silent: true });
                if (reward.rp) await lvl.addRp(reward.rp, { silent: true });
                await lvl.addUserItems([{ amount: reward.money, id: "money", name: "money", update: "add", icon: "💵" }]);
            } catch (error) {
                logIt.error("Failed to add Trivia rewards:", error);
            }

            const speedText = reward.isFast ? `\n⚡ _Fast Answer Bonus Applied! (${reward.timeTaken}s)_` : `\n⏱️ _Answered in ${reward.timeTaken}s_`;
            
            return msg.reply(`✅ *Correct Answer!*\n${speedText}\n\n*💰 Rewards Earned:*\n+${reward.money} 💵 | +${reward.exp} EXP | +${reward.rp || 0} RP\n\n_*Reply with a number below:*_\n\`1️⃣\` Next Quiz\n\n> _qa3#31_`, { quoted: msg });

        } finally {
            global.quizMatchmakingLock = false;
        }
    }),
    
    cmd({
        name: "russianroulette",
        alias: ["rr", "roulette"],
        react: "🔫",
        category: "arcade",
        premium: { ignoreOwner: true, forcePremium: true },
        desc: "High stakes Russian Roulette with your database stats! 4 levels of risk.",
    }, async (AnyaBotV3, msg, { args, prefix, command }) => {
        const level = parseInt(args[0]);
        if (![1, 2, 3, 4].includes(level)) {
            const helpText = `*🔫 RUSSIAN ROULETTE — CHOOSE LEVEL*\n\n` +
                             `_*Reply with a number below to play:*_\n` +
                             `\`1️⃣\` _*win* 200~500 | *lose* 1,000~1,500 (1 Bullet)_\n` +
                             `\`2️⃣\` _*win* 1,000~1,500 | *lose* 3,000~5,000 (2 Bullets)_\n` +
                             `\`3️⃣\` _*win* 3,000~5,000 | *lose* 10,000~15,000 (3 Bullets)_\n` +
                             `\`4️⃣\` _*win* massive | *lose* ALL account data (5 Bullets 💀)_\n\n` +
                             `> _Or run \`${prefix + command} 2\`_\n> _qa3#32_`;
            return { executed: false, metadata: await msg.reply(helpText) };
        }

        const check = cooldownForSpecificCommands(msg.sender, "rr", 60 * 60 * 1000, 3);
        if (check?.cooldown) {
            return { executed: false, metadata: await msg.reply(`_*Russian Roulette Cooldown! 🧊*_\n\nLimit reached _(3 games in 1 hour)_.\nTry again after _*${check.time}*_.`) };
        }

        const sender = msg.sender;
        const lvl = await Leveling.init(sender);
        const currentMoney = lvl.user.money || 0;
        const currentExp = lvl.exp || 0;
        const currentRp = lvl.rp || 0;

        const minReq = { 1: 1000, 2: 5000, 3: 15000, 4: 50000 }[level];
        if (currentMoney < minReq || currentExp < minReq) {
            return { executed: false, metadata: await msg.reply(`⚠️ *Insufficient Stats!*\n\nYou are too weak to play Level ${level}. You need at least ${minReq} Money and EXP to risk it!`) };
        }

        const bullets = level === 4 ? 5 : level;
        const isDead = Math.floor(Math.random() * 6) < bullets;
        const getRand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
        
        let winExp = 0, winRp = 0, winMoney = 0;
        let loseExp = 0, loseRp = 0, loseMoney = 0;

        if (level === 1) { winExp = getRand(400, 700); winRp = Math.round(winExp * 0.5); winMoney = getRand(400, 700); loseExp = getRand(750, 1200); loseRp = Math.round(loseExp * 0.5); loseMoney = getRand(750, 1200); }
        if (level === 2) { winExp = getRand(1500, 2500); winRp = Math.round(winExp * 0.5); winMoney = getRand(1500, 2500); loseExp = getRand(2500, 4000); loseRp = Math.round(loseExp * 0.5); loseMoney = getRand(2500, 4000); }
        if (level === 3) { winExp = getRand(5000, 8000); winRp = Math.round(winExp * 0.5); winMoney = getRand(5000, 8000); loseExp = getRand(6000, 10000); loseRp = Math.round(loseExp * 0.5); loseMoney = getRand(6000, 10000); }
        if (level === 4 && !isDead) { winExp = 15000; winRp = 10000; winMoney = 100000; }

        const chamber = (offset) => `[ ${Array.from({ length: 6 }, (_, i) => ((i + offset) % 6 < bullets ? "🔴" : "⚪")).join(" ")} ]`;
        const rrHeader = `\`🎰 RUSSIAN ROULETTE [Level ${level}/4 • ${bullets} Bullet${bullets > 1 ? "s" : ""}]\``;
        const initialMsg = await msg.reply(
          `${rrHeader}\n\n🔫 _Loading ${bullets} round${bullets > 1 ? "s" : ""} into the chamber..._\n\n\`\`\`${chamber(0)}\`\`\``,
        );
        await new Promise((r) => setTimeout(r, 1400));
        await msg.edit(`${rrHeader}\n\n🌀 _Spinning the cylinder..._\n\n\`\`\`${chamber(2)}\`\`\``, { key: initialMsg.key }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1400));
        await msg.edit(`${rrHeader}\n\n🎯 _Locking the chamber in place..._\n\n\`\`\`[ ❓ ❓ ❓ ❓ ❓ ❓ ]\`\`\``, { key: initialMsg.key }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1400));
        await msg.edit(`${rrHeader}\n\n👆 *Pulling the trigger...*\n\n\`\`\`3... 2... 1...\`\`\``, { key: initialMsg.key }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));

        const dbId = msg.senderLidNum || sender.split("@")[0]; 
        let resultText = "";

        if (isDead) {
            if (level === 4) {
                await global.db.delete({ category: "USER.WA", id: dbId });
                resultText = `\`\`\`💥💥 *BANG!* 💥💥\`\`\`\n\n` +
                             `*💀 You pulled the trigger and the chamber was loaded...*\n\n` +
                             `*🪦 YOUR ENTIRE DATABASE ACCOUNT HAS BEEN WIPED.*\n` +
                             `_All money, items, levels, and RP are permanently gone._`;
            } else {
                const actualExpLoss = Math.min(currentExp, loseExp);
                const actualRpLoss = Math.min(currentRp, loseRp);
                const actualMoneyLoss = Math.min(currentMoney, loseMoney);

                const updatePayload = {
                    id: dbId,
                    exp: Math.max(0, currentExp - actualExpLoss),
                    rp: Math.max(0, currentRp - actualRpLoss),
                    money: Math.max(0, currentMoney - actualMoneyLoss)
                };
                await global.db.create({ data: updatePayload, category: "USER.WA" });

                resultText = `\`\`\`💥💥 *BANG!* 💥💥\`\`\`\n\n` +
                             `*💀 You pulled the trigger and the chamber was loaded...*\n` +
                             `_You survived the hospital trip, but the bills cost you:_\n\n` +
                             `*🔻 Stats Lost:*\n` +
                             `- ${actualMoneyLoss} 💵\n` +
                             `- ${actualExpLoss} EXP\n` +
                             `- ${actualRpLoss} RP`;
            }
        } else {
            if (level === 4) {
                await lvl.addExp(winExp, { silent: true });
                await lvl.addRp(winRp, { silent: true });
                await lvl.addUserItems([
                    { amount: winMoney, id: "money", name: "money", update: "add", icon: "💵" },
                    { amount: 2, id: "mysterybox_mythic", name: "mythic mysterybox", update: "add", icon: "✨" }
                ]);
                
                resultText = `\`\`\`💨💨 *CLICK* 💨💨\`\`\`\n\n` +
                             `*😮‍💨 The chamber was empty! You survived the Deathwish!*\n\n\n` +
                             `*💰 MASSIVE REWARDS EARNED:*\n` +
                             `+ ${winMoney.toLocaleString()} 💵\n` +
                             `+ ${winExp.toLocaleString()} EXP\n` +
                             `+ ${winRp.toLocaleString()} RP\n` +
                             `✨ + 2 Mythic Mysterybox`;
            } else {
                await lvl.addExp(winExp, { silent: true });
                await lvl.addRp(winRp, { silent: true });
                await lvl.addUserItems([{ amount: winMoney, id: "money", name: "money", update: "add", icon: "💵" }]);
                
                resultText = `\`\`\`💨💨 *CLICK* 💨💨\`\`\`\n\n` +
                             `*😮‍💨 The chamber was empty. You live another day!*\n\n\n` +
                             `*💰 Rewards Earned:*\n` +
                             `+ ${winMoney} 💵\n` +
                             `+ ${winExp} EXP\n` +
                             `+ ${winRp} RP`;
            }
        }

        return { executed: true, metadata: await msg.reply(resultText, { quoted: initialMsg }), usePremiumCredit: 1 };
    }),

    cmd({
        name: "bombtile",
        alias: ["mines", "bomb"],
        react: "💣",
        category: "arcade",
        premium: true,
        desc: "Push your luck in a 5x5 minefield. Open safe tiles to multiply your entry fee!",
    }, async (AnyaBotV3, msg, { args, prefix, command }) => {
        if (args[0] && /^--info$/i.test(args[0])) {
            const infoText = `*💣 BOMB TILE - HOW TO PLAY*\n\n` +
                             `1️⃣ Start a game using \`${prefix + command} <level>\`.\n` +
                             `2️⃣ You will see a 5x5 grid of boxes 📦.\n` +
                             `3️⃣ Look at the Reference Map to find the tile number you want to open.\n` +
                             `4️⃣ Reply to the board with that number (e.g., \`12\`) to open the tile.\n` +
                             `5️⃣ *Multi-tap:* You can open multiple tiles at once by replying with spaces (e.g., \`3 8 14 22\`).\n` +
                             `6️⃣ If you open a safe tile 💎, your multiplier goes up!\n` +
                             `7️⃣ If you hit a bomb 💣, you lose your entry fee and the game ends.\n` +
                             `8️⃣ Type \`cashout\` at any time to take your pending money and leave!`;
            return { executed: false, metadata: await msg.reply(infoText) };
        }

        const check = cooldownForSpecificCommands(msg.sender, "bombtile", 60 * 1000, 3);
        if (check?.cooldown) {
            return { executed: false, metadata: await msg.reply(`_*Bomb Tile Cooldown! 🧊*_\n\nLimit reached _(3 games in 1 minute)_.\nTry again after _*${check.time}*_.`) };
        }

        while (global.bombMatchmakingLock) await new Promise(resolve => setTimeout(resolve, 50));
        global.bombMatchmakingLock = true;
        
        try {
            let dbData = (await global.db.get({ category: "ARCADE.WA", id: "bombtile_sessions" })) || { sessions: {} };
            const sender = msg.sender;

            if (dbData.sessions[sender]) {
                const session = dbData.sessions[sender];
                const currentMult = BombTile.getMultiplier(session.bombs, session.openedCount);
                const currentPending = Math.floor(session.entry * currentMult);
                const boardDisplay = BombTile.renderBoard(session.board, false);
                
                const resumeMsg = `⚠️ *You already have an active game running!*\n> _Reply to this board to continue or type \`cashout\`._\n\n\n` +
                                  `*🎰 BOMB TILE [Multiplier: \`${currentMult.toFixed(2)}x\`] 🎰*\n> _💥Bombs : ${session.bombs}_\n\n\n` +
                                  `${boardDisplay}\n\n${BombTile.getMap()}\n\n\n` +
                                  `*💰 Pending: ${currentPending} 💵*`;

                return { executed: false, metadata: await msg.reply(resumeMsg) };
            }

            const level = parseInt(args[0]);
            if (![1, 2, 3, 4].includes(level)) {
                const helpText = `*Choose your Bomb Tile Level 💣*\n\n` +
                                 `\`\`\`1:\`\`\` _500 💵 Entry | 3 Bombs_\n` +
                                 `\`\`\`2:\`\`\` _2,500 💵 Entry | 7 Bombs_\n` +
                                 `\`\`\`3:\`\`\` _10,000 💵 Entry | 13 Bombs_\n` +
                                 `\`\`\`4:\`\`\` _50,000 💵 Entry | 20 Bombs_\n\n` +
                                 `*e.g.: ${prefix + command} 2*\n> _Type \`${prefix + command} --info\` for instructions._`;
                return { executed: false, metadata: await msg.reply(helpText) };
            }

            const cfg = BombTile.config[level];
            const lvl = await Leveling.init(sender);
            const currentMoney = lvl.user.money || 0;

            if (currentMoney < cfg.entry) {
                return { executed: false, metadata: await msg.reply(`⚠️ *Insufficient Funds!*\n\nYou need at least ${cfg.entry} 💵 to play Level ${level}.`) };
            }

            await lvl.addUserItems([{ amount: cfg.entry, id: "money", name: "money", update: "deduct", icon: "💵" }]);

            const newSession = {
                chatId: msg.chat,
                level: level,
                entry: cfg.entry,
                bombs: cfg.bombs,
                board: BombTile.createBoard(cfg.bombs),
                openedCount: 0,
                startTime: Date.now()
            };

            dbData.sessions[sender] = newSession;
            await global.db.create({ category: "ARCADE.WA", id: "bombtile_sessions", data: dbData });

            const boardDisplay = BombTile.renderBoard(newSession.board, false);
            const initialMsg = `*🎰 BOMB TILE [Multiplier: \`1.00x\`] 🎰*\n> _💥Bombs : ${cfg.bombs}_\n\n\n${boardDisplay}\n\n${BombTile.getMap()}\n\n\n*💰 Pending: ${cfg.entry} 💵*\n> Reply with *one or more tile number(s)* to open or type *cashout*, _(e.g.: 1 10 12)_`;

            return { executed: true, metadata: await msg.reply(initialMsg), usePremiumCredit: 1 };

        } finally {
            global.bombMatchmakingLock = false;
        }
    }),
    
    cmd({ on: "text" }, async (AnyaBotV3, msg) => { 
    const text = msg.body?.trim();
            const isCashout = /^cashout$/i.test(text);
        const tileNumbers = text.match(/\b([1-9]|1[0-9]|2[0-5])\b/g)?.map(Number) || [];

        if (isCashout || tileNumbers.length > 0) {
            while (global.bombMatchmakingLock) await new Promise(resolve => setTimeout(resolve, 50));
            global.bombMatchmakingLock = true;
            try {
                let dbData = await global.db.get({ category: "ARCADE.WA", id: "bombtile_sessions" });
                if (!dbData || !dbData.sessions || !dbData.sessions[msg.sender]) return;
                
                let session = dbData.sessions[msg.sender];
                if (session.chatId !== msg.chat) return;

                const lvl = await Leveling.init(msg.sender);

                if (isCashout) {
                    if (session.openedCount === 0) {
                        await msg.reply(`⚠️ You haven't opened any tiles yet! Open at least one before cashing out.`);
                        return;
                    }
                    const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
                    const payout = Math.floor(session.entry * mult);
                    await lvl.addUserItems([{ amount: payout, id: "money", name: "money", update: "add", icon: "💵" }]);
                    
                    delete dbData.sessions[msg.sender];
                    await global.db.create({ category: "ARCADE.WA", id: "bombtile_sessions", data: dbData });
                    
                    await msg.reply(`*💰 CASHOUT SUCCESSFUL!*\n\n*Multiplier:* \`${mult.toFixed(2)}x\`\n*Profit:* +${payout - session.entry} 💵\n\n*Total Payout:* ${payout} 💵`);
                    return;
                }

                const validMoves = [...new Set(tileNumbers)].filter(n => !session.board[n - 1].opened);
                if (validMoves.length === 0) return;

                let hitBombIndex = -1;
                for (let move of validMoves) {
                    let idx = move - 1;
                    if (session.board[idx].type === 'bomb') {
                        hitBombIndex = idx;
                        break;
                    } else {
                        session.board[idx].opened = true;
                        session.openedCount++;
                    }
                }

                if (hitBombIndex !== -1) {
                    const boardDisplay = BombTile.renderBoard(session.board, true, hitBombIndex);
                    delete dbData.sessions[msg.sender];
                    await global.db.create({ category: "ARCADE.WA", id: "bombtile_sessions", data: dbData });
                    
                    await msg.reply(`\`\`\`💥💥 KABOOM! 💥💥\`\`\`\n\n*You hit a bomb! Game Over.*\n_You lost your ${session.entry} 💵 entry fee._\n\n*Board Autopsy:*\n${boardDisplay}`);
                    return;
                }

                if (session.openedCount === 25 - session.bombs) {
                    const mult = BombTile.getMultiplier(session.bombs, session.openedCount);
                    const payout = Math.floor(session.entry * mult);
                    const boxType = session.level >= 4 ? "mythic" : session.level === 3 ? "premium" : session.level === 2 ? "epic" : "rare";
                    
                    await lvl.addExp(2500, { silent: true });
                    await lvl.addRp(300, { silent: true });
                    await lvl.addUserItems([
                        { amount: payout, id: "money", name: "money", update: "add", icon: "💵" },
                        { amount: 1, id: `mysterybox_${boxType}`, name: `${boxType} mysterybox`, update: "add", icon: "🎁" }
                    ]);

                    const boardDisplay = BombTile.renderBoard(session.board, true, -1);
                    delete dbData.sessions[msg.sender];
                    await global.db.create({ category: "ARCADE.WA", id: "bombtile_sessions", data: dbData });

                    await msg.reply(`*🏆 PERFECT CLEAR JACKPOT! 🏆*\n\n${boardDisplay}\n\n*You cleared the entire board!*\n*Multiplier:* \`${mult.toFixed(2)}x\`\n\n*💰 MASSIVE REWARDS:*\n+ ${payout.toLocaleString()} 💵\n+ 2,500 EXP | + 300 RP\n🎁 + 1 ${boxType} Mysterybox`);
                    return;
                }

                await global.db.create({ category: "ARCADE.WA", id: "bombtile_sessions", data: dbData });
                
                const currentMult = BombTile.getMultiplier(session.bombs, session.openedCount);
                const currentPending = Math.floor(session.entry * currentMult);
                const boardDisplay = BombTile.renderBoard(session.board, false);
                
                const updatedMsg = `*🎰 BOMB TILE [Multiplier: \`${currentMult.toFixed(2)}x\`] 🎰*\n> _💥Bombs : ${session.bombs}_\n\n${boardDisplay}\n\n${BombTile.getMap()}\n\n*💰 Pending: ${currentPending} 💵*\n> Reply with *one or more tile number(s)* to open or type *cashout*, _(e.g.: 1 10 12)_`;
                await msg.reply(updatedMsg);

            } finally {
                global.bombMatchmakingLock = false;
            }
        }
         })
];

