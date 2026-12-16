/*
 * RETRA Pools (beta)
 * Stock/USDG Uniswap v4 pools whose fee and limits follow the New York exchange session (RetraSessionHook).
 * This page reads everything live from Robinhood Chain: the session clock and rules from the hook, each pool's
 * Chainlink and pool price, depth, and the per-session LP statistics from the hook's SessionSwap events.
 * Adding and withdrawing liquidity go through Uniswap's own PositionManager, signed in the visitor's wallet.
 * Pool list: retra-pools.json, written by contracts/scripts/deploy-pools.js.
 */
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  defineChain,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  parseAbi,
  parseAbiParameters,
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { BLOCKSCOUT_API, CHAIN, CONTRACTS } from "./chain.js?v=6";
import { chainTransport } from "./rpc.js?v=2";
import { PERMIT2, UNIVERSAL_ROUTER, buildRouteCalldata, erc20Abi, permit2Abi } from "./swap-tx.js?v=10";
import * as lpTx from "./lp-tx.js?v=5";
import { walletProblem } from "./wallet-errors.js?v=1";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const STR = {
  en: {
    title: "Pools that keep market hours",
    sub: "Stock-token / USDG pools on Uniswap v4. A RETRA hook reads the New York exchange session before every swap: cheapest fee in regular hours, higher when the market is thin or closed, swap caps in USDG, and while the Chainlink price is live, no swap may push the pool far from it. Your liquidity stays in Uniswap's PoolManager and can always be withdrawn.",
    beta: "Beta · start small",
    loading: "Reading the pools from Robinhood Chain…",
    notDeployed: "RETRA Pools are not deployed yet. This page fills in by itself once they are.",
    err: "Couldn't read the pools from the chain. Trying again shortly.",
    updated: (t) => `Live from Robinhood Chain · updated ${t}`,
    sessions: ["Closed", "Overnight", "Pre-market", "Regular", "After-hours"],
    now: "Session now (New York)",
    feeNow: (f) => `Fee now: ${f}`,
    paused: "Swaps are paused by the owner. Adding and withdrawing liquidity still work.",
    liveCount: (a, b) => `${a} of ${b} Chainlink prices live`,
    rulesTitle: "Rules per session",
    rulesFine: "Caps are in USDG. The window is the clock hour; when closed it is the whole day. The price band applies only while the Chainlink price is live: a swap may not leave the pool further than this from it (unless it moves the price closer). If a price is stale or paused, that pool uses the closed rules.",
    hSession: "Session",
    hFee: "LP fee",
    hPerSwap: "Max per swap",
    hWindow: "Max per window",
    hBand: "Price band",
    off: "off",
    noCap: "no cap",
    listTitle: "All RETRA pools",
    listFine: "Depth is the active liquidity at the current price, shown as the USDG side of an equal full-range pool (so a range position counts for more than the money in it). Prices: Chainlink (already includes Robinhood's corporate-action multiplier) next to the pool's own price.",
    hPool: "Pool",
    hChainlink: "Chainlink",
    hPoolPrice: "Pool price",
    hDiff: "Diff",
    hDepth: "Depth (USDG side)",
    hNow: "Now",
    stale: "price stale",
    age: (h) => (h >= 24 ? `${(h / 24).toFixed(1)} d old` : `${Math.round(h)} h old`),
    empty: "empty",
    addTitle: "Add liquidity",
    addBeta: "Start small",
    pool: "Pool",
    usdgSide: "USDG you put in",
    addFine: "You put in the USDG amount above plus stock tokens of about the same value, and receive a Uniswap position NFT. A price range (±10% or ±25% around the current pool price) makes the same money work like a much bigger full-range position, so a small amount is enough for swaps to go through. It earns fees only while the price stays inside the range: if the price leaves it, your position turns fully into one of the two tokens and waits until the price comes back or you withdraw. Full range always earns, but needs far more money for the same depth. Up to 1% more is allowed if the price moves before your transaction lands. Liquidity can lose value; this code is new and may have bugs.",
    range: "Price range",
    rangeFull: "Full range",
    rangeRow: "Price range",
    rangeAll: "Every price (full range)",
    rangeVal: (lo, hi, sym) => `$${lo} – $${hi} per ${sym}`,
    depthRow: "Works like",
    depthVal: (x, usd) => `≈ ${x}× more · a ${usd} USDG full-range position`,
    devRow: "Pool price vs Chainlink",
    roomRow: "Largest swap after this",
    roomVal: (b, s) => `buy ≈ ${b} · sell ≈ ${s} USDG`,
    devWarn: (d) => `This pool's price is ${d}% away from the Chainlink price. Traders can trade it back toward the real price at your expense. A pool within 2% is safer; the list above shows the difference for each pool.`,
    devConfirm: (d) => `The pool price is ${d}% away from the Chainlink price. Traders will likely buy from you at the old price and you lose the difference. Add liquidity anyway?`,
    btnBuy: (amt, sym) => `Buy ${amt} ${sym} in Swap`,
    btnFit: (amt) => `Use ${amt} USDG (what you have)`,
    buyNote: (sym) => `Opening Swap with the missing ${sym} filled in. Come back to Pools after the swap.`,
    posRange: (lo, hi) => `range $${lo} – $${hi}`,
    posFull: "full range",
    posIn: "in range, earning fees",
    posOut: "out of range, earning no fees until the price comes back",
    youPut: "You put in about",
    youBal: "Your balances",
    stepApprove: (sym) => `Approve ${sym} for Permit2 (only what this needs)`,
    stepPermit: (sym) => `Allow Uniswap's PositionManager to use that ${sym}, for 30 minutes`,
    stepMint: "Simulate, then add liquidity",
    stepRouter: (sym) => `Allow Uniswap's router to use a little ${sym} for the price swap, for 30 minutes`,
    stepSync1: "Set the price, part 1: a tiny position at the Chainlink price",
    stepSync2: "Set the price, part 2: a small swap that moves it there",
    btnRouter: (sym) => `Allow ${sym} for the price swap`,
    btnSync1: "Set the price (1 of 2)",
    btnSync2: "Set the price (2 of 2)",
    syncRow: "To set the price first",
    syncVal: (d) => `${d}, set to about 0% first`,
    syncNote: (d) => `This pool is (almost) empty and its price is ${d}% away from the Chainlink price. The steps below set it right first, so traders can't take the difference from you: usually a tiny position of about 1 USDG, then a swap of some cents. The tiny position stays yours; you can withdraw it later.`,
    synced: "The pool price is set. Next step is ready.",
    devEmpty: "This pool is empty; its price can be set right here while its Chainlink price is live and swaps are not paused.",
    connect: "Connect wallet",
    noWallet: "No wallet found in this browser. On a phone, use the “Open in …” buttons above; on a computer, install OKX Wallet, MetaMask or Rabby.",
    switchNet: "Switch to Robinhood Chain",
    wait: "Waiting for the pool data…",
    low: (sym) => `Not enough ${sym}`,
    btnApprove: (sym) => `Approve ${sym}`,
    btnPermit: (sym) => `Allow ${sym}`,
    btnMint: "Add liquidity",
    bad: "Enter an amount above zero.",
    confirm: "Confirm in your wallet…",
    pending: "Waiting for the transaction on Robinhood Chain…",
    sim: "Simulating on-chain…",
    simFail: (why) => `It would fail on-chain, so nothing was sent: ${why}.`,
    rejected: "Cancelled in your wallet. Nothing was sent.",
    open: "Your wallet already has a request open. Open the wallet to finish or cancel it.",
    slow: "Sent, but not confirmed yet. It can still go through, so check the transaction before you try again.",
    gas: "Not enough ETH for the network fee. Nothing was sent. Add a little ETH on Robinhood Chain and try again.",
    wallet: "Your wallet lost its connection. Open it, or reload this page, and try again.",
    failed: "The transaction failed on-chain. Only the network fee was spent.",
    stepDone: "Done. Next step is ready.",
    added: "Liquidity added. Your position is listed on the right.",
    tx: "View transaction ↗",
    mineTitle: "Your RETRA positions",
    mineConnect: "Connect your wallet to see your positions.",
    mineNone: "No RETRA positions in this wallet yet.",
    mineLoading: "Looking for your positions…",
    withdraw: "Withdraw all",
    withdrawn: "Withdrawn. The tokens are back in your wallet.",
    posLine: (id, a, b) => `#${id} · about ${a} + ${b}`,
    statsTitle: "What LPs earned, per session",
    statsFine: "From the hook's SessionSwap events: volume is the USDG side of each swap, LP fees are volume × the fee charged (an estimate; the fee is paid in the token sold).",
    statsNone: "No swaps in RETRA pools yet.",
    hSwaps: "Swaps",
    hVolume: "Volume (USDG)",
    hEarned: "LP fees (≈ USDG)",
    total: "Total",
  },
};
const lang = "en"; // the site is English only
const t = (k, ...a) => {
  const v = STR.en[k];
  return typeof v === "function" ? v(...a) : v;
};
const num = (x, d = 2) => (Number.isFinite(x) ? x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—");
const pct = (pips) => `${+(Number(pips) / 10000).toFixed(4)}%`;
const usd = (raw) => num(Number(formatUnits(BigInt(raw), 6)), 2);

const chain = defineChain({
  id: CHAIN.id,
  name: CHAIN.name,
  nativeCurrency: CHAIN.nativeCurrency,
  rpcUrls: { default: { http: [CHAIN.rpc] } },
  contracts: { multicall3: { address: CONTRACTS.multicall3 } },
});
const client = createPublicClient({
  chain,
  transport: chainTransport(),
});
const hookAbi = parseAbi([
  "function rules(uint8 session) view returns ((uint24 fee, uint16 maxDeviationBps, uint64 perSwapCap, uint64 windowCap))",
  "function sessionAt(uint256 t) view returns (uint8 session, uint256 tradingDay)",
  "function status(address stock) view returns (uint8 session, bool priceStale, uint24 fee, uint256 oraclePriceX128, uint256 poolPriceX128, uint256 deviationBps)",
  "function paused() view returns (bool)",
  "event SessionSwap(bytes32 indexed id, uint8 session, bool priceStale, uint256 usdgAmount, uint24 fee)",
]);
const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const svAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
  "function getTickBitmap(bytes32 poolId, int16 tick) view returns (uint256 tickBitmap)",
  "function getTickLiquidity(bytes32 poolId, int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet)",
]);
const posmAbi = parseAbi([
  "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
  "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, uint256 info)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128 liquidity)",
]);
const enc = (types, values) => encodeAbiParameters(parseAbiParameters(types.join(",")), values);

