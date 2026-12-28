import { cmd } from "#core/plugins.js";
import {
  CENTRAL_BANK_RULES,
  ECONOMY_RULES,
  HEIST_CONSUMABLES,
  HEIST_TOOLS,
  SHOP_MATERIALS,
  abortHeist,
  buildIntegrityBar,
  buyShopItem,
  catchHeist,
  claimDaily,
  computeToolRepairCost,
  computeToolUpgradeCost,
  defendCentralBankHeist,
  depositCash,
  depositToCentralBank,
  doWork,
  fetchGlobalLeaderboard,
  formatCash,
  formatDurationCompact,
  getActiveHeistsForUser,
  getBankTier,
  getCentralBankSnapshot,
  getEconomySnapshot,
  getRichestLeaderboard,
  getShopCategories,
  getWebXHubUrl,
  openMysteryBox,
  popPendingNotices,
  repairBank,
  repairHeistTool,
  sabotageBank,
  sellShopItem,
  startCentralBankHeist,
  startHeist,
  syncPlayerEconomyToHub,
  transferCash,
  upgradeBank,
  upgradeHeistTool,
  withdrawCash,
  withdrawFromCentralBank,
} from "#core/economy/index.js";
import { formatPlatformBadge } from "#core/arcade/web-ttt-bridge.js";
import {
  b,
  cbReplyParams,
  code,
  displayName,
  esc,
  i,
  mention,
  quote,
  resolveTargets,
  withSummoner,
} from "#tg/utils.js";

const PLATFORM = "TG";

/**
 * Tracks active Telegram `ForceReply` custom-input prompts:
 *   promptMsgId -> { userId, mode: "dep" | "wdr" | "cbdep" | "cbwdr" | "buy", itemId?, createdAt }
 */
const pendingPrompts = new Map();
const PROMPT_TTL_MS = 10 * 60_000;

function registerPrompt(msgId, data) {
  const now = Date.now();
  for (const [k, v] of pendingPrompts.entries()) {
    if (now - v.createdAt > PROMPT_TTL_MS) pendingPrompts.delete(k);
  }
  while (pendingPrompts.size > 300) {
    const first = pendingPrompts.keys().next().value;
    if (first === undefined) break;
    pendingPrompts.delete(first);
  }
  pendingPrompts.set(String(msgId), { ...data, createdAt: now });
}

