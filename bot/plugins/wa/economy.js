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

const PLATFORM = "WA";

function resolveWaTarget(msg) {
  if (msg.mentions && msg.mentions.length > 0) {
    const jid = msg.mentions[0];
    return { jid, id: String(jid).split("@")[0], name: `@${String(jid).split("@")[0]}` };
  }
  if (msg.quoted?.sender) {
    const jid = msg.quoted.sender;
    return { jid, id: String(jid).split("@")[0], name: `@${String(jid).split("@")[0]}` };
  }
  return null;
}

async function flushNoticesWa(userId) {
  const notices = await popPendingNotices(PLATFORM, userId);
  if (!notices.length) return "";
  return `\n\n> *📬 While offline:*\n${notices.map((n) => `> • _${n.text}_`).join("\n")}`;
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



export default [
  cmd(
    {
      name: "bank",
      alias: ["bal", "balance", "wallet", "vault"],
      category: "economy",
      react: "🏦",
      desc: "View your Wallet cash, Bank Vault, Central Bank savings, security & controls.",
    },
    async (_c, msg, { prefix }) => {
      const target = resolveWaTarget(msg);
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];

      if (target && target.id !== selfId) {
        const snap = await getEconomySnapshot(PLATFORM, target.id);
        const text =
          `🏦 *${snap.name} — CASH & VAULT*\n\n` +
          `• *Wallet :*  \`${formatCash(snap.wallet)}\`${snap.inDebt ? " ⚠️ *DEBT*" : ""}\n` +
          `• *Vault Security :*  ${snap.bank.tierIcon} Lv.${snap.bank.level} ${snap.bank.tierName}\n` +
          `• *Integrity :*  \`${buildIntegrityBar(snap.bank.integrity)}\`\n` +
          (snap.bank.shieldLeftMs > 0 ? `• *Shield :*  \`${formatDurationCompact(snap.bank.shieldLeftMs)}\`\n` : "") +
          `\n> _Bank balance is private — only security level & integrity are public._`;
        return { executed: true, metadata: await msg.reply(text, { mentions: [target.jid] }) };
      }

      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const cb = await getCentralBankSnapshot(PLATFORM, selfId);
      const { outgoing, incoming } = await getActiveHeistsForUser(PLATFORM, selfId);
      const notices = await flushNoticesWa(selfId);

      void syncPlayerEconomyToHub(snap).catch(() => {});

      const statusTags = [];
      if (snap.bank.breached) statusTags.push("⚠️ BREACHED (-1 Tier)");
      if (snap.bank.shieldLeftMs > 0) statusTags.push(`🛡️ Shield ${formatDurationCompact(snap.bank.shieldLeftMs)}`);

      const text =
        `🏦 *PERSONAL BANK & CASH VAULT*\n` +
        `_Owner: ${snap.name}_\n\n` +
        `💵 *Wallet :*  \`${formatCash(snap.wallet)}\`${snap.inDebt ? " ⚠️ *DEBT*" : ""}\n` +
        `🏦 *Bank Vault :*  \`${formatCash(snap.bank.balance)} / ${formatCash(snap.bank.capacity)}\`\n` +
        (cb.userDeposit?.principal > 0
          ? `🏛️ *Central Bank :*  \`${formatCash(cb.userDeposit.totalValue)}\` _(+${formatCash(cb.userDeposit.accruedInterest)} interest)_\n`
          : "") +
        `💎 *Net Worth :*  \`${formatCash(snap.netWorth + (cb.userDeposit?.totalValue || 0))}\`\n\n` +
        `🛡️ *Security :*  ${snap.bank.tierIcon} *Lv.${snap.bank.level} ${snap.bank.tierName}*\n` +
        `🧱 *Integrity :*  \`${buildIntegrityBar(snap.bank.integrity)}\`\n` +
        (statusTags.length ? `📌 *Status :*  _${statusTags.join(" • ")}_\n` : "") +
        (incoming.length ? `\n🚨 *UNDER ATTACK (${incoming.length})* — run \`${prefix}catch\`!\n` : "") +
        (outgoing.length ? `🎭 *Active Heists :*  ${outgoing.length}/${ECONOMY_RULES.MAX_CONCURRENT_HEISTS} running\n` : "") +
        notices +
        `\n\n_*Reply with a number below:*_\n` +
        `\`1️⃣\` Deposit Cash (1.5% tax)\n` +
        `\`2️⃣\` Withdraw Cash (2.0% tax)\n` +
        `\`3️⃣\` Upgrade Vault Security\n` +
        `\`4️⃣\` Repair Vault Integrity\n` +
        `\`5️⃣\` Active Heists (${outgoing.length + incoming.length})\n` +
        `\`6️⃣\` Heist Kit (${snap.tools.length} tools)\n` +
        `\`7️⃣\` Open Economy Shop\n` +
        `\`8️⃣\` Transaction History\n` +
        `\`9️⃣\` ${snap.daily.claimedToday ? "✅ Daily Claimed" : "🎁 Claim Daily Reward"}\n` +
        `\`0️⃣\` 🏛️ Central Bank (2.5% Interest)\n\n> _qa3#43_`;

      return { executed: true, metadata: await msg.reply(text) };
    },
  ),

  cmd(
    {
      name: "cbank",
      alias: ["centralbank", "cb"],
      category: "economy",
      react: "🏛️",
      desc: "Open the Central Bank to earn 2.5%/24h interest or view Federal Reserve status.",
    },
    async (_c, msg, { prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const cb = await getCentralBankSnapshot(PLATFORM, selfId);
      const dep = cb.userDeposit;

      const lines = [
        `🏛️ *CENTRAL BANK & FEDERAL RESERVE*`,
        `_Earn steady interest on savings — or risk an elite Mega-Heist._`,
        "",
        `💰 *Federal Reserve :*  \`${formatCash(cb.reserve)}\``,
        `📈 *Interest Rate :*  \`${cb.dailyRatePct}% / 24h\``,
        `🏦 *Total Savers Pool :*  \`${formatCash(cb.totalDeposited)}\``,
        "",
        `*Your Savings Account:*`,
        `• *Wallet :*  \`${formatCash(snap.wallet)}\``,
        `• *Principal :*  \`${formatCash(dep?.principal || 0)}\``,
        `• *Accrued Interest :*  +\`${formatCash(dep?.accruedInterest || 0)}\``,
      ];

      if (dep?.principal > 0) {
        lines.push(
          dep.matured
            ? `• *Status :*  ✅ Matured (${formatDurationCompact(dep.heldMs)} held)`
            : `• *Status :*  ⏳ Matures in \`${formatDurationCompact(dep.timeUntilMaturedMs)}\` (6h min hold)`,
        );
      }

      if (cb.activeHeist) {
        const defs = cb.activeHeist.defenders?.length || 0;
        lines.push(
          "",
          `🚨 *FEDERAL MEGA-HEIST IN PROGRESS!*`,
          `• *Robber :*  ${cb.activeHeist.robberName} • *Left :* \`${formatDurationCompact(cb.activeHeist.endsAt - Date.now())}\``,
          `• *Defenders :*  \`${defs}/${CENTRAL_BANK_RULES.HEIST_COOP_GUARANTEE_COUNT}\` (run \`${prefix}cbdefend\`)`,
        );
      } else if (cb.lockdownLeftMs > 0) {
        lines.push("", `🛡️ *Federal Lockdown :*  \`${formatDurationCompact(cb.lockdownLeftMs)}\``);
      }

      lines.push(
        "",
        `> _6h min hold • 14d max yield (+35%) • 5M cap • 1% fee • Mega-Heist: \`${prefix}cbrob\` (Lv.15+)_`,
        "",
        `_*Reply with a number below:*_`,
        `\`1️⃣\` Deposit to Central Bank`,
        `\`2️⃣\` Withdraw (+ Interest)`,
        ...(cb.activeHeist ? [`\`3️⃣\` 🚨 Defend Central Bank!`] : []),
        "",
        `> _qa3#52_`,
      );
      return { executed: true, metadata: await msg.reply(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "cbdep",
      alias: ["cbdeposit"],
      category: "economy",
      react: "🏛️",
      usage: "<amount|50%|all>",
      desc: "Deposit Wallet cash into the Central Bank to earn 2.5%/24h interest.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) {
        const snap = await getEconomySnapshot(PLATFORM, selfId);
        return {
          executed: false,
          metadata: await msg.reply(
            `📥 *CENTRAL BANK — DEPOSIT*\n\n` +
              `• *Wallet :*  \`${formatCash(snap.wallet)}\`\n` +
              `> _Earns 2.5%/24h after a 6h hold (up to 14 days). Principal is 100% insured._\n\n` +
              `_*Reply with a preset OR type ANY custom amount:*_\n` +
              `\`1️⃣\` 25%   \`2️⃣\` 50%   \`3️⃣\` 75%   \`4️⃣\` All\n\n` +
              `> _Or run \`${prefix}cbdep <amount>\`_\n> _qa3#53_`,
          ),
        };
      }
      const res = await depositToCentralBank(PLATFORM, selfId, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Central Deposit Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `🏛️ *Deposited to Central Bank!*  \`${res.txId}\`\n\n` +
            `• *Deposited :*  \`${formatCash(res.amount)}\`\n` +
            `• *Total Principal :*  \`${formatCash(res.centralDeposit.principal)}\`\n` +
            `• *Wallet :*  \`${formatCash(res.wallet)}\`\n\n` +
            `> _Interest unlocks after 6h hold (2.5%/24h, max 14d)._`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "cbwith",
      alias: ["cbwithdraw"],
      category: "economy",
      react: "🏛️",
      usage: "<amount|all>",
      desc: "Withdraw principal + accrued interest from the Central Bank to Wallet.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) {
        const cb = await getCentralBankSnapshot(PLATFORM, selfId);
        return {
          executed: false,
          metadata: await msg.reply(
            `📤 *CENTRAL BANK — WITHDRAW*\n\n` +
              `• *Principal :*  \`${formatCash(cb.userDeposit?.principal || 0)}\`\n` +
              `• *Accrued Interest :*  +\`${formatCash(cb.userDeposit?.accruedInterest || 0)}\`\n\n` +
              `_*Reply with a preset OR type ANY custom amount:*_\n` +
              `\`1️⃣\` 25%   \`2️⃣\` 50%   \`3️⃣\` 75%   \`4️⃣\` All\n\n` +
              `> _Or run \`${prefix}cbwith <amount>\`_\n> _qa3#54_`,
          ),
        };
      }
      const res = await withdrawFromCentralBank(PLATFORM, selfId, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Central Withdrawal Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `🏛️ *Withdrawn from Central Bank!*  \`${res.txId}\`\n\n` +
            `• *Principal Pulled :*  \`${formatCash(res.principalPulled)}\`\n` +
            `• *Interest Earned :*  +\`${formatCash(res.interestEarned)}\`${!res.matured ? " _(early <6h)_" : ""}\n` +
            `• *Fee (1.0%) :*  -\`${formatCash(res.fee)}\`\n` +
            `• *Net Credited :*  +\`${formatCash(res.netPayout)}\`\n\n` +
            `> _Wallet: ${formatCash(res.wallet)}  •  Remaining Principal: ${formatCash(res.remainingPrincipal)}_`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "cbrob",
      alias: ["cbheist"],
      category: "economy",
      react: "👑",
      desc: "Launch an elite 45-minute Mega-Heist on the Central Bank Federal Reserve (Lv.15+).",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await startCentralBankHeist({
        platform: PLATFORM,
        robberId: selfId,
        robberName: msg.pushName || `@${selfId}`,
        chatId: msg.chat,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`🔒 *Central Bank Mega-Heist Denied*\n\n> _${res.reason}_`) };
      const h = res.heist;
      return {
        executed: true,
        metadata: await msg.reply(
          `🚨🏛️ *FEDERAL MEGA-HEIST IN PROGRESS!* 🏛️🚨\n\n` +
            `• *Mastermind :*  @${h.robberId}\n` +
            `• *Treasury Reserve :*  \`${formatCash(res.reserve)}\` _(savers 100% insured)_\n` +
            `• *Breach Window :*  \`${formatDurationCompact(h.endsAt - Date.now())}\`\n` +
            `• *Heist ID :*  \`${h.heistId}\`\n\n` +
            `_*Reply with a number below:*_\n\`1️⃣\` 🚨 Defend Central Bank!\n\n` +
            `> _45% solo arrest • 3 defenders = instant 100% Lockdown & 15,000 💵 bounty split!_\n> _qa3#55_`,
          { mentions: [msg.sender] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "cbdefend",
      alias: ["cbcatch"],
      category: "economy",
      react: "🚔",
      desc: "Defend the Central Bank against an active Mega-Heist for a Federal Bounty.",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await defendCentralBankHeist({
        platform: PLATFORM,
        defenderId: selfId,
        defenderName: msg.pushName || `@${selfId}`,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`${res.defenseJoined ? "" : "❌ "}${res.reason}`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `🚔 *CENTRAL BANK MEGA-HEIST STOPPED!* 🚔\n\n` +
            `• *Method :*  ${res.coopLockdown ? "🛡️ 3-Defender Federal Lockdown" : "🎯 Solo Arrest"}\n` +
            `• *Mastermind :*  @${res.heist.robberId}\n` +
            `• *Federal Fine :*  \`${formatCash(res.fineApplied)}\`${res.robberInDebt ? " (⚠️ Debt)" : ""}\n` +
            `• *Heroes :*  ${res.defenders.map((d) => d.name).join(", ")}\n` +
            `• *Reward Each :*  +\`${formatCash(res.bountyPerDefender)}\` • +300 EXP • +150 RP`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "deposit",
      alias: ["dep"],
      category: "economy",
      react: "📥",
      usage: "<amount|25%|50%|all>",
      desc: "Transfer desired cash from Wallet to Bank Vault (1.5% tax).",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) {
        const snap = await getEconomySnapshot(PLATFORM, selfId);
        return {
          executed: false,
          metadata: await msg.reply(
            `📥 *DEPOSIT TO BANK (1.5% Tax)*\n\n` +
              `• *Wallet :*  \`${formatCash(snap.wallet)}\`\n` +
              `• *Bank :*  \`${formatCash(snap.bank.balance)} / ${formatCash(snap.bank.capacity)}\`\n\n` +
              `_*Reply with a preset OR type ANY custom amount (e.g. 4750, 10k, 35%):*_\n` +
              `\`1️⃣\` 25%   \`2️⃣\` 50%   \`3️⃣\` 75%   \`4️⃣\` All\n\n` +
              `> _Or run \`${prefix}dep <amount>\`_\n> _qa3#44_`,
          ),
        };
      }

      const res = await depositCash(PLATFORM, selfId, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Deposit Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `📥 *Deposited to Bank!*  \`${res.txId}\`\n\n` +
            `• *Sent :*  \`${formatCash(res.gross)}\`\n` +
            `• *Tax (1.5%) :*  -\`${formatCash(res.tax)}\`\n` +
            `• *Credited :*  +\`${formatCash(res.net)}\`\n\n` +
            `> _Wallet: ${formatCash(res.wallet)}  •  Bank: ${formatCash(res.bank.balance)} / ${formatCash(res.tier.capacity)}_`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "withdraw",
      alias: ["with", "wd"],
      category: "economy",
      react: "📤",
      usage: "<amount|25%|50%|all>",
      desc: "Transfer desired cash from Bank Vault to Wallet (2.0% tax).",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) {
        const snap = await getEconomySnapshot(PLATFORM, selfId);
        return {
          executed: false,
          metadata: await msg.reply(
            `📤 *WITHDRAW TO WALLET (2.0% Tax)*\n\n` +
              `• *Wallet :*  \`${formatCash(snap.wallet)}\`\n` +
              `• *Bank :*  \`${formatCash(snap.bank.balance)} / ${formatCash(snap.bank.capacity)}\`\n\n` +
              `_*Reply with a preset OR type ANY custom amount (e.g. 4750, 10k, 35%):*_\n` +
              `\`1️⃣\` 25%   \`2️⃣\` 50%   \`3️⃣\` 75%   \`4️⃣\` All\n\n` +
              `> _Or run \`${prefix}with <amount>\`_\n> _qa3#45_`,
          ),
        };
      }

      const res = await withdrawCash(PLATFORM, selfId, args[0]);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Withdrawal Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `📤 *Withdrawn to Wallet!*  \`${res.txId}\`\n\n` +
            `• *Pulled :*  \`${formatCash(res.gross)}\`\n` +
            `• *Tax (2.0%) :*  -\`${formatCash(res.tax)}\`\n` +
            `• *Received :*  +\`${formatCash(res.net)}\`` +
            (res.debtPaid > 0 ? `\n• *Debt Paid Off :*  \`${formatCash(res.debtPaid)}\`` : "") +
            `\n\n> _Wallet: ${formatCash(res.wallet)}  •  Bank: ${formatCash(res.bank.balance)} / ${formatCash(res.tier.capacity)}_`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "bankupgrade",
      alias: ["upbank", "secupgrade"],
      category: "economy",
      react: "🛡️",
      usage: "[--materials|--cash]",
      desc: "Upgrade your Bank Vault security & capacity using Cash + Materials or Pure Cash.",
    },
    async (_c, msg, { args }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const modeArg = String(args[0] || "").toLowerCase().replace(/^--/, "");

      if (modeArg === "materials" || modeArg === "mat" || modeArg === "cash" || modeArg === "pure") {
        const mode = modeArg === "cash" || modeArg === "pure" ? "cash" : "materials";
        const res = await upgradeBank(PLATFORM, selfId, mode);
        if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Upgrade Blocked*\n\n> _${res.reason}_`) };
        return {
          executed: true,
          metadata: await msg.reply(
            `🎉 *Vault Upgraded → Lv.${res.tier.level} ${res.tier.icon} ${res.tier.name}!*\n\n` +
              `• *Cost :*  \`${formatCash(res.cashCost)}\` _(${mode === "cash" ? "Pure Cash" : "Cash + Materials"})_\n` +
              `• *New Capacity :*  \`${formatCash(res.tier.capacity)}\`\n` +
              `• *Base Heist Time :*  \`${formatDurationCompact(res.tier.baseDurationMs)}\`\n` +
              `• *Integrity :*  \`100%\``,
          ),
        };
      }

      const snap = await getEconomySnapshot(PLATFORM, selfId);
      if (!snap.nextTier) {
        return { executed: false, metadata: await msg.reply(`👑 Your vault is already max Lv.${snap.bank.level} (${snap.bank.tierIcon} ${snap.bank.tierName})!`) };
      }

      const nt = snap.nextTier;
      const matRows = Object.entries(nt.upgrade.materials)
        .map(([matId, req]) => {
          const meta = SHOP_MATERIALS[matId];
          const owned = snap.materials[matId] || 0;
          return `> ${owned >= req ? "✅" : "❌"} ${meta.icon} ${meta.name}: ${owned}/${req}`;
        })
        .join("\n");

      return {
        executed: false,
        metadata: await msg.reply(
          `🛡️ *UPGRADE VAULT → Lv.${nt.level} ${nt.icon} ${nt.name}*\n\n` +
            `• *Capacity :*  \`${formatCash(nt.capacity)}\`  •  *Heist Time :*  \`${formatDurationCompact(nt.baseDurationMs)}\`\n` +
            `• *Min Level :*  \`Lv.${nt.minUserLevel}\` _(You: Lv.${snap.userLevel})_  •  *Wallet :*  \`${formatCash(snap.wallet)}\`\n\n` +
            `*Path A — Cash + Materials (~20% cheaper)*\n> 💵 ${formatCash(nt.upgrade.materialsCash)}\n${matRows}\n\n` +
            `*Path B — Pure Cash Buyout*\n> 💵 ${formatCash(nt.upgrade.pureCash)}\n\n` +
            `_*Reply with a number below:*_\n\`1️⃣\` Upgrade (Cash + Materials)\n\`2️⃣\` Upgrade (Pure Cash)\n\n> _qa3#46_`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "bankrepair",
      alias: ["repbank", "fixbank"],
      category: "economy",
      react: "🔧",
      desc: "Restore damaged Bank Vault integrity back to 100%.",
    },
    async (_c, msg, { args }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (args[0] && /^(now|confirm|yes)$/i.test(args[0])) {
        const res = await repairBank(PLATFORM, selfId);
        if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Repair Failed*\n\n> _${res.reason}_`) };
        return {
          executed: true,
          metadata: await msg.reply(
            `🔧 *Vault Repaired!*  \`${res.txId}\`\n\n• *Restored :*  +${res.restoredPct}% → \`100%\`\n• *Cost :*  \`${formatCash(res.cost)}\`${res.discounted ? " _(25% tool discount)_" : ""}\n• *Wallet :*  \`${formatCash(res.wallet)}\``,
          ),
        };
      }

      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const rq = snap.repairQuote;
      if (rq.missing <= 0) {
        return { executed: false, metadata: await msg.reply("✅ Your vault is already at 100% integrity!") };
      }

      return {
        executed: false,
        metadata: await msg.reply(
          `🔧 *BANK VAULT REPAIR*\n\n` +
            `• *Integrity :*  \`${buildIntegrityBar(snap.bank.integrity)}\`\n` +
            `• *Repair Cost :*  \`${formatCash(rq.finalCost)}\`${rq.discounted ? " _(25% Hammer/Wrench discount!)_" : ""}\n` +
            `• *Wallet :*  \`${formatCash(snap.wallet)}\`\n\n` +
            `_*Reply with a number below:*_\n\`1️⃣\` Repair Vault Now\n\n> _qa3#47_`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "bankhistory",
      alias: ["bhistory", "txlog"],
      category: "economy",
      react: "📜",
      desc: "View your crash-proof cash, bank & heist transaction ledger.",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const notices = await flushNoticesWa(selfId);
      const body = snap.history.length
        ? snap.history
            .slice(0, 10)
            .map((h) => `${txIcon(h.type)} *${h.delta > 0 ? "+" : ""}${formatCash(h.delta)}*  •  \`${h.txId}\`  _(${formatAgo(h.at)})_\n> _${h.note}_`)
            .join("\n\n")
        : "> _No transactions recorded yet._";
      return {
        executed: true,
        metadata: await msg.reply(
          `📜 *CASH & HEIST LEDGER*\n` +
            `💵 *Wallet :* \`${formatCash(snap.wallet)}\`   •   🏦 *Bank :* \`${formatCash(snap.bank.balance)}\`\n\n` +
            `${body}${notices}`,
        ),
      };
    },
  ),

  cmd(
    {
      name: "rob",
      alias: ["heist", "robbery"],
      category: "economy",
      react: "🎭",
      usage: "@user | reply",
      desc: "Launch a timed Bank Heist on another player's vault (up to 3 concurrent with spare gear).",
    },
    async (_c, msg, { prefix }) => {
      const target = resolveWaTarget(msg);
      if (!target) {
        return { executed: false, metadata: await msg.reply(`❗ Tag or reply to a player to rob their bank!\n> _Example: \`${prefix}rob @user\`_`) };
      }
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await startHeist({
        platform: PLATFORM,
        robberId: selfId,
        robberName: msg.pushName || `@${selfId}`,
        targetId: target.id,
        targetName: target.name,
        chatId: msg.chat,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Heist Blocked*\n\n> _${res.reason}_`) };

      const h = res.heist;
      const tier = getBankTier(h.bankLevel);
      const alertText =
        `🚨 *BANK HEIST IN PROGRESS!* 🚨\n\n` +
        `• *Robber :*  @${h.robberId}\n` +
        `• *Target Vault :*  @${h.targetId} (${tier.icon} Lv.${h.bankLevel} ${tier.name})\n` +
        `• *Time Left :*  \`${formatDurationCompact(h.endsAt - Date.now())}\`\n` +
        `• *Heist ID :*  \`${h.heistId}\`\n\n` +
        `_*Reply with a number below:*_\n\`1️⃣\` 🚨 Catch Robber!\n\n` +
        `> _Vault owner catches 100% guaranteed! Group members get 1 try (35%)._\n> _qa3#48_`;
      return { executed: true, metadata: await msg.reply(alertText, { mentions: [msg.sender, target.jid] }) };
    },
  ),

  cmd(
    {
      name: "catch",
      alias: ["defend", "stoprob", "bust"],
      category: "economy",
      react: "🚨",
      usage: "[heistId]",
      desc: "Catch an active robber hitting your bank (100% for owner; 35% for bystanders).",
    },
    async (_c, msg, { args }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await catchHeist({
        platform: PLATFORM,
        catcherId: selfId,
        catcherName: msg.pushName || `@${selfId}`,
        heistId: args[0]?.trim().toUpperCase() || null,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`${res.bystanderMissed ? "" : "❌ "}${res.reason}`) };

      const { heist, outcome } = res;
      const text =
        `🚨 *ROBBER CAUGHT RED-HANDED!* 🚨\n\n` +
        `• *Caught By :*  @${outcome.catcherId}\n` +
        `• *Robber :*  @${heist.robberId}\n` +
        `• *Fine Applied :*  \`${formatCash(outcome.fineApplied)}\`${outcome.robberInDebt ? " (⚠️ Debt)" : ""}\n` +
        `• *Owner Bounty :*  +\`${formatCash(outcome.victimPayout)}\` _(+120 EXP • +60 RP)_` +
        (outcome.bystanderReward > 0 ? `\n• *Hero Tip :*  +\`${formatCash(outcome.bystanderReward)}\`` : "");
      return { executed: true, metadata: await msg.reply(text) };
    },
  ),

  cmd(
    {
      name: "abort",
      alias: ["cancelrob", "abortheist"],
      category: "economy",
      react: "🏃",
      usage: "[heistId]",
      desc: "Immediately cancel your active heist (5% bailout fee, light tool wear, 0% damage to target bank).",
    },
    async (_c, msg, { args }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await abortHeist({
        platform: PLATFORM,
        robberId: selfId,
        heistId: args[0]?.trim().toUpperCase() || null,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Cannot Abort*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `🏃 *Heist Aborted!*  \`${res.heist.heistId}\`\n\n` +
            `• *Target :*  ${res.heist.targetName} _(0% vault damage)_\n` +
            `• *Bailout Fee :*  -\`${formatCash(res.outcome.bailoutFee)}\`\n` +
            `• *Wallet :*  \`${formatCash(res.outcome.robberWallet)}\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "sabotage",
      alias: ["weaken"],
      category: "economy",
      react: "💣",
      usage: "@user | reply",
      desc: "Spend 1× EMP Charge or 2× Smoke Bomb to weaken another player's Bank Integrity.",
    },
    async (_c, msg) => {
      const target = resolveWaTarget(msg);
      if (!target) return { executed: false, metadata: await msg.reply("❗ Tag or reply to a player to sabotage their bank!") };
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await sabotageBank({
        platform: PLATFORM,
        attackerId: selfId,
        attackerName: msg.pushName || `@${selfId}`,
        targetId: target.id,
        targetName: target.name,
        chatId: msg.chat,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Sabotage Failed*\n\n> _${res.reason}_`) };
      const d = res.details;
      return {
        executed: true,
        metadata: await msg.reply(
          `💣 *VAULT SABOTAGED!*\n\n` +
            `• *Attacker :*  @${d.attackerId}\n` +
            `• *Target :*  @${d.targetId}\n` +
            `• *Used :*  ${d.usedItem}\n` +
            `• *Integrity :*  -${d.damage}% → \`${buildIntegrityBar(d.integrity)}\`` +
            (d.breached ? `\n\n> ⚠️ *VAULT BREACHED!* Defends 1 tier weaker until repaired!` : ""),
          { mentions: [msg.sender, target.jid] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "heists",
      alias: ["activeheists"],
      category: "economy",
      react: "🕵️",
      desc: "View active incoming & outgoing heists with live timers.",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const { outgoing, incoming } = await getActiveHeistsForUser(PLATFORM, selfId);
      const notices = await flushNoticesWa(selfId);
      const now = Date.now();
      const lines = [`🎭 *ACTIVE BANK HEISTS*`, ""];

      if (incoming.length > 0) {
        lines.push(`🚨 *INCOMING ATTACKS*`);
        for (const h of incoming) {
          lines.push(`> \`${h.heistId}\` • Robber: ${h.robberName} • Left: \`${formatDurationCompact(h.endsAt - now)}\``);
        }
        lines.push("");
      }
      if (outgoing.length > 0) {
        lines.push(`🎯 *YOUR OUTGOING HEISTS (${outgoing.length}/${ECONOMY_RULES.MAX_CONCURRENT_HEISTS})*`);
        for (const h of outgoing) {
          lines.push(`> \`${h.heistId}\` • Target: ${h.targetName} (Lv.${h.bankLevel}) • Left: \`${formatDurationCompact(h.endsAt - now)}\``);
        }
        lines.push("");
      }
      if (incoming.length === 0 && outgoing.length === 0) {
        lines.push("> _No active heists right now._");
      }

      let footer = "";
      if (outgoing.length > 0 || incoming.length > 0) {
        footer = `\n\n_*Reply with a number below:*_`;
        if (outgoing.length > 0) footer += `\n\`1️⃣\` Abort \`${outgoing[0].heistId}\``;
        if (incoming.length > 0) footer += `\n\`2️⃣\` Catch \`${incoming[0].heistId}\``;
        footer += `\n\n> _qa3#49_`;
      }
      return { executed: true, metadata: await msg.reply(lines.join("\n").trim() + notices + footer) };
    },
  ),

  cmd(
    {
      name: "heistkit",
      alias: ["gear", "tools"],
      category: "economy",
      react: "🧰",
      usage: "[upgrade|repair <num|tool>]",
      desc: "Inspect, upgrade, and repair your heist tools & consumables.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const sub = String(args[0] || "").toLowerCase();
      if ((sub === "upgrade" || sub === "up") && args[1]) {
        const res = await upgradeHeistTool(PLATFORM, selfId, args[1]);
        if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Upgrade Failed*\n\n> _${res.reason}_`) };
        return { executed: true, metadata: await msg.reply(`⬆️ *${res.def.icon} ${res.def.name} → Lv.${res.tool.level}!*\n\n• *Cost :* \`${formatCash(res.cost)}\` • *Durability :* \`100%\``) };
      }
      if ((sub === "repair" || sub === "fix") && args[1]) {
        const res = await repairHeistTool(PLATFORM, selfId, args[1]);
        if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Repair Failed*\n\n> _${res.reason}_`) };
        return { executed: true, metadata: await msg.reply(`🔧 *${res.def.icon} ${res.def.name} Repaired (+${res.restored}%)!*\n\n• *Cost :* \`${formatCash(res.cost)}\``) };
      }

      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const lines = [`🧰 *HEIST KIT & LOADOUT*`, `💵 *Wallet :*  \`${formatCash(snap.wallet)}\``, "", `*Durable Tools*`];
      if (snap.tools.length === 0) {
        lines.push("> _No tools owned yet. Buy a Lockpick Set in /shop tools!_");
      } else {
        snap.tools.forEach((t, idx) => {
          const def = HEIST_TOOLS[t.id];
          const upCost = computeToolUpgradeCost(t.id, t.level);
          const repCost = computeToolRepairCost(t.id, t.durability);
          const status = t.busyHeistId ? `🔒 Locked (${t.busyHeistId})` : t.durability <= 0 ? "❌ BROKEN" : `🟢 ${t.durability}%`;
          const extras = [upCost ? `Up: ${formatCash(upCost)}` : "MAX", repCost > 0 ? `Fix: ${formatCash(repCost)}` : ""].filter(Boolean).join(" • ");
          lines.push(`*${idx + 1}.* ${def.icon} *${def.name}*  \`Lv.${t.level}\`  •  ${status}\n> _${extras}_`);
        });
      }
      lines.push("", `*Consumable Gear*`);
      for (const [id, meta] of Object.entries(HEIST_CONSUMABLES)) {
        lines.push(`• ${meta.icon} ${meta.name}:  \`×${snap.consumables[id] || 0}\``);
      }
      lines.push("", `> _Upgrade: \`${prefix}heistkit upgrade 1\`  •  Repair: \`${prefix}heistkit repair 1\`_`);
      return { executed: true, metadata: await msg.reply(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "shop",
      alias: ["market"],
      category: "economy",
      react: "🛍️",
      usage: "[tools|gear|materials|boxes]",
      desc: "Browse & buy Heist Tools, Gear, Vault Materials, and Mystery Boxes.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const cats = getShopCategories();
      const raw = String(args[0] || "").toLowerCase();
      const tab = raw === "gear" ? "consumables" : raw;

      if (!tab || !cats[tab]) {
        const snap = await getEconomySnapshot(PLATFORM, selfId);
        return {
          executed: true,
          metadata: await msg.reply(
            `🛍️ *ECONOMY SHOP*\n` +
              `💵 *Wallet :*  \`${formatCash(snap.wallet)}\`\n\n` +
              `_*Reply with a number below to browse:*_\n` +
              `\`1️⃣\` 🧰 Heist Tools\n` +
              `\`2️⃣\` 💣 Heist Gear (Consumables)\n` +
              `\`3️⃣\` ⛏️ Vault Materials (Ores)\n` +
              `\`4️⃣\` 🎁 Mystery Boxes\n\n` +
              `> _Or run \`${prefix}buy <item> [qty]\`_\n> _qa3#50_`,
          ),
        };
      }

      const cat = cats[tab];
      const snap = await getEconomySnapshot(PLATFORM, selfId);
      const lines = [
        `🛍️ *ECONOMY SHOP*  •  ${cat.icon} *${cat.title.toUpperCase()}*`,
        `💵 *Wallet :*  \`${formatCash(snap.wallet)}\``,
        "",
      ];
      cat.items.forEach((it, idx) => {
        const owned =
          it.kind === "tool"
            ? snap.tools.filter((t) => t.id === it.id).length
            : it.kind === "consumable"
              ? snap.consumables[it.id] || 0
              : it.kind === "material"
                ? snap.materials[it.id] || 0
                : snap.boxes[it.id] || 0;
        const capNote = it.kind === "tool" ? `/${ECONOMY_RULES.MAX_COPIES_PER_TOOL}` : "";
        lines.push(`*${idx + 1}.* ${it.icon} \`${it.id}\`  —  *${formatCash(it.price)}*  _(Owned: ${owned}${capNote})_`);
        lines.push(`> _${it.desc}_`, "");
      });
      lines.push(
        `_*Reply with item number (e.g. \`1\` or \`1 5\` for qty 5):*_`,
        `> _Or run \`${prefix}buy <item> [qty]\`_`,
        `> _qa3#51_`,
      );
      return { executed: true, metadata: await msg.reply(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "buy",
      category: "economy",
      react: "🛒",
      usage: "<item> [qty]",
      desc: "Purchase any tool, heist consumable, material, or mystery box from /shop.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) return { executed: false, metadata: await msg.reply(`🛒 *Usage :* \`${prefix}buy <item> [qty]\` _(browse with \`${prefix}shop\`)_`) };
      const res = await buyShopItem(PLATFORM, selfId, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Purchase Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `🛒 *Purchase Complete!*  \`${res.txId}\`\n\n• *Item :*  ${res.qty}× ${res.item.icon} ${res.item.name}\n• *Spent :*  -\`${formatCash(res.totalCost)}\`\n• *Wallet :*  \`${formatCash(res.wallet)}\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "sell",
      category: "economy",
      react: "💱",
      usage: "<item> [qty]",
      desc: "Sell owned materials, gear, boxes, or idle tools for Cash.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) return { executed: false, metadata: await msg.reply(`💱 *Usage :* \`${prefix}sell <item> [qty]\``) };
      const res = await sellShopItem(PLATFORM, selfId, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Sale Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `💱 *Sold!*  \`${res.txId}\`\n\n• *Item :*  ${res.qty}× ${res.item.icon} ${res.item.name}\n• *Earned :*  +\`${formatCash(res.payout)}\`\n• *Wallet :*  \`${formatCash(res.wallet)}\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "daily",
      alias: ["claim", "dailyclaim", "checkin"],
      category: "economy",
      react: "🎁",
      desc: "Claim your strictly once-per-day reward (Cash, EXP, RP, Materials & Streak Milestones).",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await claimDaily(PLATFORM, selfId);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`⏳ *Daily Already Claimed*\n\n> _${res.reason}_`) };
      const itemLines = res.items.map((it) => `• +${it.amount}× ${it.icon} ${it.name}`).join("\n");
      const lines = [
        `🎁 *Daily Claimed! — Day ${res.streak} Streak*  \`${res.txId}\``,
        ...(res.milestone ? [`✨ *${res.milestone.label}* unlocked!`] : []),
        "",
        `• *Cash :*  +\`${formatCash(res.cash)}\``,
        `• *Progress :*  +${res.exp} EXP • +${res.rp} RP`,
        itemLines,
        ...(res.debtPaid > 0 ? [`• *Debt Paid Off :*  \`${formatCash(res.debtPaid)}\``] : []),
        "",
        `💵 *Wallet :*  \`${formatCash(res.wallet)}\``,
        `> _Next reset in ${formatDurationCompact(res.nextResetMs)} (00:00 UTC) • Next milestone: Day ${res.nextMilestoneDay}_`,
      ];
      return { executed: true, metadata: await msg.reply(lines.join("\n")) };
    },
  ),

  cmd(
    {
      name: "work",
      category: "economy",
      react: "💼",
      desc: "Work a shift to earn Cash and occasional vault materials (20m cooldown).",
    },
    async (_c, msg) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await doWork(PLATFORM, selfId);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`⏳ *Shift Cooldown*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `💼 *Shift Complete!*  \`${res.txId}\`\n_Role: ${res.job}_\n\n` +
            `• *Earned :*  +\`${formatCash(res.cash)}\`` +
            (res.bonusMat ? `\n• *Bonus Drop :*  +${res.bonusMat.amount}× ${res.bonusMat.icon} ${res.bonusMat.name}` : "") +
            `\n• *Wallet :*  \`${formatCash(res.wallet)}\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "open",
      alias: ["unbox"],
      category: "economy",
      react: "📦",
      usage: "<common|rare|epic|premium|mythic> [qty]",
      desc: "Open owned Mystery Boxes for Cash, vault materials, and heist gear.",
    },
    async (_c, msg, { args, prefix }) => {
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      if (!args[0]) return { executed: false, metadata: await msg.reply(`📦 *Usage :* \`${prefix}open <common|rare|epic|premium|mythic> [qty]\``) };
      const res = await openMysteryBox(PLATFORM, selfId, args[0], args[1] || 1);
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Cannot Open Box*\n\n> _${res.reason}_`) };
      const lootText = res.lootList.map((l) => `• +${l.amount}× ${l.icon} ${l.name}`).join("\n");
      return {
        executed: true,
        metadata: await msg.reply(
          `🎉 *Opened ${res.qty}× ${res.item.icon} ${res.item.name}!*\n\n• +\`${formatCash(res.totalCash)}\`\n${lootText}\n\n💵 *Wallet :*  \`${formatCash(res.wallet)}\``,
        ),
      };
    },
  ),

  cmd(
    {
      name: "pay",
      alias: ["transfer", "givecash"],
      category: "economy",
      react: "💸",
      usage: "@user <amount>",
      desc: "Send Cash from your Wallet to another player (1.0% transfer tax).",
    },
    async (_c, msg, { args, prefix }) => {
      const target = resolveWaTarget(msg);
      const amountToken = args.find((a) => !a.startsWith("@")) || args[args.length - 1];
      if (!target || !amountToken) {
        return { executed: false, metadata: await msg.reply(`💸 *Usage :* \`${prefix}pay @user <amount>\` _(or reply with \`${prefix}pay <amount>\`)_`) };
      }
      const selfId = msg.senderLidNum || String(msg.sender).split("@")[0];
      const res = await transferCash(PLATFORM, selfId, target.id, amountToken, {
        fromName: msg.pushName || `@${selfId}`,
        toName: target.name,
      });
      if (!res.ok) return { executed: false, metadata: await msg.reply(`❌ *Transfer Failed*\n\n> _${res.reason}_`) };
      return {
        executed: true,
        metadata: await msg.reply(
          `💸 *Transfer Sent!*  \`${res.txId}\`\n\n• *To :*  @${target.id}\n• *Delivered :*  +\`${formatCash(res.net)}\` _(1% tax: ${formatCash(res.tax)})_\n• *Your Wallet :*  \`${formatCash(res.senderWallet)}\``,
          { mentions: [target.jid] },
        ),
      };
    },
  ),

  cmd(
    {
      name: "richest",
      alias: ["lb", "leaderboard", "top", "glb"],
      category: "economy",
      react: "🏆",
      usage: "[global|ttt|local]",
      desc: "View Global (WA + TG + Web) & Local Leaderboards for Net Worth and Tic-Tac-Toe ELO.",
    },
    async (_c, msg, { args }) => {
      const raw = String(args[0] || "").toLowerCase().replace(/^--/, "");
      const tab = raw === "local" ? "local" : raw === "ttt" ? "ttt" : "global";
      const medals = ["🥇", "🥈", "🥉"];
      const footer = `\n\n_*Switch leaderboard:*_\n\`1️⃣\` 🌍 Global Cash   \`2️⃣\` 🧮 Global TTT   \`3️⃣\` 🏠 Local\n\n> _qa3#57_`;

      if (tab === "local") {
        const board = await getRichestLeaderboard(PLATFORM, 10);
        const rows = board.length
          ? board.map((u, idx) => `${medals[idx] || `${idx + 1}.`} *${u.name}* — \`${formatCash(u.netWorth)}\` _(Vault Lv.${u.bankLevel})_`)
          : ["_No local players on the leaderboard yet._"];
        return { executed: true, metadata: await msg.reply(`🏆 *LOCAL RICHEST PLAYERS*\n\n${rows.join("\n")}${footer}`) };
      }

      const mode = tab === "ttt" ? "ttt" : "networth";
      const res = await fetchGlobalLeaderboard({ type: mode, limit: 10 });
      if (!res.ok || !Array.isArray(res.data?.entries)) {
        const local = await getRichestLeaderboard(PLATFORM, 10);
        const rows = local.length
          ? local.map((u, idx) => `${medals[idx] || `${idx + 1}.`} *${u.name}* — \`${formatCash(u.netWorth)}\``)
          : ["_No local entries yet._"];
        return {
          executed: true,
          metadata: await msg.reply(
            `🌍 *GLOBAL LEADERBOARD (LOCAL FALLBACK)*\n\n${rows.join("\n")}\n\n> _WebX Hub offline (${res.error || "unreachable"}). Showing local rankings._${footer}`,
          ),
        };
      }

      const entries = res.data.entries;
      const rows = entries.length
        ? entries.map((e, idx) => {
            const badge = formatPlatformBadge(e.platform);
            const stat =
              mode === "ttt"
                ? `\`${e.elo ?? 1000} ELO\` _(${e.wins || 0}W/${e.losses || 0}L)_`
                : `\`${formatCash(e.netWorth || 0)}\` _(Lv.${e.bankLevel || 1})_`;
            return `${medals[idx] || `${idx + 1}.`} ${badge} *${e.name || e.playerKey}* — ${stat}`;
          })
        : [mode === "ttt" ? "_No global Tic-Tac-Toe matches yet. Play .ttt to claim #1!_" : "_No global vaults synced yet. Run .bank to appear here!_"];
      return {
        executed: true,
        metadata: await msg.reply(
          `🌍 *${mode === "ttt" ? "GLOBAL TIC-TAC-TOE ELO" : "GLOBAL RICHEST VAULTS"}*\n\n${rows.join("\n")}\n\n> _Live Web Leaderboard: ${getWebXHubUrl()}/games/_${footer}`,
        ),
      };
    },
  ),
];