/* ---------- data ---------- */
let cfg = null; // retra-pools.json
const live = { loaded: false, error: false, paused: false, session: null, rules: [], pools: [], updatedAt: null, stats: null };
const usdgIs0 = (p) => p.currency0.toLowerCase() === cfg.usdg.toLowerCase();
const keyOf = (p) => ({ currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks });
const pool = (sym) => live.pools.find((p) => p.symbol === sym);

function usdPerStockFromX128(x, p) {
  const ratio = Number(BigInt(x)) / 2 ** 128; // currency1 per currency0, raw units
  if (!(ratio > 0)) return NaN;
  return (usdgIs0(p) ? 1 / ratio : ratio) * 10 ** (p.decimals - 6);
}

async function load() {
  if (!cfg) {
    try {
      // Revalidate every time, so a 404 cached from before the deploy can't stick.
      const res = await fetch("retra-pools.json?v=1", { cache: "no-cache", headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (res.status === 404) {
        live.notDeployed = true;
        return render();
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      cfg = await res.json();
      live.notDeployed = false;
    } catch (e) {
      live.error = true;
      return render();
    }
  }
  try {
    const now = BigInt(Math.floor(Date.now() / 1000));
    const H = cfg.hook;
    const res = await client.multicall({
      allowFailure: true,
      batchSize: 32768,
      contracts: [
        ...[0, 1, 2, 3, 4].map((i) => ({ address: H, abi: hookAbi, functionName: "rules", args: [i] })),
        { address: H, abi: hookAbi, functionName: "sessionAt", args: [now] },
        { address: H, abi: hookAbi, functionName: "paused" },
        ...cfg.pools.flatMap((p) => [
          { address: H, abi: hookAbi, functionName: "status", args: [p.token] },
          { address: CONTRACTS.stateView, abi: svAbi, functionName: "getSlot0", args: [p.poolId] },
          { address: CONTRACTS.stateView, abi: svAbi, functionName: "getLiquidity", args: [p.poolId] },
          // The last Chainlink price itself, so it can be shown (with its age) even when it is too old to trade on.
          { address: p.feed, abi: feedAbi, functionName: "latestRoundData" },
          { address: p.feed, abi: feedAbi, functionName: "decimals" },
        ]),
      ],
    });
    // multicall reports a lost connection as failed calls; without this the table would show dashes as if they were read.
    if (res.every((r) => r.status !== "success")) throw res[0].error;
    const ok = (r) => (r.status === "success" ? r.result : null);
    live.rules = res.slice(0, 5).map(ok);
    const s = ok(res[5]);
    live.session = s ? Number(s[0]) : null;
    live.paused = !!ok(res[6]);
    const list = cfg.pools.map((p, i) => {
      const st = ok(res[7 + 5 * i]);
      const slot = ok(res[8 + 5 * i]);
      const liq = ok(res[9 + 5 * i]);
      const round = ok(res[10 + 5 * i]);
      const fdec = ok(res[11 + 5 * i]);
      return {
        ...p,
        feedPrice: round && fdec !== null && round[1] > 0n ? Number(formatUnits(round[1], Number(fdec))) : NaN,
        feedAgeH: round ? (Date.now() / 1000 - Number(round[3])) / 3600 : NaN,
        status: st && { session: Number(st[0]), stale: st[1], fee: Number(st[2]), oracleX128: st[3], poolX128: st[4], devBps: st[5] },
        sqrtP: slot ? slot[0] : null,
        tick: slot ? Number(slot[1]) : null,
        liquidity: liq ?? 0n,
      };
    });
    const firstLoad = !live.loaded;
    live.pools = list;
    live.loaded = true;
    live.error = false;
    live.updatedAt = new Date();
    if (firstLoad && !add.touched) {
      const best = live.pools.map((p) => [p, Math.abs(devPct(p))]).filter(([, d]) => Number.isFinite(d)).sort((a, b) => a[1] - b[1])[0];
      if (best) add.symbol = best[0].symbol;
      if ($("#poolsToken").options.length) $("#poolsToken").value = add.symbol;
    }
    if (firstLoad) render(); // the table first; the add form can wait for the extra reads
    for (let sym = null; sym !== add.symbol; ) await loadTicks(pool((sym = add.symbol))); // again if the visitor switched meanwhile
  } catch (e) {
    console.error("RETRA pools: read failed", e);
    live.error = true;
  }
  render();
  refreshAdd();
}

/** Per-session LP statistics from the hook's SessionSwap events (Blockscout logs API, newest first, up to 1000). */
async function loadStats() {
  if (!cfg) return;
  const agg = { bySession: new Map(), byPool: new Map(), swaps: 0 };
  try {
    let next = null;
    for (let page = 0; page < 20; page++) {
      const url = new URL(`${BLOCKSCOUT_API}/addresses/${cfg.hook}/logs`);
      if (next) Object.entries(next).forEach(([k, v]) => url.searchParams.set(k, v));
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      for (const item of json.items || []) {
        let ev;
        try {
          ev = decodeEventLog({ abi: hookAbi, data: item.data, topics: (item.topics || []).filter(Boolean) });
        } catch (e) {
          continue;
        }
        if (ev.eventName !== "SessionSwap") continue;
        const { id, session, usdgAmount, fee } = ev.args;
        const earned = (usdgAmount * BigInt(fee)) / 1_000_000n;
        for (const [map, k] of [[agg.bySession, Number(session)], [agg.byPool, id.toLowerCase()]]) {
          const cur = map.get(k) || { swaps: 0, volume: 0n, earned: 0n };
          cur.swaps += 1;
          cur.volume += usdgAmount;
          cur.earned += earned;
          map.set(k, cur);
        }
        agg.swaps += 1;
      }
      next = json.next_page_params;
      if (!next) break;
    }
    live.stats = agg;
  } catch (e) {
    console.error("RETRA pools: stats failed", e);
    live.stats = live.stats || null;
  }
  renderStats();
}

/* ---------- render ---------- */
function renderStatic() {
  $$("[data-pi18n]").forEach((el) => (el.textContent = t(el.dataset.pi18n)));
}

function render() {
  renderStatic();
  const status = $("#poolsStatus");
  if (live.notDeployed) {
    status.textContent = t("notDeployed");
    $("#poolsClock").innerHTML = "";
    $("#poolsRules").innerHTML = "";
    $("#poolsList").innerHTML = "";
    $("#poolsBtn").disabled = true;
    return;
  }
  if (!live.loaded) {
    status.textContent = live.error ? t("err") : t("loading");
    return;
  }
  const time = live.updatedAt.toLocaleTimeString(`${lang}-US`, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  status.textContent = live.error ? t("err") : t("updated", time);

  // Clock card.
  const names = t("sessions");
  const sess = live.session;
  const rule = sess !== null ? live.rules[sess] : null;
  const liveCount = live.pools.filter((p) => p.status && !p.status.stale && p.status.session !== 0).length;
  $("#poolsClock").innerHTML = `
    <span class="mono muted">${esc(t("now"))}</span>
    <strong class="pools__session pools__session--${sess ?? 0}">${esc(sess !== null ? names[sess] : "—")}</strong>
    <span class="mono">${esc(rule ? t("feeNow", pct(rule.fee)) : "")}</span>
    <span class="mono muted">${esc(sess !== null && sess !== 0 ? t("liveCount", liveCount, live.pools.length) : "")}</span>
    ${live.paused ? `<p class="swap__msg" data-tone="warn">${esc(t("paused"))}</p>` : ""}`;

  // Rules table (sessions in day order).
  const order = [2, 3, 4, 1, 0];
  $("#poolsRules").innerHTML =
    `<thead><tr><th>${esc(t("hSession"))}</th><th>${esc(t("hFee"))}</th><th>${esc(t("hPerSwap"))}</th><th>${esc(t("hWindow"))}</th><th>${esc(t("hBand"))}</th></tr></thead><tbody>` +
    order
      .map((i) => {
        const r = live.rules[i];
        if (!r) return "";
        const cap = (v) => (BigInt(v) === 0n ? t("noCap") : `${usd(v)} USDG`);
        return `<tr class="${i === sess ? "is-now" : ""}"><td>${esc(names[i])}</td><td class="mono">${pct(r.fee)}</td><td class="mono">${esc(cap(r.perSwapCap))}</td><td class="mono">${esc(cap(r.windowCap))}</td><td class="mono">${r.maxDeviationBps ? `±${Number(r.maxDeviationBps) / 100}%` : esc(t("off"))}</td></tr>`;
      })
      .join("") +
    "</tbody>";

  // Pools table.
  $("#poolsList").innerHTML =
    `<thead><tr><th>${esc(t("hPool"))}</th><th>${esc(t("hChainlink"))}</th><th>${esc(t("hPoolPrice"))}</th><th>${esc(t("hDiff"))}</th><th>${esc(t("hDepth"))}</th><th>${esc(t("hNow"))}</th></tr></thead><tbody>` +
    live.pools
      .map((p) => {
        const st = p.status;
        const oracle = st && st.oracleX128 > 0n ? usdPerStockFromX128(st.oracleX128, p) : p.feedPrice;
        const age = Number.isFinite(p.feedAgeH) && p.feedAgeH >= 1 ? ` <span class="muted">· ${esc(t("age", p.feedAgeH))}</span>` : "";
        const poolPx = p.sqrtP ? lpTx.usdgPerStock({ sqrtPriceX96: p.sqrtP, usdgIs0: usdgIs0(p), stockDecimals: p.decimals }) : NaN;
        const depth = p.liquidity > 0n && p.sqrtP ? (usdgIs0(p) ? (p.liquidity * lpTx.Q96) / p.sqrtP : (p.liquidity * p.sqrtP) / lpTx.Q96) : 0n;
        const diff = st && st.oracleX128 > 0n ? `${(Number(st.devBps) / 100).toFixed(2)}%` : "—";
        const nowTxt = st ? `${names[st.session]} · ${pct(st.fee)}${st.stale ? ` · ${t("stale")}` : ""}` : "—";
        return `<tr>
          <td><strong>${esc(p.symbol)}</strong> <span class="muted">/ USDG</span></td>
          <td class="mono">${Number.isFinite(oracle) ? "$" + num(oracle) + age : "—"}</td>
          <td class="mono">${p.liquidity > 0n && Number.isFinite(poolPx) ? "$" + num(poolPx) : `<span class="muted">${esc(t("empty"))}</span>`}</td>
          <td class="mono">${p.liquidity > 0n ? esc(diff) : "—"}</td>
          <td class="mono">${depth > 0n ? usd(depth) : "0"}</td>
          <td class="mono${st && st.stale ? " warn" : ""}">${esc(nowTxt)}</td>
        </tr>`;
      })
      .join("") +
    "</tbody>";

  // Pool picker for "Add liquidity".
  const sel = $("#poolsToken");
  if (!sel.options.length) {
    sel.innerHTML = live.pools.map((p) => `<option value="${esc(p.symbol)}">${esc(p.symbol)} / USDG · ${esc(p.name)}</option>`).join("");
    sel.value = add.symbol;
  }
  renderAdd();
  renderMine();
  renderStats();
}

function renderStats() {
  const box = $("#poolsStats");
  if (!box || !cfg) return;
  const s = live.stats;
  if (!s || !s.swaps) {
    box.innerHTML = `<tbody><tr><td class="muted">${esc(t("statsNone"))}</td></tr></tbody>`;
    return;
  }
  const names = t("sessions");
  const row = (label, v) => `<tr><td>${esc(label)}</td><td class="mono">${v.swaps}</td><td class="mono">${usd(v.volume)}</td><td class="mono">${usd(v.earned)}</td></tr>`;
  const total = { swaps: 0, volume: 0n, earned: 0n };
  for (const v of s.bySession.values()) {
    total.swaps += v.swaps;
    total.volume += v.volume;
    total.earned += v.earned;
  }
  const perPool = live.pools
    .map((p) => [p.symbol, s.byPool.get(String(p.poolId).toLowerCase())])
    .filter(([, v]) => v)
    .map(([sym, v]) => row(`${sym} / USDG`, v))
    .join("");
  box.innerHTML =
    `<thead><tr><th>${esc(t("hSession"))}</th><th>${esc(t("hSwaps"))}</th><th>${esc(t("hVolume"))}</th><th>${esc(t("hEarned"))}</th></tr></thead><tbody>` +
    [2, 3, 4, 1, 0].filter((i) => s.bySession.get(i)).map((i) => row(names[i], s.bySession.get(i))).join("") +
    row(t("total"), total).replace("<tr>", '<tr class="is-total">') +
    perPool +
    "</tbody>";
}

/* =========================================================
   Wallet, add liquidity, withdraw
   ========================================================= */
const wallet = () => window.ethereum;
const walletClient = () => (wallet() ? createWalletClient({ chain, transport: custom(wallet()) }) : null);
const add = { symbol: "AAPL", amount: "50", range: 10, touched: false, account: null, chainOk: null, info: null, busy: false, msg: "", args: [], tone: "", tx: null };
const mine = { loading: false, list: null, busy: null };
let addSeq = 0;

function say(msg, tone = "", tx = null, args = []) {
  Object.assign(add, { msg, tone, tx, args });
  renderAdd();
}
const msgText = () => (add.msg && STR.en[add.msg] !== undefined ? t(add.msg, ...add.args) : add.msg);

/** Pool price minus Chainlink price, in % of the Chainlink price (signed), or NaN. */
function devPct(p) {
  const st = p.status;
  const oracle = st && st.oracleX128 > 0n ? usdPerStockFromX128(st.oracleX128, p) : p.feedPrice;
  const px = p.sqrtP ? lpTx.usdgPerStock({ sqrtPriceX96: p.sqrtP, usdgIs0: usdgIs0(p), stockDecimals: p.decimals }) : NaN;
  return Number.isFinite(oracle) && oracle > 0 && Number.isFinite(px) ? (px / oracle - 1) * 100 : NaN;
}

/**
 * Largest swap each way (USDG, ≈, fee ignored) that the hook's price band lets through once `addL` liquidity sits in
 * [sqrtLower, sqrtUpper], capped by the session's per-swap cap (formula: lpTx.bandRoom, also used by tools/pools-sim.mjs).
 * null when no band applies right now (price stale, market closed, or band off).
 */
function bandRoom(p, addL, sqrtLower, sqrtUpper) {
  const st = p.status;
  if (!st || st.stale || !(st.oracleX128 > 0n)) return null;
  const r = live.rules[st.session];
  if (!r || !Number(r.maxDeviationBps)) return null;
  const room = lpTx.bandRoom({ sqrtPriceX96: p.sqrtP, liquidity: p.liquidity + addL, usdgIs0: usdgIs0(p), oracleX128: st.oracleX128, maxDeviationBps: r.maxDeviationBps, sqrtLower, sqrtUpper });
  const cap = Number(r.perSwapCap) / 1e6;
  const lim = (x) => (cap > 0 ? Math.min(x / 1e6, cap) : x / 1e6);
  return { buy: lim(room.buy), sell: lim(room.sell) };
}

/** Can this pool's price be set now? Needs a live Chainlink price, swaps not paused, and a price at least 0.5% off. */
function syncWanted(p) {
  const st = p.status;
  return !live.paused && !!p.sqrtP && !!st && !st.stale && st.oracleX128 > 0n && Math.abs(devPct(p)) >= 0.5;
}

/** Read where the pool's positions begin and end between its price and the Chainlink price (for lpTx.syncPlan) into p.nets. */
async function loadTicks(p) {
  if (!p || !syncWanted(p)) return;
  try {
    const sv = { address: CONTRACTS.stateView, abi: svAbi };
    const words = lpTx.syncWords({ tick: p.tick, oracleX128: p.status.oracleX128, spacing: p.tickSpacing });
    const maps = await client.multicall({ allowFailure: false, contracts: words.map((w) => ({ ...sv, functionName: "getTickBitmap", args: [p.poolId, w] })) });
    const ticks = words.flatMap((w, i) => lpTx.ticksInWord(w, maps[i], p.tickSpacing));
    const liq = ticks.length ? await client.multicall({ allowFailure: false, contracts: ticks.map((x) => ({ ...sv, functionName: "getTickLiquidity", args: [p.poolId, x] })) }) : [];
    p.nets = ticks.map((tick, i) => ({ tick, net: liq[i][1] }));
  } catch (e) {
    console.error("RETRA pools: tick read failed", e); // the button waits; the next refresh tries again
  }
}

/** The small transactions that set an (almost) empty pool's price to Chainlink's (lpTx.syncPlan), or null when not needed or not possible. */
function syncFor(p) {
  if (!syncWanted(p) || !p.nets) return null;
  const plan = lpTx.syncPlan({ sqrtPriceX96: p.sqrtP, tick: p.tick, liquidity: p.liquidity, nets: p.nets, oracleX128: p.status.oracleX128, usdgIs0: usdgIs0(p), spacing: p.tickSpacing, feePips: p.status.fee });
  return plan && !plan.tooDeep ? plan : null;
}

/** Amounts for the current pool, USDG input and price range, or null. */
function plan() {
  const p = pool(add.symbol);
  if (!p || !p.sqrtP || p.tick === null) return null;
  let usdgRaw;
  try {
    usdgRaw = parseUnits(String(add.amount || "0"), 6);
  } catch (e) {
    return { bad: true };
  }
  if (usdgRaw <= 0n) return { bad: true };
  const u0 = usdgIs0(p);
  const sync = syncFor(p);
  const sqrtPriceX96 = sync ? sync.sqrtTarget : p.sqrtP;
  const ticks = lpTx.rangeTicks({ tick: sync ? sync.tickTarget : p.tick, pct: add.range, spacing: p.tickSpacing });
  const sqrtLower = lpTx.sqrtAtTick(ticks.tickLower);
  const sqrtUpper = lpTx.sqrtAtTick(ticks.tickUpper);
  const liquidity = lpTx.liquidityForUsdg({ sqrtPriceX96, usdgIs0: u0, usdgAmount: usdgRaw, sqrtLower, sqrtUpper });
  if (liquidity <= 0n) return { bad: true };
  const need = lpTx.amountsForLiquidity({ sqrtPriceX96, liquidity, sqrtLower, sqrtUpper });
  const max0 = lpTx.withSlippage(need.amount0, 100, true);
  const max1 = lpTx.withSlippage(need.amount1, 100, true);
  const fullL = lpTx.liquidityForUsdg({ sqrtPriceX96, usdgIs0: u0, usdgAmount: usdgRaw });
  const px = (tk) => lpTx.usdgPerStock({ sqrtPriceX96: lpTx.sqrtAtTick(tk), usdgIs0: u0, stockDecimals: p.decimals });
  const [priceLo, priceHi] = [px(ticks.tickLower), px(ticks.tickUpper)].sort((a, b) => a - b);
  return {
    p,
    liquidity,
    max0,
    max1,
    ticks,
    full: !add.range,
    depthX: fullL > 0n ? Number(liquidity) / Number(fullL) : 1,
    usdgIn: Number(formatUnits(usdgRaw, 6)),
    priceLo,
    priceHi,
    dev: devPct(p),
    room: bandRoom({ ...p, sqrtP: sqrtPriceX96 }, liquidity, sqrtLower, sqrtUpper),
    sync,
    syncPending: syncWanted(p) && !p.nets,
    usdg: { address: cfg.usdg, symbol: "USDG", decimals: 6, need: u0 ? need.amount0 : need.amount1, max: u0 ? max0 : max1 },
    stock: { address: p.token, symbol: p.symbol, decimals: p.decimals, need: u0 ? need.amount1 : need.amount0, max: u0 ? max1 : max0 },
  };
}

async function refreshChainId() {
  if (!wallet() || !add.account) return (add.chainOk = null);
  try {
    add.chainOk = parseInt(await wallet().request({ method: "eth_chainId" }), 16) === CHAIN.id;
  } catch (e) {
    add.chainOk = null;
  }
}

/**
 * What each token is needed for, raw: `pm` through the PositionManager (the position, plus the tiny one that sets the
 * price unless it is already there), `router` for the price swap, `total` both.
 */
function needs(pl) {
  const of = (isUsdg, max) => {
    const s = pl.sync;
    const pm = max + (s && !s.ready && s.holdsUsdg === isUsdg ? s.amount0Max + s.amount1Max : 0n); // one of the two is 0
    const router = s && s.holdsUsdg !== isUsdg ? s.swapIn : 0n;
    return { pm, router, total: pm + router };
  };
  return { usdg: of(true, pl.usdg.max), stock: of(false, pl.stock.max) };
}
// The Chainlink price can move a little between the steps of a price reset: approve 2% more than planned then.
const spare = (pl, x) => (pl.sync ? (x * 102n) / 100n : x);

async function refreshAdd() {
  const pl = plan();
  if (!add.account || !pl || pl.bad || add.busy) return renderAdd();
  const my = ++addSeq;
  try {
    const PM = CONTRACTS.positionManager;
    const r = await client.multicall({
      allowFailure: false,
      contracts: [
        ...[pl.usdg, pl.stock].flatMap((tk) => [
          { address: tk.address, abi: erc20Abi, functionName: "balanceOf", args: [add.account] },
          { address: tk.address, abi: erc20Abi, functionName: "allowance", args: [add.account, PERMIT2] },
          { address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [add.account, tk.address, PM] },
          { address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [add.account, tk.address, UNIVERSAL_ROUTER] },
        ]),
      ],
    });
    if (my !== addSeq) return;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const n = needs(pl);
    const lacks = ([amount, expiration], need) => need > 0n && (amount < need || BigInt(expiration) <= now + 120n);
    const side = (i, x) => ({ balance: r[i], needApprove: r[i + 1] < x.total, needPermit: lacks(r[i + 2], x.pm), needRouter: lacks(r[i + 3], x.router) });
    add.info = { usdg: side(0, n.usdg), stock: side(4, n.stock), symbol: pl.p.symbol };
  } catch (e) {
    console.error("RETRA pools: allowance check failed", e);
  }
  renderAdd();
}

function nextStep(pl) {
  if (!wallet()) return { key: "noWallet" };
  if (!add.account) return { key: "connect" };
  if (add.chainOk === false) return { key: "switch" };
  if (!pl) return { key: "wait" };
  if (pl.bad) return { key: "bad" };
  const i = add.info;
  if (!i || i.symbol !== pl.p.symbol || pl.syncPending) return { key: "wait" };
  const n = needs(pl);
  if (i.usdg.balance < n.usdg.total) {
    // The most USDG this wallet can put in: its balance minus the price reset and the 1% margin, rounded down to cents.
    const fit = Math.floor((Number(formatUnits(i.usdg.balance - (n.usdg.total - pl.usdg.max), 6)) / 1.0101) * 100) / 100;
    return fit >= 1 ? { key: "fit", tk: pl.usdg, fit } : { key: "low", tk: pl.usdg };
  }
  if (i.stock.balance < n.stock.total) {
    // Buy exactly what is missing (+0.5%, or +2% with a price reset, so a small price move doesn't leave the wallet a
    // little short), rounded up to 6 decimals.
    const dec = BigInt(pl.stock.decimals);
    const unit = dec > 6n ? 10n ** (dec - 6n) : 1n;
    const short = (n.stock.total * (pl.sync ? 1020n : 1005n)) / 1000n - i.stock.balance;
    const missing = formatUnits(((short + unit - 1n) / unit) * unit, pl.stock.decimals);
    // Pay with USDG if there is enough left after the USDG side (Chainlink or pool price + 3%), otherwise with ETH.
    const px = Number.isFinite(pl.p.feedPrice) ? pl.p.feedPrice : lpTx.usdgPerStock({ sqrtPriceX96: pl.p.sqrtP, usdgIs0: usdgIs0(pl.p), stockDecimals: pl.p.decimals });
    const left = Number(formatUnits(i.usdg.balance - n.usdg.total, 6));
    return { key: "buy", tk: pl.stock, missing, base: left >= Number(missing) * px * 1.03 ? "USDG" : "ETH" };
  }
  if (i.usdg.needApprove) return { key: "approve", tk: pl.usdg, amount: spare(pl, n.usdg.total) };
  if (i.stock.needApprove) return { key: "approve", tk: pl.stock, amount: spare(pl, n.stock.total) };
  if (i.usdg.needPermit) return { key: "permit", tk: pl.usdg, amount: spare(pl, n.usdg.pm) };
  if (i.stock.needPermit) return { key: "permit", tk: pl.stock, amount: spare(pl, n.stock.pm) };
  if (pl.sync) {
    const [tk, side, x] = pl.sync.holdsUsdg ? [pl.stock, i.stock, n.stock] : [pl.usdg, i.usdg, n.usdg];
    if (side.needRouter) return { key: "router", tk, amount: spare(pl, x.router) };
    return { key: pl.sync.ready ? "sync2" : "sync1" };
  }
  return { key: "mint" };
}

function renderAdd() {
  if (!cfg || !$("#poolsAdd")) return;
  const pl = plan();
  const step = nextStep(pl);
  const fmt = (raw, d) => num(Number(formatUnits(raw, d)), 6);
  const rows = [];
  const sync = pl && !pl.bad ? pl.sync : null;
  const devBad = pl && !pl.bad && !sync && !pl.syncPending && Number.isFinite(pl.dev) && Math.abs(pl.dev) > 2;
  if (pl && !pl.bad) {
    const sym = pl.stock.symbol;
    rows.push([t("youPut"), `${fmt(pl.usdg.need, 6)} USDG + ${fmt(pl.stock.need, pl.stock.decimals)} ${sym}`]);
    rows.push([t("rangeRow"), pl.full ? t("rangeAll") : t("rangeVal", num(pl.priceLo), num(pl.priceHi), sym)]);
    if (!pl.full && pl.depthX > 1.5) rows.push([t("depthRow"), t("depthVal", num(pl.depthX, 0), num(pl.usdgIn * pl.depthX, 0))]);
    if (Number.isFinite(pl.dev)) {
      const dev = `${pl.dev > 0 ? "+" : ""}${pl.dev.toFixed(2)}%`;
      rows.push([t("devRow"), sync ? t("syncVal", dev) : dev, devBad]);
    }
    if (sync) {
      const [mini, swap] = [sync.ready ? 0n : sync.amount0Max + sync.amount1Max, sync.swapIn];
      const [u, st] = sync.holdsUsdg ? [mini, swap] : [swap, mini];
      rows.push([t("syncRow"), `≈ ${num(Number(formatUnits(u, 6)), 2)} USDG + ${fmt(st, pl.stock.decimals)} ${sym}`]);
    }
    if (pl.room) rows.push([t("roomRow"), t("roomVal", num(pl.room.buy), num(pl.room.sell)), pl.room.buy < 1 || pl.room.sell < 1]);
  }
  if (add.info && pl && !pl.bad) rows.push([t("youBal"), `${fmt(add.info.usdg.balance, 6)} USDG · ${fmt(add.info.stock.balance, pl.stock.decimals)} ${pl.stock.symbol}`]);
  $("#poolsSummary").innerHTML = rows.map(([k, v, warn]) => `<div><dt>${esc(k)}</dt><dd class="mono${warn ? " warn" : ""}">${esc(v)}</dd></div>`).join("");
  $("#poolsWarn").dataset.tone = devBad ? "warn" : "";
  $("#poolsWarn").textContent = sync ? t("syncNote", Math.abs(pl.dev).toFixed(2)) : devBad ? `${t("devWarn", Math.abs(pl.dev).toFixed(2))} ${pl.p.liquidity === 0n ? t("devEmpty") : ""}`.trim() : "";

  const sym = pl && !pl.bad ? pl.stock.symbol : add.symbol;
  const i = add.info && add.info.symbol === sym ? add.info : null;
  const swapSym = sync ? (sync.holdsUsdg ? sym : "USDG") : "";
  const steps = [
    ["approve:USDG", t("stepApprove", "USDG"), i && !i.usdg.needApprove],
    [`approve:${sym}`, t("stepApprove", sym), i && !i.stock.needApprove],
    ["permit:USDG", t("stepPermit", "USDG"), i && !i.usdg.needPermit],
    [`permit:${sym}`, t("stepPermit", sym), i && !i.stock.needPermit],
    ...(sync
      ? [
          [`router:${swapSym}`, t("stepRouter", swapSym), i && !(sync.holdsUsdg ? i.stock : i.usdg).needRouter],
          ["sync1", t("stepSync1"), sync.ready],
          ["sync2", t("stepSync2"), false],
        ]
      : []),
    ["mint", t("stepMint"), false],
  ];
  const at = steps.findIndex(([id]) => id === (["approve", "permit", "router"].includes(step.key) ? `${step.key}:${step.tk.symbol}` : step.key));
  $("#poolsSteps").innerHTML = steps
    .map(([, label, done], n) => `<li class="${done ? "is-done" : n === at ? "is-next" : ""}"><span class="swap__stepn mono">${done ? "✓" : n + 1}</span>${esc(label)}</li>`)
    .join("");

  const btn = $("#poolsBtn");
  btn.textContent = {
    noWallet: t("connect"),
    connect: t("connect"),
    switch: t("switchNet"),
    wait: t("wait"),
    bad: t("bad"),
    low: step.tk ? t("low", step.tk.symbol) : "",
    fit: step.fit ? t("btnFit", num(step.fit)) : "",
    buy: step.missing ? t("btnBuy", step.missing, step.tk.symbol) : "",
    approve: step.tk ? t("btnApprove", step.tk.symbol) : "",
    permit: step.tk ? t("btnPermit", step.tk.symbol) : "",
    router: step.tk ? t("btnRouter", step.tk.symbol) : "",
    sync1: t("btnSync1"),
    sync2: t("btnSync2"),
    mint: t("btnMint"),
  }[step.key];
  btn.disabled = add.busy || ["wait", "bad", "low"].includes(step.key) || live.notDeployed;
  const msg = $("#poolsMsg");
  msg.dataset.tone = add.tone;
  msg.innerHTML = esc(msgText()) + (add.tx ? ` <a href="${esc(`${CHAIN.explorer}/tx/${add.tx}`)}" target="_blank" rel="noopener">${esc(t("tx"))}</a>` : "");
}

async function sendTx(to, data) {
  say("confirm");
  const hash = await walletClient().sendTransaction({ account: add.account, to, data, chain });
  say("pending", "", hash);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180000 }).catch((e) => {
    throw Object.assign(e, { hash });
  });
  if (receipt.status !== "success") throw Object.assign(new Error("reverted"), { reverted: true, hash });
  return receipt;
}

async function simulate(to, data) {
  say("sim");
  try {
    await client.call({ account: add.account, to, data });
    return true;
  } catch (e) {
    say("simFail", "error", null, [e?.shortMessage || e?.message || "unknown reason"]);
    return false;
  }
}

async function connectOrSwitch(key) {
  if (key === "connect") {
    const [acct] = await wallet().request({ method: "eth_requestAccounts" });
    add.account = getAddress(acct);
  } else {
    try {
      await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.hex }] });
    } catch (e) {
      if ((e?.code ?? e?.data?.originalError?.code) !== 4902) throw e;
      await wallet().request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: CHAIN.hex, chainName: CHAIN.name, nativeCurrency: CHAIN.nativeCurrency, rpcUrls: [CHAIN.rpc], blockExplorerUrls: [CHAIN.explorer] }],
      });
    }
  }
  await refreshChainId();
  say("");
}