async function safeEditHtml(telegram, chatId, messageId, text, replyMarkup) {
  try {
    await telegram.editMessageText(chatId, messageId, undefined, text, {
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } catch (err) {
    const desc = err?.response?.description || err?.message || "";
    if (!/not modified|message to edit not found|message can't be edited/i.test(desc)) throw err;
  }
}

async function flushNoticesHtml(userId) {
  const notices = await popPendingNotices(PLATFORM, userId);
  if (!notices.length) return "";
  return quote(`📬 While you were offline:\n${notices.map((n) => `• ${n.text}`).join("\n")}`);
}

function formatAgo(ts) {
  const diff = Math.max(0, Date.now() - (Number(ts) || Date.now()));
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function txIcon(type) {
  const map = {
    deposit: "📥",
    withdraw: "📤",
    pay_out: "💸",
    pay_in: "💰",
    bank_upgrade: "🛡️",
    bank_repair: "🔧",
    shop_buy: "🛒",
    shop_sell: "💱",
    tool_upgrade: "⬆️",
    tool_repair: "🔧",
    daily: "🎁",
    work: "💼",
    box_open: "📦",
    heist_win: "🎭",
    heist_empty: "💀",
    heist_caught: "🚨",
    heist_defended: "🛡️",
    heist_aborted: "🏃",
    heist_refund: "⏳",
    sabotage: "💣",
    sabotaged: "⚠️",
    cb_deposit: "🏛️",
    cb_withdraw: "🏛️",
    cb_heist_fee: "🏛️",
    cb_heist_win: "👑",
    cb_heist_caught: "🚔",
    cb_bounty: "🏅",
    cb_heist_refund: "⏳",
  };
  return map[type] || "•";
}

/* ───────────────────── Clean Interactive Screen Builders ───────────────────── */

async function buildBankDashboardView(ownerId, note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const cbSnap = await getCentralBankSnapshot(PLATFORM, ownerId);
  const { outgoing, incoming } = await getActiveHeistsForUser(PLATFORM, ownerId);
  const noticeBlock = await flushNoticesHtml(ownerId);

  void syncPlayerEconomyToHub(snap).catch(() => {});

  const walletLabel = snap.inDebt
    ? `${code(formatCash(snap.wallet))}  ⚠️ ${b("IN DEBT")}`
    : code(formatCash(snap.wallet));

  const statusTags = [];
  if (snap.bank.breached) statusTags.push("⚠️ BREACHED (-1 Tier)");
  if (snap.bank.shieldLeftMs > 0) statusTags.push(`🛡️ Shield ${formatDurationCompact(snap.bank.shieldLeftMs)}`);

  const lines = [
    `🏦 ${b("Personal Bank & Cash Vault")}`,
    i(`Owner: ${snap.name}`),
    "",
    `💵 ${b("Wallet :")}  ${walletLabel}`,
    `🏛️ ${b("Bank Vault :")}  ${code(`${formatCash(snap.bank.balance)} / ${formatCash(snap.bank.capacity)}`)}`,
    ...(cbSnap.userDeposit?.principal > 0
      ? [`📈 ${b("Central Bank :")}  ${code(formatCash(cbSnap.userDeposit.totalValue))} ${i(`(+${formatCash(cbSnap.userDeposit.accruedInterest)} interest)`)}`]
      : []),
    `💎 ${b("Net Worth :")}  ${code(formatCash(snap.netWorth + (cbSnap.userDeposit?.totalValue || 0)))}`,
    "",
    `🛡️ ${b("Security :")}  ${snap.bank.tierIcon} ${b(`Lv.${snap.bank.level} ${snap.bank.tierName}`)}`,
    `🧱 ${b("Integrity :")}  ${code(buildIntegrityBar(snap.bank.integrity))}`,
    ...(statusTags.length ? [`📌 ${b("Status :")}  ${esc(statusTags.join(" • "))}`] : []),
    ...(incoming.length ? ["", `🚨 ${b(`UNDER ATTACK (${incoming.length})`)} — tap ${b("Heists")} to catch!`] : []),
    ...(outgoing.length ? [`🎭 ${b("Active Heists :")}  ${outgoing.length}/${ECONOMY_RULES.MAX_CONCURRENT_HEISTS} running`] : []),
    "",
    quote("Taxes: 1.5% Deposit • 2.0% Withdraw • Custom amounts supported"),
  ];

  if (noticeBlock) lines.push("", noticeBlock);
  if (note) lines.push("", quote(note));

  const markup = {
    inline_keyboard: [
      [
        { text: "📥 Deposit", callback_data: `ec:${ownerId}:depMenu` },
        { text: "📤 Withdraw", callback_data: `ec:${ownerId}:wdrMenu` },
      ],
      [
        { text: "🛡️ Upgrade Vault", callback_data: `ec:${ownerId}:upgMenu` },
        { text: "🔧 Repair Vault", callback_data: `ec:${ownerId}:repMenu` },
      ],
      [
        { text: "🏛️ Central Bank", callback_data: `ec:${ownerId}:cbHome` },
        { text: `🎭 Heists (${outgoing.length + incoming.length})`, callback_data: `ec:${ownerId}:heists` },
      ],
      [
        { text: `🧰 Heist Kit (${snap.tools.length})`, callback_data: `ec:${ownerId}:kit` },
        { text: "🛍️ Shop", callback_data: `ec:${ownerId}:shop:tools` },
      ],
      [
        { text: snap.daily.claimedToday ? "✅ Daily Claimed" : "🎁 Claim Daily", callback_data: `ec:${ownerId}:daily` },
        { text: "📜 History", callback_data: `ec:${ownerId}:hist` },
      ],
    ],
  };

  return { text: lines.join("\n"), markup };
}

async function buildCentralBankView(ownerId, note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const cb = await getCentralBankSnapshot(PLATFORM, ownerId);
  const dep = cb.userDeposit;

  const lines = [
    `🏛️ ${b("Central Bank & Federal Reserve")}`,
    i("Earn steady interest on savings — or risk an elite Mega-Heist."),
    "",
    `💰 ${b("Federal Reserve :")}  ${code(formatCash(cb.reserve))}`,
    `📈 ${b("Interest Rate :")}  ${code(`${cb.dailyRatePct}% / 24h`)}${cb.ratePenaltyLeftMs > 0 ? i(` (dip ${formatDurationCompact(cb.ratePenaltyLeftMs)})`) : ""}`,
    `🏦 ${b("Total Savers Pool :")}  ${code(formatCash(cb.totalDeposited))}`,
    "",
    `${b("Your Savings Account:")}`,
    `• ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    `• ${b("Principal :")}  ${code(formatCash(dep?.principal || 0))}`,
    `• ${b("Accrued Interest :")}  ${code(`+${formatCash(dep?.accruedInterest || 0)}`)}`,
    ...(dep?.principal > 0
      ? [
          dep.matured
            ? `• ${b("Status :")}  ✅ Matured (${formatDurationCompact(dep.heldMs)} held${dep.cappedAtMaxDays ? " • 14d cap reached" : ""})`
            : `• ${b("Status :")}  ⏳ Matures in ${code(formatDurationCompact(dep.timeUntilMaturedMs))} (6h min hold)`,
        ]
      : []),
  ];

  if (cb.activeHeist) {
    const defs = cb.activeHeist.defenders?.length || 0;
    lines.push(
      "",
      `🚨 ${b("FEDERAL MEGA-HEIST IN PROGRESS!")}`,
      `• ${b("Robber :")}  ${esc(cb.activeHeist.robberName)}  •  ${b("Left :")}  ${code(formatDurationCompact(cb.activeHeist.endsAt - Date.now()))}`,
      `• ${b("Defenders :")}  ${code(`${defs}/${CENTRAL_BANK_RULES.HEIST_COOP_GUARANTEE_COUNT}`)} (3 = instant 100% lockdown)`,
    );
  } else if (cb.lockdownLeftMs > 0) {
    lines.push("", `🛡️ ${b("Federal Lockdown :")}  ${code(formatDurationCompact(cb.lockdownLeftMs))} remaining`);
  }

  lines.push(
    "",
    quote(
      "Savings Rules: 6h min hold • 14-day max yield (+35%) • 5M earning cap • 1% withdrawal fee.\n" +
        "Mega-Heist (/cbrob): Lv.15+, 15k fee, Cracker Lv.2 + Jammer Lv.3 + Drill Lv.3 (≥50%), 4 EMP + 4 Keycard + 3 Bypass, 45m timer.",
    ),
  );

  if (note) lines.push("", quote(note));

  const rows = [
    [
      { text: "📥 Deposit", callback_data: `ec:${ownerId}:cbDepMenu` },
      { text: "📤 Withdraw", callback_data: `ec:${ownerId}:cbWdrMenu` },
    ],
  ];
  if (cb.activeHeist) {
    rows.push([{ text: "🚨 Defend Central Bank!", callback_data: `ec:cbDef` }]);
  }
  rows.push([
    { text: "🔄 Refresh", callback_data: `ec:${ownerId}:cbHome` },
    { text: "⬅️ Personal Bank", callback_data: `ec:${ownerId}:home` },
  ]);

  return { text: lines.join("\n"), markup: { inline_keyboard: rows } };
}

async function buildCentralTransferPicker(ownerId, direction = "cbdep", note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const cb = await getCentralBankSnapshot(PLATFORM, ownerId);
  const isDep = direction === "cbdep";
  const lines = [
    `${isDep ? "📥" : "📤"} ${b(isDep ? "Central Bank — Deposit" : "Central Bank — Withdraw")}`,
    "",
    `💵 ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    `🏛️ ${b("Central Principal :")}  ${code(formatCash(cb.userDeposit?.principal || 0))}`,
    `📈 ${b("Accrued Interest :")}  ${code(`+${formatCash(cb.userDeposit?.accruedInterest || 0)}`)}`,
    "",
    quote(
      isDep
        ? "Earns 2.5%/24h after a 6h minimum hold (up to 14 days). Principal is 100% insured."
        : "1.0% handling fee on principal. Full accrued interest unlocks after 6h hold.",
    ),
  ];
  if (note) lines.push("", quote(note));

  const markup = {
    inline_keyboard: [
      [
        { text: "25%", callback_data: `ec:${ownerId}:${direction}:25%` },
        { text: "50%", callback_data: `ec:${ownerId}:${direction}:50%` },
        { text: "75%", callback_data: `ec:${ownerId}:${direction}:75%` },
        { text: "All", callback_data: `ec:${ownerId}:${direction}:all` },
      ],
      [{ text: "✏️ Custom Amount", callback_data: `ec:${ownerId}:ask:${direction}` }],
      [{ text: "⬅️ Back to Central Bank", callback_data: `ec:${ownerId}:cbHome` }],
    ],
  };
  return { text: lines.join("\n"), markup };
}

async function buildTransferPickerView(ownerId, direction = "dep", note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const isDep = direction === "dep";
  const taxPct = isDep ? "1.5%" : "2.0%";
  const lines = [
    `${isDep ? "📥" : "📤"} ${b(isDep ? "Deposit to Personal Bank" : "Withdraw to Wallet")}`,
    "",
    `💵 ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    `🏦 ${b("Bank Vault :")}  ${code(`${formatCash(snap.bank.balance)} / ${formatCash(snap.bank.capacity)}`)}`,
    `🧾 ${b("Transfer Tax :")}  ${code(taxPct)}`,
    "",
    quote(`Tap a quick preset, tap Custom Amount, or run /${isDep ? "dep" : "with"} <amount>.`),
  ];
  if (note) lines.push("", quote(note));

  const act = isDep ? "dep" : "wdr";
  const markup = {
    inline_keyboard: [
      [
        { text: "25%", callback_data: `ec:${ownerId}:${act}:25%` },
        { text: "50%", callback_data: `ec:${ownerId}:${act}:50%` },
        { text: "75%", callback_data: `ec:${ownerId}:${act}:75%` },
        { text: "Max", callback_data: `ec:${ownerId}:${act}:all` },
      ],
      [{ text: "✏️ Custom Amount", callback_data: `ec:${ownerId}:ask:${act}` }],
      [{ text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` }],
    ],
  };

  return { text: lines.join("\n"), markup };
}

async function buildUpgradeView(ownerId, note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  if (!snap.nextTier) {
    return {
      text: `👑 ${b("Max Security Reached!")}\n\nYour ${snap.bank.tierIcon} ${b(snap.bank.tierName)} is at max Lv.${snap.bank.level} (${code(formatCash(snap.bank.capacity))}).${note ? `\n\n${quote(note)}` : ""}`,
      markup: { inline_keyboard: [[{ text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` }]] },
    };
  }

  const nt = snap.nextTier;
  const matRows = Object.entries(nt.upgrade.materials).map(([matId, req]) => {
    const meta = SHOP_MATERIALS[matId];
    const owned = snap.materials[matId] || 0;
    return `${owned >= req ? "✅" : "❌"} ${meta.icon} ${meta.name}: ${owned}/${req}`;
  });

  const lines = [
    `🛡️ ${b(`Vault Upgrade → Lv.${nt.level} ${nt.icon} ${nt.name}`)}`,
    "",
    `• ${b("New Capacity :")}  ${code(formatCash(nt.capacity))}`,
    `• ${b("Base Heist Window :")}  ${code(formatDurationCompact(nt.baseDurationMs))}`,
    `• ${b("Max Loot Exposure :")}  ${code(`${Math.round(nt.maxLootPct * 100)}%`)}`,
    `• ${b("Level Req :")}  ${code(`Lv.${nt.minUserLevel}`)} ${i(`(You: Lv.${snap.userLevel})`)}`,
    `• ${b("Your Wallet :")}  ${code(formatCash(snap.wallet))}`,
    "",
    `${b("Path A — Cash + Materials")} ${i("(~20% cheaper)")}`,
    quote(`💵 ${formatCash(nt.upgrade.materialsCash)}\n${matRows.join("\n")}`),
    "",
    `${b("Path B — Pure Cash Buyout")} ${i("(no materials needed)")}`,
    quote(`💵 ${formatCash(nt.upgrade.pureCash)}`),
  ];
  if (note) lines.push("", quote(note));

  const markup = {
    inline_keyboard: [
      [
        { text: "⛏️ Cash + Materials", callback_data: `ec:${ownerId}:upg:materials` },
        { text: "💵 Pure Cash", callback_data: `ec:${ownerId}:upg:cash` },
      ],
      [
        { text: "⛏️ Buy Materials", callback_data: `ec:${ownerId}:shop:materials` },
        { text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` },
      ],
    ],
  };

  return { text: lines.join("\n"), markup };
}

async function buildRepairView(ownerId, note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const rq = snap.repairQuote;
  const lines = [
    `🔧 ${b("Bank Vault Repair")}`,
    "",
    `• ${b("Vault :")}  ${snap.bank.tierIcon} Lv.${snap.bank.level} ${esc(snap.bank.tierName)}`,
    `• ${b("Integrity :")}  ${code(buildIntegrityBar(snap.bank.integrity))}`,
    `• ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    "",
    rq.missing <= 0
      ? quote("✅ Your vault is already at 100% integrity!")
      : quote(`Repair Cost: ${formatCash(rq.finalCost)}${rq.discounted ? " (25% Hammer/Wrench discount applied!)" : ""}`),
  ];
  if (note) lines.push("", quote(note));

  const rows = [];
  if (rq.missing > 0) {
    rows.push([{ text: `🔧 Repair Now (${formatCash(rq.finalCost)})`, callback_data: `ec:${ownerId}:repDo` }]);
  }
  rows.push([{ text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` }]);
  return { text: lines.join("\n"), markup: { inline_keyboard: rows } };
}

async function buildHeistsView(ownerId, note = "") {
  const { outgoing, incoming } = await getActiveHeistsForUser(PLATFORM, ownerId);
  const noticeBlock = await flushNoticesHtml(ownerId);
  const now = Date.now();
  const lines = [`🎭 ${b("Active Bank Heists")}`, ""];

  if (incoming.length > 0) {
    lines.push(`🚨 ${b("INCOMING ATTACKS ON YOUR VAULT")}`);
    for (const h of incoming) {
      lines.push(
        quote(`ID: ${h.heistId}\nRobber: ${h.robberName} • Time Left: ${formatDurationCompact(h.endsAt - now)}`),
      );
    }
    lines.push("");
  }

  if (outgoing.length > 0) {
    lines.push(`🎯 ${b(`YOUR OUTGOING HEISTS (${outgoing.length}/${ECONOMY_RULES.MAX_CONCURRENT_HEISTS})`)}`);
    for (const h of outgoing) {
      lines.push(
        quote(`ID: ${h.heistId}\nTarget: ${h.targetName} (Lv.${h.bankLevel}) • Time Left: ${formatDurationCompact(h.endsAt - now)}`),
      );
    }
    lines.push("");
  }

  if (incoming.length === 0 && outgoing.length === 0) {
    lines.push(quote("No active heists right now.\nUse /rob @user to raid a player, or /cbank for the Federal Mega-Heist!"));
  }
  if (noticeBlock) lines.push("", noticeBlock);
  if (note) lines.push("", quote(note));

  const rows = [];
  for (const h of incoming.slice(0, 3)) {
    rows.push([{ text: `🚨 Catch ${h.robberName} (${h.heistId})`, callback_data: `ec:catch:${h.heistId}` }]);
  }
  for (const h of outgoing.slice(0, 3)) {
    rows.push([{ text: `🏃 Abort ${h.targetName} (${h.heistId})`, callback_data: `ec:${ownerId}:abAsk:${h.heistId}` }]);
  }
  rows.push([
    { text: "🔄 Refresh", callback_data: `ec:${ownerId}:heists` },
    { text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` },
  ]);

  return { text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

async function buildHeistKitView(ownerId, note = "") {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const lines = [
    `🧰 ${b("Heist Kit & Loadout")}`,
    `💵 ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    "",
    `${b("Durable Tools")}`,
  ];

  const rows = [];
  if (snap.tools.length === 0) {
    lines.push(quote("No tools owned yet. Grab a Lockpick Set in /shop tools!"));
  } else {
    snap.tools.forEach((t, idx) => {
      const def = HEIST_TOOLS[t.id];
      const status = t.busyHeistId
        ? `🔒 Locked (${t.busyHeistId})`
        : t.durability <= 0
          ? "❌ BROKEN"
          : `🟢 ${t.durability}%`;
      lines.push(`${idx + 1}. ${def.icon} ${b(def.name)}  ${code(`Lv.${t.level}`)}  •  ${status}`);
      if (!t.busyHeistId) {
        const upCost = computeToolUpgradeCost(t.id, t.level);
        const repCost = computeToolRepairCost(t.id, t.durability);
        const btnRow = [];
        if (upCost) {
          btnRow.push({
            text: `⬆️ #${idx + 1} Lv.${t.level + 1} (${formatCash(upCost)})`,
            callback_data: `ec:${ownerId}:tup:${t.uid}`,
          });
        }
        if (repCost > 0) {
          btnRow.push({
            text: `🔧 #${idx + 1} Fix (${formatCash(repCost)})`,
            callback_data: `ec:${ownerId}:trep:${t.uid}`,
          });
        }
        if (btnRow.length > 0 && rows.length < 6) rows.push(btnRow);
      }
    });
  }

  const consLines = Object.entries(HEIST_CONSUMABLES).map(
    ([id, meta]) => `${meta.icon} ${meta.name}: ×${snap.consumables[id] || 0}`,
  );
  lines.push("", `${b("Consumable Gear")}`, quote(consLines.join("\n")));

  if (note) lines.push("", quote(note));

  rows.push([
    { text: "🛍️ Buy Tools/Gear", callback_data: `ec:${ownerId}:shop:tools` },
    { text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` },
  ]);

  return { text: lines.join("\n"), markup: { inline_keyboard: rows } };
}

/**
 * Clean, spacious Telegram HTML Shop View — each item clearly separated
 * with a bold header + price/owned pill + frosted blockquote description.
 */
async function buildShopView(ownerId, tabKey = "tools", note = "") {
  const cats = getShopCategories();
  const cat = cats[tabKey] || cats.tools;
  const snap = await getEconomySnapshot(PLATFORM, ownerId);

  const lines = [
    `🛍️ ${b("Economy Shop")}  •  ${cat.icon} ${b(cat.title)}`,
    `💵 ${b("Wallet :")}  ${code(formatCash(snap.wallet))}`,
    "",
  ];

  const rows = [];
  for (const it of cat.items) {
    const owned =
      it.kind === "tool"
        ? snap.tools.filter((t) => t.id === it.id).length
        : it.kind === "consumable"
          ? snap.consumables[it.id] || 0
          : it.kind === "material"
            ? snap.materials[it.id] || 0
            : snap.boxes[it.id] || 0;
    const capNote = it.kind === "tool" ? `/${ECONOMY_RULES.MAX_COPIES_PER_TOOL}` : "";

    lines.push(
      `${it.icon} ${b(it.name)}  —  ${code(formatCash(it.price))}  ${i(`(Owned: ${owned}${capNote})`)}`,
      quote(it.desc),
      "",
    );

    if (it.kind === "tool") {
      rows.push([{ text: `Buy ${it.icon} ${it.name} • ${formatCash(it.price)}`, callback_data: `ec:${ownerId}:buy:${it.id}:1:${cat.key}` }]);
    } else {
      rows.push([
        { text: `${it.icon} ${it.name} ×1`, callback_data: `ec:${ownerId}:buy:${it.id}:1:${cat.key}` },
        { text: "×5", callback_data: `ec:${ownerId}:buy:${it.id}:5:${cat.key}` },
        { text: "✏️ Qty", callback_data: `ec:${ownerId}:askBuy:${it.id}:${cat.key}` },
      ]);
    }
  }

  if (note) lines.push(quote(note));

  rows.push([
    { text: tabKey === "tools" ? "• Tools •" : "🧰 Tools", callback_data: `ec:${ownerId}:shop:tools` },
    { text: tabKey === "consumables" ? "• Gear •" : "💣 Gear", callback_data: `ec:${ownerId}:shop:consumables` },
    { text: tabKey === "materials" ? "• Materials •" : "⛏️ Materials", callback_data: `ec:${ownerId}:shop:materials` },
    { text: tabKey === "boxes" ? "• Boxes •" : "🎁 Boxes", callback_data: `ec:${ownerId}:shop:boxes` },
  ]);
  rows.push([{ text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` }]);

  return { text: lines.join("\n").trim(), markup: { inline_keyboard: rows } };
}

async function buildHistoryView(ownerId) {
  const snap = await getEconomySnapshot(PLATFORM, ownerId);
  const noticeBlock = await flushNoticesHtml(ownerId);
  const lines = [
    `📜 ${b("Cash & Heist Ledger")}`,
    `💵 ${b("Wallet :")}  ${code(formatCash(snap.wallet))}   •   🏦 ${b("Bank :")}  ${code(formatCash(snap.bank.balance))}`,
    "",
  ];

  if (!snap.history.length) {
    lines.push(quote("No transactions recorded yet."));
  } else {
    const entries = snap.history.slice(0, 10).map((h) => {
      const sign = h.delta > 0 ? "+" : "";
      const deltaStr = h.delta !== 0 ? `${sign}${formatCash(h.delta)}` : "0 💵";
      return `${txIcon(h.type)} ${b(deltaStr)}  •  ${code(h.txId)}  ${i(`(${formatAgo(h.at)})`)}\n   ${i(h.note)}`;
    });
    lines.push(entries.join("\n\n"));
  }
  if (noticeBlock) lines.push("", noticeBlock);

  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔄 Refresh", callback_data: `ec:${ownerId}:hist` },
          { text: "⬅️ Back to Bank", callback_data: `ec:${ownerId}:home` },
        ],
      ],
    },
  };
}