function handleError(e) {
  const what = walletProblem(e); // also the name of the message
  if (what) say(what, "warn", e.hash);
  else if (e.reverted) say("failed", "error", e.hash);
  else say(e?.shortMessage || e?.message || String(e), "error");
}

async function onAddClick() {
  let pl = plan();
  const step = nextStep(pl);
  if (step.key === "noWallet") return say("noWallet", "warn");
  if (add.busy) return;
  if (step.key === "fit") {
    add.amount = String(step.fit);
    $("#poolsAmount").value = add.amount;
    return refreshAdd();
  }
  if (step.key === "buy") {
    say("buyNote", "", null, [step.tk.symbol]);
    const detail = { symbol: step.tk.symbol, dir: "buy", base: step.base, mode: "out", amount: step.missing };
    location.hash = "#swap";
    // Let the Swap tab open first, then point it at this token (swap.js listens for "retra:swap").
    setTimeout(() => window.dispatchEvent(new CustomEvent("retra:swap", { detail })), 0);
    return;
  }
  if (step.key === "mint" && Number.isFinite(pl.dev) && Math.abs(pl.dev) > 5 && !window.confirm(t("devConfirm", Math.abs(pl.dev).toFixed(2)))) return;
  add.busy = true;
  renderAdd();
  try {
    if (step.key === "connect" || step.key === "switch") {
      await connectOrSwitch(step.key);
      loadMine();
    } else {
      await refreshChainId();
      if (!add.chainOk) throw new Error(t("switchNet"));
      const PM = CONTRACTS.positionManager;
      if (step.key === "approve") {
        await sendTx(step.tk.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, step.amount] }));
        say("stepDone", "ok");
      } else if (step.key === "permit" || step.key === "router") {
        const exp = Math.floor(Date.now() / 1000) + 1800;
        const spender = step.key === "router" ? UNIVERSAL_ROUTER : PM;
        await sendTx(PERMIT2, encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [step.tk.address, spender, step.amount, exp] }));
        say("stepDone", "ok");
      } else if (step.key === "sync1") {
        // The tiny position at the Chainlink price.
        const s = pl.sync;
        const unlock = lpTx.mintUnlockData(enc, { key: keyOf(pl.p), liquidity: s.liquidity, amount0Max: s.amount0Max, amount1Max: s.amount1Max, owner: add.account, ...s.ticks });
        const data = encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [unlock, BigInt(Math.floor(Date.now() / 1000) + 1200)] });
        if (!(await simulate(PM, data))) return;
        const rc = await sendTx(PM, data);
        await load(); // reads the pool again: the plan then goes on with the swap
        say("stepDone", "ok", rc.transactionHash);
        loadMine();
      } else if (step.key === "sync2") {
        // The small swap that moves the empty pool's price into that position.
        const s = pl.sync;
        const [tokenIn, tokenOut] = s.zeroForOne ? [pl.p.currency0, pl.p.currency1] : [pl.p.currency1, pl.p.currency0];
        const data = buildRouteCalldata({ legs: [{ pool: pl.p, amountIn: s.swapIn }], tokenIn, tokenOut, amountOutMinimum: s.swapMin, deadline: BigInt(Math.floor(Date.now() / 1000) + 1200) });
        if (!(await simulate(UNIVERSAL_ROUTER, data))) return;
        const rc = await sendTx(UNIVERSAL_ROUTER, data);
        await load();
        say("synced", "ok", rc.transactionHash);
        setTimeout(loadStats, 4000);
      } else if (step.key === "mint") {
        // Plan again at the price of this moment: a ±10% position allows only a small move (1% of each token).
        await load();
        pl = plan();
        if (!pl || pl.bad || nextStep(pl).key !== "mint") return;
        const unlock = lpTx.mintUnlockData(enc, { key: keyOf(pl.p), liquidity: pl.liquidity, amount0Max: pl.max0, amount1Max: pl.max1, owner: add.account, ...pl.ticks });
        const data = encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [unlock, BigInt(Math.floor(Date.now() / 1000) + 1200)] });
        if (!(await simulate(PM, data))) return;
        const rc = await sendTx(PM, data);
        say("added", "ok", rc.transactionHash);
        load();
        loadMine();
        setTimeout(loadStats, 4000);
      }
    }
  } catch (e) {
    handleError(e);
  } finally {
    add.busy = false;
    await refreshAdd();
  }
}

/* ---------- your positions ---------- */
async function fetchTokenIds(owner) {
  const ids = [];
  let next = null;
  for (let page = 0; page < 4; page++) {
    const url = new URL(`${BLOCKSCOUT_API}/tokens/${CONTRACTS.positionManager}/instances`);
    url.searchParams.set("holder_address_hash", owner);
    if (next) Object.entries(next).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    for (const item of json.items || []) ids.push(BigInt(item.id));
    next = json.next_page_params;
    if (!next) break;
  }
  return ids;
}

const int24 = (x) => {
  const n = Number(BigInt(x) & 0xffffffn);
  return n >= 0x800000 ? n - 0x1000000 : n;
};
const sqrtAt = lpTx.sqrtAtTick;

/** Token amounts in a position with liquidity L between two ticks at the current sqrt price. */
function positionAmounts(L, sqrtP, tickLower, tickUpper) {
  const a = sqrtAt(tickLower);
  const b = sqrtAt(tickUpper);
  const P = sqrtP < a ? a : sqrtP > b ? b : sqrtP;
  const amount0 = P < b ? (L * lpTx.Q96 * (b - P)) / (P * b) : 0n;
  const amount1 = P > a ? (L * (P - a)) / lpTx.Q96 : 0n;
  return { amount0, amount1 };
}