function buildHeistAlertHtml(heist) {
  const tier = getBankTier(heist.bankLevel);
  return [
    `🚨 ${b("BANK HEIST IN PROGRESS!")} 🚨`,
    "",
    `• ${b("Robber :")}  ${mention(heist.robberId, heist.robberName)}`,
    `• ${b("Target Vault :")}  ${mention(heist.targetId, heist.targetName)} (${tier.icon} Lv.${heist.bankLevel} ${esc(tier.name)})`,
    `• ${b("Time Remaining :")}  ${code(formatDurationCompact(heist.endsAt - Date.now()))}`,
    `• ${b("Heist ID :")}  ${code(heist.heistId)}`,
    "",
    quote("Vault owner catches with 100% guarantee! Group members get 1 citizen-arrest try (35%)."),
  ].join("\n");
}

async function buildLeaderboardView(ownerId, tab = "global") {
  const activeTab = ["global", "ttt", "local"].includes(tab) ? tab : "global";
  const medals = ["🥇", "🥈", "🥉"];
  let text = "";

  if (activeTab === "local") {
    const board = await getRichestLeaderboard(PLATFORM, 10);
    const rows = board.length
      ? board.map((u, idx) => `${medals[idx] || `${idx + 1}.`} ${b(u.name)} — ${code(formatCash(u.netWorth))} ${i(`(Vault Lv.${u.bankLevel})`)}`)
      : [i("No local players on the leaderboard yet.")];
    text = `🏆 ${b("Local Richest Players")}\n\n${rows.join("\n")}`;
  } else {
    const mode = activeTab === "ttt" ? "ttt" : "networth";
    const res = await fetchGlobalLeaderboard({ type: mode, limit: 10 });
    if (!res.ok || !Array.isArray(res.data?.entries)) {
      const local = await getRichestLeaderboard(PLATFORM, 10);
      const rows = local.length
        ? local.map((u, idx) => `${medals[idx] || `${idx + 1}.`} ${b(u.name)} — ${code(formatCash(u.netWorth))}`)
        : [i("No local entries yet.")];
      text =
        `🌍 ${b("Global Leaderboard")} ${i("(Local Fallback)")}\n\n` +
        rows.join("\n") +
        `\n\n${quote(`WebX Hub offline (${res.error || "unreachable"}). Showing local rankings.`)}`;
    } else {
      const entries = res.data.entries;
      const rows = entries.length
        ? entries.map((e, idx) => {
            const badge = formatPlatformBadge(e.platform);
            const stat =
              mode === "ttt"
                ? `${code(`${e.elo ?? 1000} ELO`)} ${i(`(${e.wins || 0}W/${e.losses || 0}L)`)}`
                : `${code(formatCash(e.netWorth || 0))} ${i(`(Lv.${e.bankLevel || 1})`)}`;
            return `${medals[idx] || `${idx + 1}.`} ${badge} ${b(e.name || e.playerKey)} — ${stat}`;
          })
        : [i(mode === "ttt" ? "No global Tic-Tac-Toe matches yet. Play /ttt to claim #1!" : "No global vaults synced yet. Run /bank to appear here!")];
      text =
        `🌍 ${b(mode === "ttt" ? "Global Tic-Tac-Toe ELO" : "Global Richest Vaults")}\n\n` +
        rows.join("\n") +
        `\n\n${quote(`Live Web Leaderboard: ${getWebXHubUrl()}/games/`)}`;
    }
  }

  const markup = {
    inline_keyboard: [[
      { text: activeTab === "global" ? "• Global •" : "🌍 Global", callback_data: `ec:${ownerId}:lb:global` },
      { text: activeTab === "ttt" ? "• TTT •" : "🧮 TTT", callback_data: `ec:${ownerId}:lb:ttt` },
      { text: activeTab === "local" ? "• Local •" : "🏠 Local", callback_data: `ec:${ownerId}:lb:local` },
    ]],
  };
  return { text, markup };
}