async function loadMine() {
  if (!cfg || !add.account) return renderMine();
  mine.loading = true;
  renderMine();
  try {
    const ids = await fetchTokenIds(add.account);
    const PM = CONTRACTS.positionManager;
    const res = ids.length
      ? await client.multicall({
          allowFailure: true,
          batchSize: 32768,
          contracts: ids.flatMap((id) => [
            { address: PM, abi: posmAbi, functionName: "getPoolAndPositionInfo", args: [id] },
            { address: PM, abi: posmAbi, functionName: "getPositionLiquidity", args: [id] },
          ]),
        })
      : [];
    const hook = cfg.hook.toLowerCase();
    mine.list = ids
      .map((id, i) => {
        const info = res[2 * i];
        const liq = res[2 * i + 1];
        if (info.status !== "success" || liq.status !== "success") return null;
        const [key, packed] = info.result;
        if (key.hooks.toLowerCase() !== hook || liq.result === 0n) return null;
        const p = live.pools.find((x) => x.currency0.toLowerCase() === key.currency0.toLowerCase() && x.currency1.toLowerCase() === key.currency1.toLowerCase());
        if (!p) return null;
        return { id, p, liquidity: liq.result, tickLower: int24(packed >> 8n), tickUpper: int24(packed >> 32n) };
      })
      .filter(Boolean);
  } catch (e) {
    console.error("RETRA pools: positions failed", e);
    mine.list = mine.list || [];
  }
  mine.loading = false;
  renderMine();
}

function renderMine() {
  const box = $("#poolsMine");
  if (!box || !cfg) return;
  if (!add.account) return (box.innerHTML = `<p class="muted">${esc(t("mineConnect"))}</p>`);
  if (mine.loading && !mine.list) return (box.innerHTML = `<p class="muted">${esc(t("mineLoading"))}</p>`);
  if (!mine.list || !mine.list.length) return (box.innerHTML = `<p class="muted">${esc(t("mineNone"))}</p>`);
  box.innerHTML = mine.list
    .map((m) => {
      const p = pool(m.p.symbol) || m.p;
      const am = p.sqrtP ? positionAmounts(m.liquidity, p.sqrtP, m.tickLower, m.tickUpper) : { amount0: 0n, amount1: 0n };
      const u0 = usdgIs0(p);
      const usdgAmt = num(Number(formatUnits(u0 ? am.amount0 : am.amount1, 6)), 2);
      const stockAmt = num(Number(formatUnits(u0 ? am.amount1 : am.amount0, p.decimals)), 6);
      const full = m.tickLower <= lpTx.FULL_RANGE.tickLower && m.tickUpper >= lpTx.FULL_RANGE.tickUpper;
      const px = (tk) => lpTx.usdgPerStock({ sqrtPriceX96: sqrtAt(tk), usdgIs0: u0, stockDecimals: p.decimals });
      const [lo, hi] = [px(m.tickLower), px(m.tickUpper)].sort((a, b) => a - b);
      const inRange = p.tick !== null && p.tick !== undefined ? p.tick >= m.tickLower && p.tick < m.tickUpper : true;
      const where = `${full ? t("posFull") : t("posRange", num(lo), num(hi))} · ${inRange ? t("posIn") : t("posOut")}`;
      return `<div class="pools__pos">
        <span><strong>${esc(p.symbol)} / USDG</strong><br /><span class="mono muted">${esc(t("posLine", String(m.id), `${usdgAmt} USDG`, `${stockAmt} ${p.symbol}`))}</span><br /><span class="mono ${inRange ? "muted" : "warn"}">${esc(where)}</span></span>
        <button type="button" class="btn btn--ghost btn--sm" data-withdraw="${esc(String(m.id))}" ${mine.busy ? "disabled" : ""}>${esc(t("withdraw"))}</button>
      </div>`;
    })
    .join("");
  $$("[data-withdraw]", box).forEach((b) => b.addEventListener("click", () => onWithdraw(BigInt(b.dataset.withdraw))));
}