/* ───────────────────── Commands ───────────────────── */

export default [
  cmd(
    {
      name: "bank",
      alias: ["bal", "balance", "wallet", "vault"],
      category: "economy",
      platform: PLATFORM,
      react: "🏦",
      desc: "View your Wallet cash, Bank Vault, security level, integrity, and controls.",
    },
    async (_bot, msg, { args }) => {
      const targets = await resolveTargets(msg, args);
      const targetId = targets[0]?.id || msg.sender;
      if (targetId !== msg.sender) {
        const snap = await getEconomySnapshot(PLATFORM, targetId);
        const text = [
          `🏦 ${b(`${snap.name} — Cash & Vault`)}`,
          "",
          `• ${b("Wallet :")}  ${code(formatCash(snap.wallet))}${snap.inDebt ? " ⚠️ DEBT" : ""}`,
          `• ${b("Vault Security :")}  ${snap.bank.tierIcon} Lv.${snap.bank.level} ${esc(snap.bank.tierName)}`,
          `• ${b("Vault Integrity :")}  ${code(buildIntegrityBar(snap.bank.integrity))}`,
          ...(snap.bank.shieldLeftMs > 0 ? [`• ${b("Shield :")}  ${code(formatDurationCompact(snap.bank.shieldLeftMs))}`] : []),
          "",
          quote("Bank balance is private — only security level & integrity are public."),
        ].join("\n");
        return { executed: true, metadata: await msg.html(text) };
      }

      const view = await buildBankDashboardView(msg.sender);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "cbank",
      alias: ["centralbank", "cb"],
      category: "economy",
      platform: PLATFORM,
      react: "🏛️",
      desc: "Open the Central Bank to earn 2.5%/24h interest or monitor the Federal Reserve.",
    },
    async (_bot, msg) => {
      const view = await buildCentralBankView(msg.sender);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "cbdep",
      alias: ["cbdeposit"],
      category: "economy",
      platform: PLATFORM,
      react: "🏛️",
      usage: "<amount|50%|all>",
      desc: "Deposit Wallet cash into the Central Bank to earn 2.5%/24h interest.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        const view = await buildCentralTransferPicker(msg.sender, "cbdep");
        return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
      }
      const res = await depositToCentralBank(PLATFORM, msg.sender, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Central Deposit Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `🏛️ ${b("Deposited to Central Bank!")}  ${code(res.txId)}\n\n` +
            `• ${b("Deposited :")}  ${code(formatCash(res.amount))}\n` +
            `• ${b("Total Principal :")}  ${code(formatCash(res.centralDeposit.principal))}\n` +
            `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}\n\n` +
            quote("Interest (2.5%/24h) unlocks after a 6-hour hold (capped at 14 days)."),
        ),
      };
    },
  ),

  cmd(
    {
      name: "cbwith",
      alias: ["cbwithdraw"],
      category: "economy",
      platform: PLATFORM,
      react: "🏛️",
      usage: "<amount|all>",
      desc: "Withdraw principal + accrued interest from the Central Bank to Wallet.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        const view = await buildCentralTransferPicker(msg.sender, "cbwdr");
        return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
      }
      const res = await withdrawFromCentralBank(PLATFORM, msg.sender, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Central Withdrawal Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `🏛️ ${b("Withdrawn from Central Bank!")}  ${code(res.txId)}\n\n` +
            `• ${b("Principal Pulled :")}  ${code(formatCash(res.principalPulled))}\n` +
            `• ${b("Interest Earned :")}  +${code(formatCash(res.interestEarned))}${!res.matured ? i(" (early <6h)") : ""}\n` +
            `• ${b("Fee (1.0%) :")}  -${code(formatCash(res.fee))}\n` +
            `• ${b("Net Credited :")}  +${code(formatCash(res.netPayout))}` +
            (res.debtPaid > 0 ? `\n• ${b("Debt Paid Off :")}  ${code(formatCash(res.debtPaid))}` : "") +
            `\n\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}\n• ${b("Remaining Principal :")}  ${code(formatCash(res.remainingPrincipal))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "cbrob",
      alias: ["cbheist"],
      category: "economy",
      platform: PLATFORM,
      react: "👑",
      desc: "Launch an elite 45-minute Mega-Heist on the Central Bank Federal Reserve (Lv.15+).",
    },
    async (_bot, msg) => {
      const res = await startCentralBankHeist({
        platform: PLATFORM,
        robberId: msg.sender,
        robberName: msg.pushName,
        chatId: msg.chat,
      });
      if (!res.ok) {
        return { executed: false, metadata: await msg.html(`🔒 ${b("Central Bank Mega-Heist Denied")}\n\n${quote(res.reason)}`) };
      }
      const h = res.heist;
      const html = [
        `🚨🏛️ ${b("FEDERAL MEGA-HEIST IN PROGRESS!")} 🏛️🚨`,
        "",
        `• ${b("Mastermind :")}  ${mention(h.robberId, h.robberName)}`,
        `• ${b("Treasury At Risk :")}  ${code(formatCash(res.reserve))} ${i("(savers 100% insured)")}`,
        `• ${b("Breach Window :")}  ${code(formatDurationCompact(h.endsAt - Date.now()))}`,
        `• ${b("Heist ID :")}  ${code(h.heistId)}`,
        "",
        quote("Any player can tap Defend (45% arrest chance). 3 cooperating defenders trigger instant 100% Federal Lockdown and split a 15,000 💵 bounty!"),
      ].join("\n");
      return {
        executed: true,
        metadata: await msg.reply(html, {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "🚨 Defend Central Bank!", callback_data: "ec:cbDef" }]] },
        }),
      };
    },
  ),

  cmd(
    {
      name: "cbdefend",
      alias: ["cbcatch"],
      category: "economy",
      platform: PLATFORM,
      react: "🚔",
      desc: "Defend the Central Bank against an active Mega-Heist for a Federal Bounty.",
    },
    async (_bot, msg) => {
      const res = await defendCentralBankHeist({
        platform: PLATFORM,
        defenderId: msg.sender,
        defenderName: msg.pushName,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(`${res.defenseJoined ? "" : "❌ "}${esc(res.reason)}`) };
      const lines = [
        `🚔 ${b("CENTRAL BANK MEGA-HEIST STOPPED!")} 🚔`,
        "",
        `• ${b("Method :")}  ${res.coopLockdown ? "🛡️ 3-Defender Federal Lockdown" : "🎯 Solo Arrest"}`,
        `• ${b("Mastermind :")}  ${mention(res.heist.robberId, res.heist.robberName)}`,
        `• ${b("Federal Fine :")}  ${code(formatCash(res.fineApplied))}${res.robberInDebt ? " (⚠️ Debt)" : ""}`,
        `• ${b("Heroes :")}  ${esc(res.defenders.map((d) => d.name).join(", "))}`,
        `• ${b("Reward Each :")}  +${code(formatCash(res.bountyPerDefender))} • +300 EXP • +150 RP`,
      ];
      return { executed: true, metadata: await msg.html(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "deposit",
      alias: ["dep"],
      category: "economy",
      platform: PLATFORM,
      react: "📥",
      usage: "<amount|25%|50%|all>",
      desc: "Transfer desired cash from Wallet to Personal Bank Vault (1.5% tax).",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        const view = await buildTransferPickerView(msg.sender, "dep");
        return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
      }
      const res = await depositCash(PLATFORM, msg.sender, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Deposit Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `📥 ${b("Deposited to Bank!")}  ${code(res.txId)}\n\n` +
            `• ${b("Sent :")}  ${code(formatCash(res.gross))}\n` +
            `• ${b("Tax (1.5%) :")}  -${code(formatCash(res.tax))}\n` +
            `• ${b("Credited :")}  +${code(formatCash(res.net))}\n\n` +
            quote(`Wallet: ${formatCash(res.wallet)}  •  Bank: ${formatCash(res.bank.balance)} / ${formatCash(res.tier.capacity)}`),
        ),
      };
    },
  ),

  cmd(
    {
      name: "withdraw",
      alias: ["with", "wd"],
      category: "economy",
      platform: PLATFORM,
      react: "📤",
      usage: "<amount|25%|50%|all>",
      desc: "Transfer desired cash from Personal Bank Vault to Wallet (2.0% tax).",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        const view = await buildTransferPickerView(msg.sender, "wdr");
        return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
      }
      const res = await withdrawCash(PLATFORM, msg.sender, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Withdrawal Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `📤 ${b("Withdrawn to Wallet!")}  ${code(res.txId)}\n\n` +
            `• ${b("Pulled :")}  ${code(formatCash(res.gross))}\n` +
            `• ${b("Tax (2.0%) :")}  -${code(formatCash(res.tax))}\n` +
            `• ${b("Received :")}  +${code(formatCash(res.net))}` +
            (res.debtPaid > 0 ? `\n• ${b("Debt Paid Off :")}  ${code(formatCash(res.debtPaid))}` : "") +
            `\n\n${quote(`Wallet: ${formatCash(res.wallet)}  •  Bank: ${formatCash(res.bank.balance)} / ${formatCash(res.tier.capacity)}`)}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "bankupgrade",
      alias: ["upbank", "secupgrade"],
      category: "economy",
      platform: PLATFORM,
      react: "🛡️",
      usage: "[--materials|--cash]",
      desc: "Upgrade your Bank Vault security & capacity using Cash + Materials or Pure Cash.",
    },
    async (_bot, msg, { args }) => {
      const modeArg = String(args[0] || "").toLowerCase().replace(/^--/, "");
      if (modeArg === "materials" || modeArg === "mat" || modeArg === "cash" || modeArg === "pure") {
        const mode = modeArg === "cash" || modeArg === "pure" ? "cash" : "materials";
        const res = await upgradeBank(PLATFORM, msg.sender, mode);
        if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Upgrade Blocked")}\n\n${quote(res.reason)}`) };
        return {
          executed: true,
          metadata: await msg.html(
            `🎉 ${b(`Vault Upgraded → Lv.${res.tier.level} ${res.tier.icon} ${res.tier.name}!`)}\n\n` +
              `• ${b("Cost :")}  ${code(formatCash(res.cashCost))} ${i(`(${mode === "cash" ? "Pure Cash" : "Cash + Materials"})`)}\n` +
              `• ${b("New Capacity :")}  ${code(formatCash(res.tier.capacity))}\n` +
              `• ${b("Base Heist Time :")}  ${code(formatDurationCompact(res.tier.baseDurationMs))}\n` +
              `• ${b("Integrity :")}  ${code("100%")}`,
          ),
        };
      }
      const view = await buildUpgradeView(msg.sender);
      return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "bankrepair",
      alias: ["repbank", "fixbank"],
      category: "economy",
      platform: PLATFORM,
      react: "🔧",
      desc: "Restore damaged Bank Vault integrity back to 100%.",
    },
    async (_bot, msg, { args }) => {
      if (args[0] && /^(now|confirm|yes)$/i.test(args[0])) {
        const res = await repairBank(PLATFORM, msg.sender);
        if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Repair Failed")}\n\n${quote(res.reason)}`) };
        return {
          executed: true,
          metadata: await msg.html(
            `🔧 ${b("Vault Repaired!")}  ${code(res.txId)}\n\n` +
              `• ${b("Restored :")}  +${res.restoredPct}% → ${code("100%")}\n` +
              `• ${b("Cost :")}  ${code(formatCash(res.cost))}${res.discounted ? i(" (25% tool discount)") : ""}\n` +
              `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
          ),
        };
      }
      const view = await buildRepairView(msg.sender);
      return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "bankhistory",
      alias: ["bhistory", "txlog"],
      category: "economy",
      platform: PLATFORM,
      react: "📜",
      desc: "View your crash-proof cash, bank & heist transaction ledger.",
    },
    async (_bot, msg) => {
      const view = await buildHistoryView(msg.sender);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "rob",
      alias: ["heist", "robbery"],
      category: "economy",
      platform: PLATFORM,
      react: "🎭",
      usage: "@user | reply",
      desc: "Launch a timed Bank Heist on another player's vault (supports up to 3 concurrent heists with spare gear).",
    },
    async (_bot, msg, { args }) => {
      const targets = await resolveTargets(msg, args);
      const target = targets[0];
      if (!target?.id) {
        return { executed: false, metadata: await msg.html(`❗ ${b("Pick a Target")}\n\n${quote("Tag or reply to a player: /rob @user")}`) };
      }

      const res = await startHeist({
        platform: PLATFORM,
        robberId: msg.sender,
        robberName: msg.pushName,
        targetId: target.id,
        targetName: target.name,
        chatId: msg.chat,
      });

      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Heist Blocked")}\n\n${quote(res.reason)}`) };

      const alertHtml = buildHeistAlertHtml(res.heist);
      return {
        executed: true,
        metadata: await msg.reply(alertHtml, {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "🚨 Catch Robber!", callback_data: `ec:catch:${res.heist.heistId}` }]] },
        }),
      };
    },
  ),

  cmd(
    {
      name: "catch",
      alias: ["defend", "stoprob", "bust"],
      category: "economy",
      platform: PLATFORM,
      react: "🚨",
      usage: "[heistId]",
      desc: "Catch an active robber hitting your bank (100% guaranteed for vault owner; 35% for bystanders).",
    },
    async (_bot, msg, { args }) => {
      const res = await catchHeist({
        platform: PLATFORM,
        catcherId: msg.sender,
        catcherName: msg.pushName,
        heistId: args[0]?.trim().toUpperCase() || null,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(`${res.bystanderMissed ? "" : "❌ "}${esc(res.reason)}`) };

      const { heist, outcome } = res;
      const lines = [
        `🚨 ${b("ROBBER CAUGHT RED-HANDED!")} 🚨`,
        "",
        `• ${b("Caught By :")}  ${mention(outcome.catcherId, outcome.catcherName)}`,
        `• ${b("Robber :")}  ${mention(heist.robberId, heist.robberName)}`,
        `• ${b("Fine Applied :")}  ${code(formatCash(outcome.fineApplied))}${outcome.robberInDebt ? " ⚠️ (Debt)" : ""}`,
        `• ${b("Owner Bounty :")}  +${code(formatCash(outcome.victimPayout))} ${i("(+120 EXP • +60 RP)")}`,
        ...(outcome.bystanderReward > 0 ? [`• ${b("Hero Tip :")}  +${code(formatCash(outcome.bystanderReward))}`] : []),
      ];
      return { executed: true, metadata: await msg.html(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "abort",
      alias: ["cancelrob", "abortheist"],
      category: "economy",
      platform: PLATFORM,
      react: "🏃",
      usage: "[heistId]",
      desc: "Immediately cancel your active heist (5% bailout fee, light tool wear, 0% damage to target bank).",
    },
    async (_bot, msg, { args }) => {
      const res = await abortHeist({
        platform: PLATFORM,
        robberId: msg.sender,
        heistId: args[0]?.trim().toUpperCase() || null,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Cannot Abort")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `🏃 ${b("Heist Aborted!")}  ${code(res.heist.heistId)}\n\n` +
            `• ${b("Target :")}  ${esc(res.heist.targetName)} ${i("(0% vault damage)")}\n` +
            `• ${b("Bailout Fee :")}  -${code(formatCash(res.outcome.bailoutFee))}\n` +
            `• ${b("Wallet :")}  ${code(formatCash(res.outcome.robberWallet))}\n\n` +
            quote("Consumables forfeited • Locked tools released with light wear."),
        ),
      };
    },
  ),

  cmd(
    {
      name: "sabotage",
      alias: ["weaken"],
      category: "economy",
      platform: PLATFORM,
      react: "💣",
      usage: "@user | reply",
      desc: "Spend 1× EMP Charge or 2× Smoke Bomb to weaken another player's Bank Integrity.",
    },
    async (_bot, msg, { args }) => {
      const targets = await resolveTargets(msg, args);
      const target = targets[0];
      if (!target?.id) return { executed: false, metadata: await msg.html(`❗ ${b("Pick a Target")}\n\n${quote("Tag or reply to a player to sabotage their vault.")}`) };

      const res = await sabotageBank({
        platform: PLATFORM,
        attackerId: msg.sender,
        attackerName: msg.pushName,
        targetId: target.id,
        targetName: target.name,
        chatId: msg.chat,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Sabotage Failed")}\n\n${quote(res.reason)}`) };

      const d = res.details;
      return {
        executed: true,
        metadata: await msg.html(
          `💣 ${b("VAULT SABOTAGED!")}\n\n` +
            `• ${b("Attacker :")}  ${mention(d.attackerId, d.attackerName)}\n` +
            `• ${b("Target :")}  ${mention(d.targetId, d.targetName)}\n` +
            `• ${b("Used :")}  ${esc(d.usedItem)}\n` +
            `• ${b("Integrity :")}  -${d.damage}% → ${code(buildIntegrityBar(d.integrity))}` +
            (d.breached ? `\n\n${quote("⚠️ VAULT BREACHED! Defends 1 security level weaker until repaired.")}` : ""),
        ),
      };
    },
  ),

  cmd(
    {
      name: "heists",
      alias: ["activeheists"],
      category: "economy",
      platform: PLATFORM,
      react: "🕵️",
      desc: "View active incoming & outgoing heists with live timers and Catch/Abort buttons.",
    },
    async (_bot, msg) => {
      const view = await buildHeistsView(msg.sender);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "heistkit",
      alias: ["gear", "tools"],
      category: "economy",
      platform: PLATFORM,
      react: "🧰",
      usage: "[upgrade|repair <num|tool>]",
      desc: "Inspect, upgrade, and repair your heist tools & consumables.",
    },
    async (_bot, msg, { args }) => {
      const sub = String(args[0] || "").toLowerCase();
      if ((sub === "upgrade" || sub === "up") && args[1]) {
        const res = await upgradeHeistTool(PLATFORM, msg.sender, args[1]);
        if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Upgrade Failed")}\n\n${quote(res.reason)}`) };
        return {
          executed: true,
          metadata: await msg.html(
            `⬆️ ${b(`${res.def.icon} ${res.def.name} → Lv.${res.tool.level}!`)}\n\n` +
              `• ${b("Cost :")}  ${code(formatCash(res.cost))}\n` +
              `• ${b("Durability :")}  ${code("100%")}\n` +
              `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
          ),
        };
      }
      if ((sub === "repair" || sub === "fix") && args[1]) {
        const res = await repairHeistTool(PLATFORM, msg.sender, args[1]);
        if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Repair Failed")}\n\n${quote(res.reason)}`) };
        return {
          executed: true,
          metadata: await msg.html(
            `🔧 ${b(`${res.def.icon} ${res.def.name} Repaired!`)}  ${code(res.txId)}\n\n` +
              `• ${b("Restored :")}  +${res.restored}% → ${code("100%")}\n` +
              `• ${b("Cost :")}  ${code(formatCash(res.cost))}\n` +
              `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
          ),
        };
      }
      const view = await buildHeistKitView(msg.sender);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "shop",
      alias: ["market"],
      category: "economy",
      platform: PLATFORM,
      react: "🛍️",
      usage: "[tools|gear|materials|boxes]",
      desc: "Browse & buy Heist Tools, Gear, Vault Materials, and Mystery Boxes.",
    },
    async (_bot, msg, { args }) => {
      const raw = String(args[0] || "tools").toLowerCase();
      const tab = raw === "gear" ? "consumables" : raw;
      const view = await buildShopView(msg.sender, tab);
      return { executed: true, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
    },
  ),

  cmd(
    {
      name: "buy",
      category: "economy",
      platform: PLATFORM,
      react: "🛒",
      usage: "<item> [qty]",
      desc: "Purchase any tool, heist consumable, material, or mystery box from /shop.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        const view = await buildShopView(msg.sender, "tools");
        return { executed: false, metadata: await msg.reply(view.text, { parse_mode: "HTML", reply_markup: view.markup }) };
      }
      const res = await buyShopItem(PLATFORM, msg.sender, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Purchase Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `🛒 ${b("Purchase Complete!")}  ${code(res.txId)}\n\n` +
            `• ${b("Item :")}  ${res.qty}× ${res.item.icon} ${esc(res.item.name)}\n` +
            `• ${b("Spent :")}  -${code(formatCash(res.totalCost))}\n` +
            `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "sell",
      category: "economy",
      platform: PLATFORM,
      react: "💱",
      usage: "<item> [qty]",
      desc: "Sell owned materials, gear, boxes, or idle tools for Cash (pays off debt first).",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) return { executed: false, metadata: await msg.html(`💱 ${b("Usage :")} ${code("/sell <item> [qty]")}`) };
      const res = await sellShopItem(PLATFORM, msg.sender, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Sale Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `💱 ${b("Sold!")}  ${code(res.txId)}\n\n` +
            `• ${b("Item :")}  ${res.qty}× ${res.item.icon} ${esc(res.item.name)}\n` +
            `• ${b("Earned :")}  +${code(formatCash(res.payout))}\n` +
            `• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "daily",
      alias: ["claim", "dailyclaim", "checkin"],
      category: "economy",
      platform: PLATFORM,
      react: "🎁",
      desc: "Claim your strictly once-per-day reward (Cash, EXP, RP, Materials & Streak Milestones).",
    },
    async (_bot, msg) => {
      const res = await claimDaily(PLATFORM, msg.sender);
      if (!res.ok) return { executed: false, metadata: await msg.html(`⏳ ${b("Daily Already Claimed")}\n\n${quote(res.reason)}`) };
      const itemLines = res.items.map((it) => `• +${it.amount}× ${it.icon} ${esc(it.name)}`).join("\n");
      const lines = [
        `🎁 ${b(`Daily Claimed! — Day ${res.streak} Streak`)}  ${code(res.txId)}`,
        ...(res.milestone ? [`✨ ${b(res.milestone.label)} unlocked!`] : []),
        "",
        `• ${b("Cash :")}  +${code(formatCash(res.cash))}`,
        `• ${b("Progress :")}  +${res.exp} EXP • +${res.rp} RP`,
        itemLines,
        ...(res.debtPaid > 0 ? [`• ${b("Debt Paid Off :")}  ${code(formatCash(res.debtPaid))}`] : []),
        "",
        `💵 ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
        quote(`Next reset in ${formatDurationCompact(res.nextResetMs)} (00:00 UTC) • Next milestone: Day ${res.nextMilestoneDay}`),
      ];
      return { executed: true, metadata: await msg.html(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "work",
      category: "economy",
      platform: PLATFORM,
      react: "💼",
      desc: "Work a shift to earn Cash and occasional vault materials (20m cooldown).",
    },
    async (_bot, msg) => {
      const res = await doWork(PLATFORM, msg.sender);
      if (!res.ok) return { executed: false, metadata: await msg.html(`⏳ ${b("Shift Cooldown")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `💼 ${b("Shift Complete!")}  ${code(res.txId)}\n` +
            `${i(`Role: ${res.job}`)}\n\n` +
            `• ${b("Earned :")}  +${code(formatCash(res.cash))}` +
            (res.bonusMat ? `\n• ${b("Bonus Drop :")}  +${res.bonusMat.amount}× ${res.bonusMat.icon} ${esc(res.bonusMat.name)}` : "") +
            `\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "open",
      alias: ["unbox"],
      category: "economy",
      platform: PLATFORM,
      react: "📦",
      usage: "<common|rare|epic|premium|mythic> [qty]",
      desc: "Open owned Mystery Boxes for Cash, vault materials, and heist gear.",
    },
    async (_bot, msg, { args }) => {
      if (!args[0]) {
        return { executed: false, metadata: await msg.html(`📦 ${b("Usage :")} ${code("/open <common|rare|epic|premium|mythic> [qty]")}`) };
      }
      const res = await openMysteryBox(PLATFORM, msg.sender, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Cannot Open Box")}\n\n${quote(res.reason)}`) };
      const lootText = res.lootList.map((l) => `• +${l.amount}× ${l.icon} ${esc(l.name)}`).join("\n");
      return {
        executed: true,
        metadata: await msg.html(
          `🎉 ${b(`Opened ${res.qty}× ${res.item.icon} ${res.item.name}!`)}\n\n` +
            `• +${code(formatCash(res.totalCash))}\n` +
            `${lootText}\n\n` +
            `💵 ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "pay",
      alias: ["transfer", "givecash"],
      category: "economy",
      platform: PLATFORM,
      react: "💸",
      usage: "@user <amount>",
      desc: "Send Cash from your Wallet to another player (1.0% transfer tax).",
    },
    async (_bot, msg, { args }) => {
      const targets = await resolveTargets(msg, args);
      const target = targets[0];
      const amountToken = args.find((a) => !a.startsWith("@") && !/^\d{5,}$/.test(a)) || args[args.length - 1];
      if (!target?.id || !amountToken) {
        return { executed: false, metadata: await msg.html(`💸 ${b("Usage :")} ${code("/pay @user <amount>")}\n${quote("Or reply to a user with /pay <amount>")}`) };
      }

      const res = await transferCash(PLATFORM, msg.sender, target.id, amountToken, {
        fromName: msg.pushName,
        toName: target.name,
      });
      if (!res.ok) return { executed: false, metadata: await msg.html(`❌ ${b("Transfer Failed")}\n\n${quote(res.reason)}`) };
      return {
        executed: true,
        metadata: await msg.html(
          `💸 ${b("Transfer Sent!")}  ${code(res.txId)}\n\n` +
            `• ${b("To :")}  ${mention(target.id, target.name)}\n` +
            `• ${b("Delivered :")}  +${code(formatCash(res.net))} ${i(`(1% tax: ${formatCash(res.tax)})`)}\n` +
            `• ${b("Your Wallet :")}  ${code(formatCash(res.senderWallet))}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "richest",
      alias: ["lb", "leaderboard", "top", "glb"],
      category: "economy",
      platform: PLATFORM,
      react: "🏆",
      usage: "[global|ttt|local]",
      desc: "View Global (WA + TG + Web) & Local Leaderboards for Net Worth and Tic-Tac-Toe ELO.",
    },
    async (_bot, msg, { args }) => {
      const raw = String(args[0] || "").toLowerCase().replace(/^--/, "");
      const tab = raw === "local" ? "local" : raw === "ttt" ? "ttt" : "global";
      const view = await buildLeaderboardView(msg.sender, tab);
      return {
        executed: true,
        metadata: await msg.reply(view.text, {
          parse_mode: "HTML",
          reply_markup: view.markup,
          disable_web_page_preview: true,
        }),
      };
    },
  ),

  /* ───────────────────── ForceReply Custom Input Listener ───────────────────── */

  cmd({ on: "text", platform: PLATFORM }, async (_bot, msg) => {
    const replyId = msg.raw?.reply_to_message?.message_id;
    if (!replyId) return;
    const entry = pendingPrompts.get(String(replyId));
    if (!entry) return;
    if (String(entry.userId) !== String(msg.sender)) return;
    if (Date.now() - entry.createdAt > PROMPT_TTL_MS) {
      pendingPrompts.delete(String(replyId));
      return;
    }

    const input = String(msg.body || "").trim();
    if (!input || input.startsWith("/")) return;
    pendingPrompts.delete(String(replyId));

    if (entry.mode === "dep") {
      const res = await depositCash(PLATFORM, msg.sender, input);
      if (!res.ok) return msg.html(`❌ ${quote(res.reason)}`);
      return msg.html(
        `📥 ${b("Deposited to Bank!")}  ${code(res.txId)}\n\n• ${b("Credited :")}  +${code(formatCash(res.net))} ${i(`(tax ${formatCash(res.tax)})`)}\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}  •  ${b("Bank :")}  ${code(formatCash(res.bank.balance))}`,
      );
    }

    if (entry.mode === "wdr") {
      const res = await withdrawCash(PLATFORM, msg.sender, input);
      if (!res.ok) return msg.html(`❌ ${quote(res.reason)}`);
      return msg.html(
        `📤 ${b("Withdrawn to Wallet!")}  ${code(res.txId)}\n\n• ${b("Received :")}  +${code(formatCash(res.net))} ${i(`(tax ${formatCash(res.tax)})`)}\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}  •  ${b("Bank :")}  ${code(formatCash(res.bank.balance))}`,
      );
    }

    if (entry.mode === "cbdep") {
      const res = await depositToCentralBank(PLATFORM, msg.sender, input);
      if (!res.ok) return msg.html(`❌ ${quote(res.reason)}`);
      return msg.html(
        `🏛️ ${b("Deposited to Central Bank!")}  ${code(res.txId)}\n\n• ${b("Deposited :")}  ${code(formatCash(res.amount))}\n• ${b("Total Principal :")}  ${code(formatCash(res.centralDeposit.principal))}\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
      );
    }

    if (entry.mode === "cbwdr") {
      const res = await withdrawFromCentralBank(PLATFORM, msg.sender, input);
      if (!res.ok) return msg.html(`❌ ${quote(res.reason)}`);
      return msg.html(
        `🏛️ ${b("Withdrawn from Central Bank!")}  ${code(res.txId)}\n\n• ${b("Received :")}  +${code(formatCash(res.netPayout))} ${i(`(interest +${formatCash(res.interestEarned)}, fee ${formatCash(res.fee)})`)}\n• ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
      );
    }

    if (entry.mode === "buy" && entry.itemId) {
      const qty = Number.parseInt(input.replace(/[^\d]/g, ""), 10);
      if (!Number.isFinite(qty) || qty < 1) return msg.html("❌ Enter a valid positive quantity (e.g. `3`).");
      const res = await buyShopItem(PLATFORM, msg.sender, entry.itemId, qty);
      if (!res.ok) return msg.html(`❌ ${quote(res.reason)}`);
      return msg.html(
        `🛒 ${b(`Bought ${res.qty}× ${res.item.icon} ${res.item.name}!`)}  ${code(res.txId)}\n\n• ${b("Spent :")}  -${code(formatCash(res.totalCost))}  •  ${b("Wallet :")}  ${code(formatCash(res.wallet))}`,
      );
    }
  }),

  /* ───────────────────── Inline Callback Router (`ec:...`) ───────────────────── */

  cmd({ on: "callback_query", platform: PLATFORM }, async (_bot, ctx, { data }) => {
    if (!data || !data.startsWith("ec:")) return;
    const parts = data.split(":");
    const tapperId = String(ctx.from?.id ?? "");
    const tapperName = displayName(ctx.from);
    const cbMsg = ctx.callbackQuery?.message;
    const chatId = cbMsg?.chat?.id;
    const msgId = cbMsg?.message_id;
    const answer = (text, showAlert = false) =>
      ctx.answerCbQuery(text, { show_alert: showAlert }).catch(() => null);
    if (chatId === undefined || msgId === undefined) return answer();

    if (parts[1] === "cbDef") {
      const res = await defendCentralBankHeist({
        platform: PLATFORM,
        defenderId: tapperId,
        defenderName: tapperName,
      });
      if (!res.ok) {
        await answer(res.defenseJoined ? "🛡️ Joined Federal Defense!" : res.reason.slice(0, 180), true);
        if (res.defenseJoined) {
          await ctx.telegram.sendMessage(chatId, esc(res.reason), { parse_mode: "HTML", ...cbReplyParams(ctx) }).catch(() => {});
        }
        return;
      }
      await answer("🚔 Central Bank Mega-Heist stopped!");
      const caughtHtml = [
        `🚔 ${b("CENTRAL BANK MEGA-HEIST STOPPED!")} 🚔`,
        "",
        `• ${b("Mastermind :")}  ${mention(res.heist.robberId, res.heist.robberName)}`,
        `• ${b("Federal Fine :")}  ${code(formatCash(res.fineApplied))}${res.robberInDebt ? " (⚠️ Debt)" : ""}`,
        `• ${b("Heroes :")}  ${esc(res.defenders.map((d) => d.name).join(", "))}`,
        `• ${b("Bounty Each :")}  +${code(formatCash(res.bountyPerDefender))} • +300 EXP • +150 RP`,
      ].join("\n");
      await safeEditHtml(ctx.telegram, chatId, msgId, caughtHtml, { inline_keyboard: [] });
      return;
    }

    if (parts[1] === "catch") {
      const heistId = parts[2];
      const res = await catchHeist({
        platform: PLATFORM,
        catcherId: tapperId,
        catcherName: tapperName,
        heistId,
      });
      if (!res.ok) {
        await answer(res.bystanderMissed ? "💨 Robber slipped past you!" : res.reason.slice(0, 180), true);
        if (res.bystanderMissed) {
          await ctx.telegram.sendMessage(chatId, esc(res.reason), { parse_mode: "HTML", ...cbReplyParams(ctx) }).catch(() => {});
        }
        return;
      }

      const { heist, outcome } = res;
      await answer("🚨 Robber caught!");
      const caughtHtml = [
        `🚨 ${b("ROBBER CAUGHT RED-HANDED!")} 🚨`,
        "",
        `• ${b("Caught By :")}  ${mention(outcome.catcherId, outcome.catcherName)}`,
        `• ${b("Robber :")}  ${mention(heist.robberId, heist.robberName)}`,
        `• ${b("Fine Applied :")}  ${code(formatCash(outcome.fineApplied))}${outcome.robberInDebt ? " (⚠️ Debt)" : ""}`,
        `• ${b("Owner Bounty :")}  +${code(formatCash(outcome.victimPayout))} (+120 EXP • +60 RP)`,
        ...(outcome.bystanderReward > 0 ? [`• ${b("Hero Tip :")}  +${code(formatCash(outcome.bystanderReward))}`] : []),
      ].join("\n");
      await safeEditHtml(ctx.telegram, chatId, msgId, caughtHtml, { inline_keyboard: [] });
      return;
    }

    const ownerId = parts[1];
    const action = parts[2];
    if (action === "noop") return answer();
    if (!ownerId || tapperId !== ownerId) {
      return answer("⛔ Open your own bank panel with /bank.", false);
    }

    try {
      if (action === "home") {
        await answer();
        const view = await buildBankDashboardView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "cbHome") {
        await answer();
        const view = await buildCentralBankView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "cbDepMenu") {
        await answer();
        const view = await buildCentralTransferPicker(ownerId, "cbdep");
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "cbWdrMenu") {
        await answer();
        const view = await buildCentralTransferPicker(ownerId, "cbwdr");
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "cbdep" || action === "cbwdr") {
        const amt = parts[3] || "all";
        const res = action === "cbdep" ? await depositToCentralBank(PLATFORM, ownerId, amt) : await withdrawFromCentralBank(PLATFORM, ownerId, amt);
        await answer(res.ok ? "✅ Done!" : res.reason.slice(0, 180), !res.ok);
        const note = res.ok
          ? action === "cbdep"
            ? `✅ Deposited ${formatCash(res.amount)} to Central Bank.`
            : `✅ Withdrawn ${formatCash(res.netPayout)} (interest +${formatCash(res.interestEarned)}, fee ${formatCash(res.fee)}).`
          : `❌ ${res.reason}`;
        const view = await buildCentralTransferPicker(ownerId, action, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "depMenu") {
        await answer();
        const view = await buildTransferPickerView(ownerId, "dep");
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "wdrMenu") {
        await answer();
        const view = await buildTransferPickerView(ownerId, "wdr");
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "dep" || action === "wdr") {
        const amt = parts[3] || "all";
        const res = action === "dep" ? await depositCash(PLATFORM, ownerId, amt) : await withdrawCash(PLATFORM, ownerId, amt);
        await answer(res.ok ? "✅ Done!" : res.reason.slice(0, 180), !res.ok);
        const note = res.ok
          ? `✅ ${action === "dep" ? "Deposited" : "Withdrawn"} ${formatCash(res.net)} (Tax: ${formatCash(res.tax)})`
          : `❌ ${res.reason}`;
        const view = await buildTransferPickerView(ownerId, action, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "ask") {
        const mode = ["wdr", "cbdep", "cbwdr"].includes(parts[3]) ? parts[3] : "dep";
        const titles = {
          dep: "Enter Bank Deposit Amount",
          wdr: "Enter Bank Withdrawal Amount",
          cbdep: "Enter Central Bank Deposit Amount",
          cbwdr: "Enter Central Bank Withdrawal Amount",
        };
        await answer("✏️ Reply with your desired amount!");
        const sent = await ctx.telegram.sendMessage(
          chatId,
          withSummoner(
            ctx.from,
            `✏️ ${b(titles[mode])}\n${i("Reply to this message with any amount: e.g. 2500, 10k, 1.5m, 35%, all")}`,
          ),
          {
            parse_mode: "HTML",
            reply_markup: { force_reply: true, selective: true, input_field_placeholder: "e.g. 2500, 10k, 50%, all" },
            ...cbReplyParams(ctx),
          },
        );
        if (sent?.message_id) registerPrompt(sent.message_id, { userId: ownerId, mode });
        return;
      }
      if (action === "upgMenu") {
        await answer();
        const view = await buildUpgradeView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "upg") {
        const mode = parts[3] === "cash" ? "cash" : "materials";
        const res = await upgradeBank(PLATFORM, ownerId, mode);
        await answer(res.ok ? `🎉 Upgraded to Lv.${res.tier.level}!` : res.reason.slice(0, 180), !res.ok);
        const note = res.ok ? `🎉 Upgraded to Lv.${res.tier.level} ${res.tier.icon} ${res.tier.name}!` : `❌ ${res.reason}`;
        const view = await buildUpgradeView(ownerId, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "repMenu") {
        await answer();
        const view = await buildRepairView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "repDo") {
        const res = await repairBank(PLATFORM, ownerId);
        await answer(res.ok ? "🔧 Vault repaired!" : res.reason.slice(0, 180), !res.ok);
        const note = res.ok ? `✅ Restored +${res.restoredPct}% integrity for ${formatCash(res.cost)}` : `❌ ${res.reason}`;
        const view = await buildRepairView(ownerId, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "heists") {
        await answer();
        const view = await buildHeistsView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "abAsk") {
        const heistId = parts[3];
        await answer();
        return safeEditHtml(
          ctx.telegram,
          chatId,
          msgId,
          `⚠️ ${b(`Abort Heist ${heistId}?`)}\n\n${quote("Consumables remain spent, a 5% bailout fee applies (250–5,000 💵), tools take light extraction wear, and the target bank takes 0% damage.")}`,
          {
            inline_keyboard: [
              [
                { text: "🏃 Confirm Abort", callback_data: `ec:${ownerId}:abDo:${heistId}` },
                { text: "⬅️ Back", callback_data: `ec:${ownerId}:heists` },
              ],
            ],
          },
        );
      }
      if (action === "abDo") {
        const heistId = parts[3];
        const res = await abortHeist({ platform: PLATFORM, robberId: ownerId, heistId });
        await answer(res.ok ? "🏃 Heist aborted." : res.reason.slice(0, 180), !res.ok);
        const note = res.ok ? `🏃 Aborted ${heistId} (bailout fee: ${formatCash(res.outcome.bailoutFee)})` : `❌ ${res.reason}`;
        const view = await buildHeistsView(ownerId, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "kit") {
        await answer();
        const view = await buildHeistKitView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "tup" || action === "trep") {
        const uid = parts[3];
        const res = action === "tup" ? await upgradeHeistTool(PLATFORM, ownerId, uid) : await repairHeistTool(PLATFORM, ownerId, uid);
        await answer(res.ok ? "✅ Updated!" : res.reason.slice(0, 180), !res.ok);
        const note = res.ok
          ? action === "tup"
            ? `⬆️ Upgraded ${res.def.icon} ${res.def.name} to Lv.${res.tool.level} (${formatCash(res.cost)})`
            : `🔧 Repaired ${res.def.icon} ${res.def.name} (+${res.restored}% for ${formatCash(res.cost)})`
          : `❌ ${res.reason}`;
        const view = await buildHeistKitView(ownerId, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "shop") {
        const tab = parts[3] || "tools";
        await answer();
        const view = await buildShopView(ownerId, tab);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "buy") {
        const itemId = parts[3];
        const qty = Number.parseInt(parts[4], 10) || 1;
        const tab = parts[5] || "tools";
        const res = await buyShopItem(PLATFORM, ownerId, itemId, qty);
        await answer(res.ok ? `✅ Bought ${qty}×!` : res.reason.slice(0, 180), !res.ok);
        const note = res.ok
          ? `✅ Bought ${res.qty}× ${res.item.icon} ${res.item.name} for ${formatCash(res.totalCost)}`
          : `❌ ${res.reason}`;
        const view = await buildShopView(ownerId, tab, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "askBuy") {
        const itemId = parts[3];
        await answer("✏️ Reply with desired quantity!");
        const sent = await ctx.telegram.sendMessage(
          chatId,
          withSummoner(ctx.from, `✏️ ${b(`Enter quantity to buy (${itemId})`)}\n${i("Reply with a number from 1 to 99:")}`),
          {
            parse_mode: "HTML",
            reply_markup: { force_reply: true, selective: true, input_field_placeholder: "e.g. 5" },
            ...cbReplyParams(ctx),
          },
        );
        if (sent?.message_id) registerPrompt(sent.message_id, { userId: ownerId, mode: "buy", itemId });
        return;
      }
      if (action === "daily") {
        const res = await claimDaily(PLATFORM, ownerId);
        await answer(res.ok ? `🎁 +${formatCash(res.cash)} (Day ${res.streak})` : res.reason.slice(0, 180), !res.ok);
        const note = res.ok
          ? `🎁 Daily Claimed (Day ${res.streak}): +${formatCash(res.cash)}, +${res.exp} EXP, +${res.rp} RP`
          : `⏳ ${res.reason}`;
        const view = await buildBankDashboardView(ownerId, note);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "hist") {
        await answer();
        const view = await buildHistoryView(ownerId);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
      if (action === "lb") {
        const tab = parts[3] || "global";
        await answer();
        const view = await buildLeaderboardView(ownerId, tab);
        return safeEditHtml(ctx.telegram, chatId, msgId, view.text, view.markup);
      }
    } catch (err) {
      global.logIt?.error(`Telegram economy callback (${action}) failed:`, err, { label: "[TG]" });
      await answer("⚠️ Action failed. Try again.", true);
    }
  }),
];