async function onWithdraw(id) {
  const m = mine.list && mine.list.find((x) => x.id === id);
  if (!m || mine.busy) return;
  mine.busy = id;
  renderMine();
  try {
    await refreshChainId();
    if (!add.chainOk) throw new Error(t("switchNet"));
    const p = pool(m.p.symbol);
    const am = positionAmounts(m.liquidity, p.sqrtP, m.tickLower, m.tickUpper);
    const unlock = lpTx.withdrawUnlockData(enc, {
      key: keyOf(p),
      tokenId: id,
      liquidity: m.liquidity,
      amount0Min: lpTx.withSlippage(am.amount0, 100, false),
      amount1Min: lpTx.withSlippage(am.amount1, 100, false),
      recipient: add.account,
    });
    const PM = CONTRACTS.positionManager;
    const data = encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [unlock, BigInt(Math.floor(Date.now() / 1000) + 1200)] });
    if (!(await simulate(PM, data))) return;
    const rc = await sendTx(PM, data);
    say("withdrawn", "ok", rc.transactionHash);
    load();
    loadMine();
  } catch (e) {
    handleError(e);
  } finally {
    mine.busy = null;
    renderMine();
  }
}

/* ---------- wiring ---------- */
const visible = () => !$("#viewPools").hidden && document.visibilityState === "visible";
let started = false;

/** The account a wallet already shares with RETRA, and later changes to it. */
async function readWallet() {
  if (!wallet()) return;
  try {
    const [acct] = await wallet().request({ method: "eth_accounts" });
    if (acct) add.account = getAddress(acct);
  } catch (e) {
    /* not connected yet */
  }
  await refreshChainId();
  if (wallet().on) {
    wallet().on("accountsChanged", (a) => {
      add.account = a && a[0] ? getAddress(a[0]) : null;
      add.info = null;
      mine.list = null;
      refreshChainId().then(() => {
        refreshAdd();
        loadMine();
      });
    });
    wallet().on("chainChanged", () => refreshChainId().then(refreshAdd));
  }
}

function start() {
  render();
  $$("#poolsRange button").forEach((b) =>
    b.addEventListener("click", () => {
      add.range = Number(b.dataset.range) || 0;
      $$("#poolsRange button").forEach((x) => {
        x.classList.toggle("is-active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      add.info = null;
      refreshAdd();
    })
  );
  $("#poolsToken").addEventListener("change", (e) => {
    add.touched = true;
    add.symbol = e.target.value;
    add.info = null;
    renderAdd();
    loadTicks(pool(add.symbol)).then(refreshAdd);
  });
  let timer = null;
  $("#poolsAmount").addEventListener("input", (e) => {
    add.amount = e.target.value.replace(",", ".").trim();
    renderAdd();
    clearTimeout(timer);
    timer = setTimeout(refreshAdd, 400);
  });
  $("#poolsBtn").addEventListener("click", onAddClick);
  const walletReady = readWallet(); // not awaited here: a wallet that doesn't answer must not hold up the pools
  const go = () => {
    if (started) return;
    started = true;
    load().then(async () => {
      loadStats();
      await walletReady;
      refreshAdd();
      loadMine();
    });
  };
  if (visible()) go();
  new MutationObserver(() => {
    if (!visible()) return;
    if (started) refreshAdd();
    else go();
  }).observe($("#viewPools"), { attributes: true, attributeFilter: ["hidden"] });
  setInterval(() => visible() && started && load(), 30000);
}

start();
