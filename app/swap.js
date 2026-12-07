/*
 * RETRA Swap (beta)
 * Live quotes from every clean Uniswap v4 pool in pools.json (plus RETRA's own pools) that pairs a
 * stock token with USDG or native ETH on Robinhood Chain, using the official V4Quoter. With ETH, RETRA
 * also quotes the two-step route ETH → USDG → token (and back) in one transaction. When splitting one
 * trade across the two best pools pays more, RETRA offers that split route. The swap is built here
 * (swap-tx.js), simulated from the user's address and signed in the user's own wallet.
 * "Your recent swaps" reads the wallet's token transfers from Blockscout.
 */
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeErrorResult,
  defineChain,
  fallback,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  parseEventLogs,
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { BLOCKSCOUT_API, CHAIN, CONTRACTS } from "./chain.js?v=6";
import {
  PERMIT2,
  UNIVERSAL_ROUTER,
  buildRouteCalldata,
  erc20Abi,
  erc20ApproveCalldata,
  isNative,
  minOut,
  permit2Abi,
  permit2ApproveCalldata,
  routeValue,
  routerAbi,
} from "./swap-tx.js?v=9";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const ZERO = "0x0000000000000000000000000000000000000000";

const STR = {
  en: {
    pay: "You pay",
    get: "You get",
    loading: "Getting live quotes…",
    updated: (t, n, kind) => `Live from ${n} ${kind}${n === 1 ? "" : "s"} · updated ${t}`,
    payWith: "Pay with",
    getIn: "Receive in",
    via: (a, b) => `Via USDG: ${a} → USDG → ${b}`,
    viaWhy: "Two pools, one transaction.",
    none: "No pool on Robinhood Chain can fill this amount right now.",
    err: "Couldn't get quotes from the chain. Trying again in a few seconds.",
    bad: "Enter an amount above zero.",
    best: "Best",
    hook: "hook",
    dynamic: "dynamic fee",
    retraFee: "fee by market session",
    vsBest: (p) => `${p} vs best`,
    price: (base, quote, p) => `1 ${base} = ${p} ${quote}`,
    go: (pay, get) => `Swap ${pay} → ${get} on Uniswap ↗`,
    noData: "The pool list couldn't be loaded.",
    exConnect: "Connect wallet",
    exNoWallet: "No wallet found in this browser. On a phone, use the “Open in …” buttons above; on a computer, install OKX Wallet, MetaMask or Rabby.",
    exSwitch: "Switch to Robinhood Chain",
    exApprove: (sym) => `Approve ${sym} (exact amount)`,
    exPermit: "Allow the Uniswap router",
    exSwap: (a, b) => `Swap ${a} → ${b}`,
    exLow: (sym) => `Not enough ${sym}`,
    exLowEth: "Not enough ETH (keep a little for the network fee)",
    exStepEth: "Simulate, then swap. The ETH goes with the swap, so no approval is needed",
    exWait: "Waiting for a quote…",
    exStep1: (sym) => `Approve ${sym} for Permit2 (exact amount)`,
    exStep2: "Allow the Uniswap router through Permit2, for 30 minutes",
    exStep3: "Simulate, then swap",
    exPool: "Best pool",
    exExpect: "You get about",
    exMin: "Minimum you get",
    exBal: "Your balance",
    exConfirm: "Confirm in your wallet…",
    exPending: "Waiting for the transaction on Robinhood Chain…",
    exSim: "Simulating the swap on-chain…",
    exSimFail: (why) => `The swap would fail on-chain, so nothing was sent: ${why}.`,
    exWhyPrice: "the price moved past your slippage",
    exWhyAllow: "the approval isn't in place yet",
    exWhyDeadline: "it took too long",
    exWhyOther: "unknown reason",
    exRejected: "Cancelled in your wallet. Nothing was sent.",
    exFailed: "The transaction failed on-chain. Only the network fee was spent.",
    exDone: (amt, sym) => `Swapped. You received ${amt} ${sym}.`,
    exStepDone: "Done. Next step is ready.",
    exAdd: (sym) => `Add ${sym} to wallet`,
    exTx: "View transaction ↗",
    split: "Split route",
    splitTag: "Best · split",
    splitWhy: (gain) => `Splitting this trade across two pools pays ${gain} more than the best single route, in one transaction.`,
    exRoute: "Route",
    histTitle: "Your recent swaps",
    histLoading: "Loading your swaps from the explorer…",
    histNone: "No swaps between USDG or ETH and these stock tokens yet.",
    histErr: "Couldn't load your swaps from the explorer right now.",
    histBuy: (got, sym, paid, base) => `Bought ${got} ${sym} for ${paid} ${base}`,
    histSell: (sold, sym, got, base) => `Sold ${sold} ${sym} for ${got} ${base}`,
  },
};
const t = (k, ...a) => {
  const v = STR.en[k];
  return typeof v === "function" ? v(...a) : v;
};
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function fmtNum(x, max = 6) {
  if (!Number.isFinite(x)) return "—";
  if (x === 0) return "0";
  const a = Math.abs(x);
  const digits = a >= 1000 ? 2 : a >= 1 ? 4 : max;
  return x.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
const fmtFee = (pips) => `${+(pips / 10000).toFixed(4)}%`;

const chain = defineChain({
  id: CHAIN.id,
  name: CHAIN.name,
  nativeCurrency: CHAIN.nativeCurrency,
  rpcUrls: { default: { http: [CHAIN.rpc] } },
  contracts: { multicall3: { address: CONTRACTS.multicall3 } },
});
const client = createPublicClient({
  chain,
  transport: fallback([CHAIN.rpc, CHAIN.rpcFallback].filter(Boolean).map((u) => http(u, { timeout: 20000, retryCount: 1 }))),
});
const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

/* ---------- state ---------- */
let data = null;
const state = { dir: "buy", base: "USDG", amount: "100", symbol: "AAPL", quotes: null, split: null, error: null, loading: false, updatedAt: null };
let seq = 0;
let timer = null;

const token = () => data && data.tokens.find((x) => x.symbol === state.symbol);
// The other side of the trade: USDG or native ETH.
const baseTok = () => (state.base === "ETH" && data.eth ? data.eth : data.usdg);
const sides = () => {
  const tk = token();
  const base = baseTok();
  return state.dir === "buy" ? { inp: base, out: tk } : { inp: tk, out: base };
};
// Pools that pair the stock token directly with the base.
const directPools = () => (state.base === "ETH" ? token().ethPools || [] : token().pools);
// With ETH, the two-step route through USDG: [pools of step 1, pools of step 2], or null.
const hopPools = () => {
  if (state.base !== "ETH" || !data.ethUsdgPools || !data.ethUsdgPools.length) return null;
  return state.dir === "buy" ? [data.ethUsdgPools, token().pools] : [token().pools, data.ethUsdgPools];
};
// What the swap button trades: the split route when it pays more, otherwise the best route.
const route = () => (state.quotes && state.quotes.length ? state.split || state.quotes[0] : null);
// Legs for swap-tx.js: a two-step route's second leg spends all of the first leg's USDG (amountIn 0).
const legsOf = (r) =>
  r.split
    ? r.legs
    : r.hops
      ? [
          { pool: r.hops[0], amountIn: r.amountIn },
          { pool: r.hops[1], tokenIn: data.usdg.address, amountIn: 0n },
        ]
      : [{ pool: r.pool, amountIn: r.amountIn }];
const GAS_RESERVE = 100_000_000_000_000n; // 0.0001 ETH kept back for the network fee when paying in ETH

const feeText = (p) => (p.retra ? t("retraFee") : (p.fee & 0x800000) !== 0 ? `${t("dynamic")} ${fmtFee(p.lpFee)}` : fmtFee(p.fee));
const poolName = (p) => `${p.retra ? "RETRA Pools" : "Uniswap v4"} · ${feeText(p)}`;
const routeName = (r) =>
  r.split
    ? r.legs.map((l, i) => `${i === 0 ? r.pct : 100 - r.pct}% ${poolName(l.pool)}`).join(" + ")
    : r.hops
      ? r.hops.map(poolName).join(" → ")
      : poolName(r.pool);

const quoteCall = (p, inp, amount) => ({
  address: data.quoter,
  abi: quoterAbi,
  functionName: "quoteExactInputSingle",
  args: [
    {
      poolKey: { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks },
      zeroForOne: p.currency0.toLowerCase() === inp.address.toLowerCase(),
      exactAmount: amount,
      hookData: "0x",
    },
  ],
});

// Try 10%…90% of the trade in the best pool and the rest in the second best. A split is offered only
// when it beats the best single pool by at least SPLIT_MIN_GAIN (0.02%).
const SPLIT_MIN_GAIN = 0.0002;
async function findSplit(inp, out, exact, quotes) {
  const singles = (quotes || []).filter((q) => q.pool);
  if (singles.length < 2) return null;
  const [A, B] = singles;
  const amounts = [];
  const calls = [];
  for (let i = 1; i <= 9; i++) {
    const a = (exact * BigInt(i)) / 10n;
    amounts.push(a);
    calls.push(quoteCall(A.pool, inp, a), quoteCall(B.pool, inp, exact - a));
  }
  const res = await client.multicall({ allowFailure: true, batchSize: 32768, contracts: calls });
  let best = null;
  amounts.forEach((a, i) => {
    const ra = res[2 * i];
    const rb = res[2 * i + 1];
    if (ra.status !== "success" || rb.status !== "success" || ra.result[0] === 0n || rb.result[0] === 0n) return;
    const total = ra.result[0] + rb.result[0];
    if (!best || total > best.raw) {
      best = {
        raw: total,
        pct: (i + 1) * 10,
        legs: [
          { pool: A.pool, amountIn: a, raw: ra.result[0] },
          { pool: B.pool, amountIn: exact - a, raw: rb.result[0] },
        ],
      };
    }
  });
  if (!best || Number(best.raw) < Number(quotes[0].raw) * (1 + SPLIT_MIN_GAIN)) return null;
  return { split: true, pct: best.pct, legs: best.legs, raw: best.raw, out: Number(formatUnits(best.raw, out.decimals)), amountIn: exact };
}

async function quote() {
  const tk = token();
  if (!tk) return;
  const amt = Number(state.amount);
  if (!(amt > 0)) {
    state.quotes = null;
    state.error = "bad";
    return render();
  }
  const mySeq = ++seq;
  state.loading = true;
  state.error = null;
  render();
  const { inp, out } = sides();
  let exact;
  try {
    exact = parseUnits(String(state.amount), inp.decimals);
  } catch (e) {
    state.loading = false;
    state.error = "bad";
    return render();
  }
  try {
    const direct = directPools();
    const hops = hopPools();
    const firstPools = hops ? hops[0] : [];
    const res = await client.multicall({
      allowFailure: true,
      batchSize: 32768,
      contracts: [...direct, ...firstPools].map((p) => quoteCall(p, inp, exact)),
    });
    if (mySeq !== seq) return;
    const ok = (r) => r && r.status === "success" && r.result[0] > 0n;
    const singles = direct
      .map((p, i) => (ok(res[i]) ? { pool: p, out: Number(formatUnits(res[i].result[0], out.decimals)), raw: res[i].result[0], amountIn: exact } : null))
      .filter(Boolean);
    // Two-step routes: every working first step, then every second-step pool with that much USDG.
    let twoStep = [];
    const firsts = firstPools.map((p, i) => (ok(res[direct.length + i]) ? { pool: p, mid: res[direct.length + i].result[0] } : null)).filter(Boolean);
    if (hops && firsts.length) {
      const res2 = await client.multicall({
        allowFailure: true,
        batchSize: 32768,
        contracts: firsts.flatMap((f) => hops[1].map((p) => quoteCall(p, data.usdg, f.mid))),
      });
      if (mySeq !== seq) return;
      firsts.forEach((f, i) =>
        hops[1].forEach((p, j) => {
          const r = res2[i * hops[1].length + j];
          if (ok(r)) twoStep.push({ hops: [f.pool, p], mid: f.mid, out: Number(formatUnits(r.result[0], out.decimals)), raw: r.result[0], amountIn: exact });
        })
      );
      twoStep = twoStep.sort((a, b) => b.out - a.out).slice(0, 3);
    }
    const quotes = [...singles, ...twoStep].sort((a, b) => b.out - a.out);
    let split = null;
    try {
      split = await findSplit(inp, out, exact, quotes);
    } catch (e) {
      split = null; // the single best pool still works
    }
    if (mySeq !== seq) return;
    state.quotes = quotes;
    state.split = split;
    state.updatedAt = new Date();
  } catch (e) {
    if (mySeq !== seq) return;
    console.error("RETRA swap: quote failed", e);
    state.error = "err";
  } finally {
    if (mySeq === seq) {
      state.loading = false;
      render();
    }
  }
}

function render() {
  if (!data) return;
  const { inp, out } = sides();
  $("#swapPayLabel").textContent = t("pay");
  $("#swapPayUnit").textContent = inp.symbol;
  $("#swapBaseLabel").textContent = state.dir === "buy" ? t("payWith") : t("getIn");
  const rows = $("#swapRows");
  const status = $("#swapUpdated");
  const go = $("#swapGo");

  // Uniswap deep link with the same tokens and amount (Uniswap's router picks its own route).
  const url = new URL("https://app.uniswap.org/swap");
  url.searchParams.set("chain", "robinhood");
  url.searchParams.set("inputCurrency", isNative(inp.address) ? "ETH" : inp.address);
  url.searchParams.set("outputCurrency", isNative(out.address) ? "ETH" : out.address);
  if (Number(state.amount) > 0) {
    url.searchParams.set("value", String(state.amount));
    url.searchParams.set("field", "input");
  }
  go.href = url.toString();
  go.textContent = t("go", inp.symbol, out.symbol);
  queueMicrotask(renderExec); // keep the "Swap in RETRA" panel in step with the quote state

  if (state.error === "bad") {
    rows.innerHTML = "";
    status.textContent = t("bad");
    renderExec();
    return;
  }
  if (state.error === "err" && !state.quotes) {
    rows.innerHTML = "";
    status.textContent = t("err");
    return;
  }
  if (!state.quotes) {
    rows.innerHTML = '<li class="skel skel--row"></li>'.repeat(Math.max(1, Math.min(3, directPools().length + (hopPools() ? 1 : 0))));
    status.textContent = t("loading");
    return;
  }
  if (!state.quotes.length) {
    rows.innerHTML = "";
    status.textContent = t("none");
    return;
  }

  const items = state.split ? [state.split, ...state.quotes] : state.quotes;
  const best = items[0].out;
  const stock = state.dir === "buy" ? out : inp;
  const base = baseTok();
  rows.innerHTML = items
    .map((q, i) => {
      // Price of one stock token in the base (USDG or ETH) for this quote.
      const px = state.dir === "buy" ? Number(state.amount) / q.out : q.out / Number(state.amount);
      const diff = i === 0 ? "" : `<span class="qrow__diff mono">${esc(t("vsBest", `${(((q.out - best) / best) * 100).toFixed(2)}%`))}</span>`;
      let name;
      if (q.split) {
        const gain = `${(((q.out - state.quotes[0].out) / state.quotes[0].out) * 100).toFixed(2)}%`;
        name = `${esc(t("split"))} <span class="tag tag--swap">${esc(t("splitTag"))}</span>
          <span class="qrow__legs mono muted">${esc(routeName(q))}</span>
          <span class="qrow__legs mono muted">${esc(t("splitWhy", gain))}</span>`;
      } else if (q.hops) {
        name = `${esc(t("via", inp.symbol, out.symbol))}${i === 0 ? ` <span class="tag tag--swap">${esc(t("best"))}</span>` : ""}
          <span class="qrow__legs mono muted">${esc(routeName(q))}</span>
          <span class="qrow__legs mono muted">${esc(t("viaWhy"))}</span>`;
      } else {
        const p = q.pool;
        const hooked = p.hooks.toLowerCase() !== ZERO && !p.retra;
        name = `${esc(poolName(p))}${hooked ? ` <span class="tag" title="${esc(p.hooks)}">${esc(t("hook"))}</span>` : ""}${
          i === 0 ? ` <span class="tag tag--swap">${esc(t("best"))}</span>` : ""
        }`;
      }
      return `<li class="qrow${i === 0 ? " qrow--best" : ""}">
        <span class="qrow__name">${name}</span>
        <span class="qrow__out">${fmtNum(q.out)} ${esc(out.symbol)}</span>
        <span class="qrow__meta mono muted">${esc(t("price", stock.symbol, base.symbol, fmtNum(px, base === data.usdg ? 4 : 6)))}${diff}</span>
        <span class="qrow__bar"><span style="width:${((q.out / best) * 100).toFixed(1)}%"></span></span>
      </li>`;
    })
    .join("");
  const time = state.updatedAt ? state.updatedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const kind = state.quotes.some((q) => q.hops) ? "route" : "pool";
  status.textContent = state.error === "err" ? t("err") : t("updated", time, state.quotes.length, kind);
  refreshExec();
}

/* ---------- wiring ---------- */
function schedule(delay = 400) {
  clearTimeout(timer);
  timer = setTimeout(quote, delay);
}
const visible = () => !$("#viewSwap").hidden && document.visibilityState === "visible";

async function start() {
  try {
    const res = await fetch("pools.json?v=7", { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (e) {
    $("#swapUpdated").textContent = t("noData");
    return;
  }
  // RETRA's own pools (market-hours fee, set by the RETRA hook), once they are deployed.
  try {
    const res = await fetch("retra-pools.json?v=1", { headers: { accept: "application/json" }, cache: "no-cache" });
    if (res.ok) {
      const retra = await res.json();
      for (const rp of retra.pools || []) {
        const tk = data.tokens.find((x) => x.symbol === rp.symbol);
        if (!tk || tk.pools.some((p) => p.id === rp.poolId)) continue;
        tk.pools.push({ id: rp.poolId, currency0: rp.currency0, currency1: rp.currency1, fee: rp.fee, tickSpacing: rp.tickSpacing, hooks: rp.hooks, lpFee: null, retra: true });
      }
    }
  } catch (e) {
    /* RETRA pools are optional for quoting */
  }
  const sel = $("#swapToken");
  // Option text counts the pools for the current base (and the USDG route with ETH).
  const fillTokens = () => {
    const hub = state.base === "ETH" && data.ethUsdgPools && data.ethUsdgPools.length;
    sel.innerHTML = data.tokens
      .map((tk) => {
        const n = (state.base === "ETH" ? tk.ethPools || [] : tk.pools).length;
        const note = `${n} pool${n === 1 ? "" : "s"}${hub ? " + via USDG" : ""}`;
        return `<option value="${esc(tk.symbol)}">${esc(tk.symbol)} · ${esc(tk.name)} (${note})</option>`;
      })
      .join("");
    sel.value = state.symbol;
  };
  if (!token()) state.symbol = data.tokens[0]?.symbol;
  fillTokens();
  // New pair or direction: drop the old quotes and balance, then quote again.
  const requote = () => {
    state.quotes = null;
    state.split = null;
    ex.info = null;
    render();
    schedule(0);
  };
  const press = (group, b) =>
    $$(`${group} button`).forEach((x) => {
      const on = x === b;
      x.classList.toggle("is-active", on);
      x.setAttribute("aria-pressed", String(on));
    });
  // A sensible default size for each direction and base.
  const defaultAmount = () => (state.dir === "sell" ? "1" : state.base === "ETH" ? "0.01" : "100");

  sel.addEventListener("change", () => {
    state.symbol = sel.value;
    requote();
  });
  const ethBtn = $('#swapBase button[data-base="ETH"]');
  if (!data.eth && ethBtn) ethBtn.hidden = true; // older pools.json without ETH pools
  $$("#swapBase button").forEach((b) =>
    b.addEventListener("click", () => {
      if (state.base === b.dataset.base) return;
      press("#swapBase", b);
      state.base = b.dataset.base;
      state.amount = defaultAmount();
      $("#swapAmount").value = state.amount;
      fillTokens();
      requote();
    })
  );
  $("#swapAmount").addEventListener("input", (e) => {
    state.amount = e.target.value.replace(",", ".").trim();
    schedule();
  });
  $$("#swapDir button").forEach((b) =>
    b.addEventListener("click", () => {
      press("#swapDir", b);
      state.dir = b.dataset.dir;
      state.amount = defaultAmount();
      $("#swapAmount").value = state.amount;
      requote();
    })
  );
  $("#swapForm").addEventListener("submit", (e) => e.preventDefault());

  // Quote now if the Swap tab is open, and refresh every 15 s while it stays open.
  render();
  if (visible()) schedule(0);
  setInterval(() => visible() && !state.loading && schedule(0), 15000);
  new MutationObserver(() => visible() && !state.quotes && schedule(0)).observe($("#viewSwap"), { attributes: true, attributeFilter: ["hidden"] });
}

/* =========================================================
   Swap inside RETRA
   1. tokenIn.approve(Permit2, exact)   2. Permit2.approve(tokenIn, router, exact, 30 min)
   3. simulate UniversalRouter.execute from the user's address, then send it
   Paying in ETH skips steps 1 and 2: the ETH is sent with step 3.
   ========================================================= */
const wallet = () => window.ethereum;
const walletClient = () => (wallet() ? createWalletClient({ chain, transport: custom(wallet()) }) : null);
const ex = { account: null, chainOk: null, bps: 50, info: null, busy: false, msg: "", args: [], tone: "", tx: null, added: null };
const swapEventAbi = parseAbi([
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
]);
let exSeq = 0;

// `msg` is a string key from STR (redrawn in the current language) or plain text such as a wallet error.
function exMessage(msg, tone = "", tx = null, added = null, args = []) {
  ex.msg = msg;
  ex.args = args;
  ex.tone = tone;
  ex.tx = tx;
  ex.added = added;
  renderExec();
}
const exText = () => (ex.msg && STR.en[ex.msg] !== undefined ? t(ex.msg, ...ex.args) : ex.msg);

async function refreshChainId() {
  if (!wallet() || !ex.account) return (ex.chainOk = null);
  try {
    ex.chainOk = parseInt(await wallet().request({ method: "eth_chainId" }), 16) === CHAIN.id;
  } catch (e) {
    ex.chainOk = null;
  }
}

// Balance and both allowances for the current input token and amount (ETH: balance only).
async function refreshExec() {
  const best = route();
  if (!ex.account || !best || ex.busy) return renderExec();
  const mySeq = ++exSeq;
  const { inp } = sides();
  if (isNative(inp.address)) {
    try {
      const balance = await client.getBalance({ address: ex.account });
      if (mySeq !== exSeq) return;
      ex.info = { balance, needApprove: false, needPermit: false, native: true };
    } catch (e) {
      console.error("RETRA swap: balance check failed", e);
    }
    return renderExec();
  }
  try {
    const [bal, alw, p2] = await client.multicall({
      allowFailure: false,
      contracts: [
        { address: inp.address, abi: erc20Abi, functionName: "balanceOf", args: [ex.account] },
        { address: inp.address, abi: erc20Abi, functionName: "allowance", args: [ex.account, PERMIT2] },
        { address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [ex.account, inp.address, UNIVERSAL_ROUTER] },
      ],
    });
    if (mySeq !== exSeq) return;
    const now = BigInt(Math.floor(Date.now() / 1000));
    ex.info = {
      balance: bal,
      needApprove: alw < best.amountIn,
      needPermit: p2[0] < best.amountIn || BigInt(p2[1]) <= now + 120n,
    };
  } catch (e) {
    console.error("RETRA swap: allowance check failed", e);
  }
  renderExec();
}

function nextStep() {
  const best = route();
  if (!wallet()) return { key: "nowallet" };
  if (!ex.account) return { key: "connect" };
  if (ex.chainOk === false) return { key: "switch" };
  if (!best || !ex.info) return { key: "wait" };
  if (ex.info.balance < best.amountIn + (ex.info.native ? GAS_RESERVE : 0n)) return { key: "low" };
  if (ex.info.needApprove) return { key: "approve" };
  if (ex.info.needPermit) return { key: "permit" };
  return { key: "swap" };
}

function renderExec() {
  const box = $("#swapExec");
  if (!box || !data) return;
  const { inp, out } = sides();
  const best = route();
  const step = nextStep();

  // Summary: pool, expected, minimum, balance.
  const rows = [];
  if (best) {
    rows.push([best.split || best.hops ? t("exRoute") : t("exPool"), routeName(best)]);
    rows.push([t("exExpect"), `${fmtNum(best.out)} ${out.symbol}`]);
    rows.push([t("exMin"), `${fmtNum(Number(formatUnits(minOut(best.raw, ex.bps), out.decimals)))} ${out.symbol}`]);
  }
  if (ex.info) rows.push([t("exBal"), `${fmtNum(Number(formatUnits(ex.info.balance, inp.decimals)))} ${inp.symbol}`]);
  $("#swapSummary").innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd></div>`).join("");

  // Steps with their state.
  const native = isNative(inp.address);
  const order = native ? ["swap"] : ["approve", "permit", "swap"];
  const at = order.indexOf(step.key);
  const done = (k) => ex.info && ((k === "approve" && !ex.info.needApprove) || (k === "permit" && !ex.info.needPermit));
  const labels = { approve: t("exStep1", inp.symbol), permit: t("exStep2"), swap: native ? t("exStepEth") : t("exStep3") };
  $("#swapSteps").innerHTML = order
    .map((k, i) => {
      const cls = done(k) ? "is-done" : i === at ? "is-next" : "";
      return `<li class="${cls}"><span class="swap__stepn mono">${done(k) ? "✓" : i + 1}</span>${esc(labels[k])}</li>`;
    })
    .join("");

  // Main button.
  const btn = $("#swapBtn");
  const label = {
    nowallet: t("exConnect"),
    connect: t("exConnect"),
    switch: t("exSwitch"),
    wait: t("exWait"),
    low: native ? t("exLowEth") : t("exLow", inp.symbol),
    approve: t("exApprove", inp.symbol),
    permit: t("exPermit"),
    swap: t("exSwap", inp.symbol, out.symbol),
  }[step.key];
  btn.textContent = label;
  btn.disabled = ex.busy || step.key === "wait" || step.key === "low" || state.loading;

  // Message, transaction link and "add token" button.
  const msg = $("#swapMsg");
  msg.dataset.tone = ex.tone;
  msg.innerHTML =
    esc(exText()) +
    (ex.tx ? ` <a href="${esc(`${CHAIN.explorer}/tx/${ex.tx}`)}" target="_blank" rel="noopener">${esc(t("exTx"))}</a>` : "") +
    (ex.added ? ` <button type="button" class="btn btn--ghost btn--sm" id="swapAddToken">${esc(t("exAdd", ex.added.symbol))}</button>` : "");
  const add = $("#swapAddToken");
  if (add) add.addEventListener("click", () => watchAsset(ex.added));
}

function whyFailed(e) {
  let data;
  for (let x = e; x; x = x.cause) if (typeof x.data === "string" && x.data.startsWith("0x")) data = x.data;
  try {
    const name = decodeErrorResult({ abi: routerAbi, data }).errorName;
    if (/TooLittleReceived/.test(name)) return t("exWhyPrice");
    if (/Allowance/.test(name)) return t("exWhyAllow");
    if (/Deadline/.test(name)) return t("exWhyDeadline");
    return name;
  } catch (err) {
    return t("exWhyOther");
  }
}

// Send one transaction from the user's wallet and wait for it on-chain.
async function sendTx(to, dataHex, value = 0n) {
  exMessage("exConfirm");
  const hash = await walletClient().sendTransaction({ account: ex.account, to, data: dataHex, value, chain });
  exMessage("exPending", "", hash);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (receipt.status !== "success") throw Object.assign(new Error("reverted"), { reverted: true, hash });
  return receipt;
}

// Fresh quote for the whole route: every leg of a single or split route, or both steps in turn.
async function freshQuote(r, inp) {
  if (r.hops) {
    const [[mid]] = await client.multicall({ allowFailure: false, contracts: [quoteCall(r.hops[0], inp, r.amountIn)] });
    const [[got]] = await client.multicall({ allowFailure: false, contracts: [quoteCall(r.hops[1], data.usdg, mid)] });
    return got;
  }
  const fresh = await client.multicall({ allowFailure: false, contracts: legsOf(r).map((l) => quoteCall(l.pool, inp, l.amountIn)) });
  return fresh.reduce((sum, x) => sum + x[0], 0n);
}

// Amount the user received. ERC-20: its Transfer log to the user. ETH has no Transfer log, so it is read
// from the PoolManager's Swap events of the legs that pay out ETH. null when it can't be read.
function receivedFrom(receipt, legs, out) {
  const outAddr = out.address.toLowerCase();
  if (!isNative(out.address)) {
    const topic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const log = receipt.logs.find(
      (l) => l.address.toLowerCase() === outAddr && l.topics[0] === topic && ("0x" + l.topics[2].slice(26)).toLowerCase() === ex.account.toLowerCase()
    );
    return log ? BigInt(log.data) : null;
  }
  const swaps = parseEventLogs({ abi: swapEventAbi, logs: receipt.logs, eventName: "Swap" }).filter(
    (e) => e.address.toLowerCase() === CONTRACTS.poolManager.toLowerCase()
  );
  let total = 0n;
  for (const l of legs) {
    const c0 = l.pool.currency0.toLowerCase();
    if (c0 !== outAddr && l.pool.currency1.toLowerCase() !== outAddr) continue;
    const ev = swaps.find((e) => e.args.id.toLowerCase() === String(l.pool.id).toLowerCase());
    if (!ev) return null;
    const d = c0 === outAddr ? ev.args.amount0 : ev.args.amount1;
    total += d < 0n ? -d : d;
  }
  return total;
}

async function watchAsset(tk) {
  try {
    await wallet().request({
      method: "wallet_watchAsset",
      params: { type: "ERC20", options: { address: tk.address, symbol: tk.symbol, decimals: tk.decimals } },
    });
  } catch (e) {
    /* the wallet may not support it; the token address is shown in the app */
  }
}

async function onSwapClick() {
  const step = nextStep();
  if (step.key === "nowallet") return exMessage("exNoWallet", "warn");
  if (ex.busy) return;
  ex.busy = true;
  renderExec();
  try {
    if (step.key === "connect") {
      const [acct] = await wallet().request({ method: "eth_requestAccounts" });
      ex.account = getAddress(acct);
      await refreshChainId();
      exMessage("");
      loadHistory();
    } else if (step.key === "switch") {
      try {
        await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.hex }] });
      } catch (e) {
        if ((e?.code ?? e?.data?.originalError?.code) !== 4902) throw e;
        await wallet().request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: CHAIN.hex, chainName: CHAIN.name, nativeCurrency: CHAIN.nativeCurrency, rpcUrls: [CHAIN.rpc], blockExplorerUrls: [CHAIN.explorer] }],
        });
      }
      await refreshChainId();
      exMessage("");
    } else {
      await refreshChainId();
      if (!ex.chainOk) throw Object.assign(new Error("wrong chain"), { wrongChain: true });
      const best = route();
      const { inp, out } = sides();
      if (step.key === "approve") {
        await sendTx(inp.address, erc20ApproveCalldata(best.amountIn));
        exMessage("exStepDone", "ok");
      } else if (step.key === "permit") {
        const expiration = Math.floor(Date.now() / 1000) + 1800;
        await sendTx(PERMIT2, permit2ApproveCalldata(inp.address, best.amountIn, expiration));
        exMessage("exStepDone", "ok");
      } else if (step.key === "swap") {
        // Fresh quote for every leg of the chosen route, minimum after slippage, then an on-chain simulation.
        exMessage("exSim");
        const legs = legsOf(best).map((l) => ({ pool: l.pool, amountIn: l.amountIn, tokenIn: l.tokenIn }));
        const quoted = await freshQuote(best, inp);
        const minimum = minOut(quoted, ex.bps);
        const calldata = buildRouteCalldata({
          legs,
          tokenIn: inp.address,
          tokenOut: out.address,
          amountOutMinimum: minimum,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
        });
        const value = routeValue({ legs, tokenIn: inp.address }); // ETH sent with the swap (0 for tokens)
        try {
          await client.call({ account: ex.account, to: UNIVERSAL_ROUTER, data: calldata, value });
        } catch (e) {
          ex.busy = false;
          return exMessage("exSimFail", "error", null, null, [whyFailed(e)]);
        }
        const receipt = await sendTx(UNIVERSAL_ROUTER, calldata, value);
        const received = receivedFrom(receipt, legs, out);
        const got = fmtNum(Number(formatUnits(received ?? quoted, out.decimals)));
        const addable = out.symbol === "USDG" || isNative(out.address) ? null : out;
        exMessage("exDone", "ok", receipt.transactionHash, addable, [got, out.symbol]);
        setTimeout(loadHistory, 6000); // the explorer indexes new blocks after a few seconds
      }
    }
  } catch (e) {
    const code = e?.code ?? e?.cause?.code;
    if (code === 4001) exMessage("exRejected", "warn");
    else if (e.reverted) exMessage("exFailed", "error", e.hash);
    else if (e.wrongChain) exMessage("", "");
    else exMessage(e?.shortMessage || e?.message || String(e), "error");
  } finally {
    ex.busy = false;
    await refreshExec();
  }
}

/* ---------- your recent swaps (Blockscout token transfers of the connected wallet) ---------- */
let histSeq = 0;
async function loadHistory() {
  const box = $("#swapHistory");
  const list = $("#swapHistoryList");
  if (!box || !data) return;
  const acct = ex.account;
  if (!acct) {
    box.hidden = true;
    return;
  }
  const mySeq = ++histSeq;
  box.hidden = false;
  if (!list.children.length) list.innerHTML = `<li class="muted">${esc(t("histLoading"))}</li>`;
  // Only the real USDG and the listed stock tokens count: spam tokens copy their names (even "USDG").
  const known = new Map([[data.usdg.address.toLowerCase(), data.usdg], ...data.tokens.map((x) => [x.address.toLowerCase(), x])]);
  const native = data.eth || null;
  const isStock = (tok) => tok !== data.usdg && tok !== native;
  const me = acct.toLowerCase();
  const getJson = (path) =>
    fetch(`${BLOCKSCOUT_API}${path}`, { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .catch(() => ({ items: [] }));
  const big = (v) => {
    try {
      return BigInt(v || "0");
    } catch (e) {
      return 0n;
    }
  };
  try {
    const res = await fetch(`${BLOCKSCOUT_API}/addresses/${acct}/token-transfers?type=ERC-20`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (mySeq !== histSeq) return;
    const byTx = new Map();
    for (const it of json.items || []) {
      const tok = known.get(String(it.token?.address_hash || it.token?.address || "").toLowerCase());
      const hash = it.transaction_hash || it.tx_hash;
      if (!tok || !hash) continue;
      let amount;
      try {
        amount = BigInt(it.total?.value || "0");
      } catch (e) {
        continue;
      }
      const e = byTx.get(hash) || { hash, time: it.timestamp, sent: new Map(), got: new Map() };
      const add = (m) => m.set(tok, (m.get(tok) || 0n) + amount);
      if (String(it.from?.hash || "").toLowerCase() === me) add(e.sent);
      if (String(it.to?.hash || "").toLowerCase() === me) add(e.got);
      byTx.set(hash, e);
    }
    // ETH isn't a token transfer: a swap with ETH shows only its token side. Match it with the ETH the
    // wallet sent (the transaction's value) or received (an internal transaction) in the same transaction.
    const oneSided = [...byTx.values()].filter((e) => e.sent.size + e.got.size === 1);
    if (native && oneSided.length) {
      const [txs, internals] = await Promise.all([getJson(`/addresses/${acct}/transactions?filter=from`), getJson(`/addresses/${acct}/internal-transactions?filter=to`)]);
      if (mySeq !== histSeq) return;
      const sentEth = new Map();
      for (const it of txs.items || []) {
        if (String(it.from?.hash || "").toLowerCase() === me && big(it.value) > 0n) sentEth.set(it.hash, big(it.value));
      }
      const gotEth = new Map();
      for (const it of internals.items || []) {
        if (String(it.to?.hash || "").toLowerCase() !== me || it.success === false || big(it.value) === 0n) continue;
        const h = it.transaction_hash;
        gotEth.set(h, (gotEth.get(h) || 0n) + big(it.value));
      }
      for (const e of oneSided) {
        if (e.got.size && sentEth.has(e.hash)) e.sent.set(native, sentEth.get(e.hash));
        if (e.sent.size && gotEth.has(e.hash)) e.got.set(native, gotEth.get(e.hash));
      }
    }
    const swaps = [...byTx.values()]
      .filter((e) => e.sent.size === 1 && e.got.size === 1 && [...e.sent.keys()][0] !== [...e.got.keys()][0])
      .slice(0, 8);
    if (!swaps.length) {
      list.innerHTML = `<li class="muted">${esc(t("histNone"))}</li>`;
      return;
    }
    list.innerHTML = swaps
      .map((e) => {
        const [[inTok, inAmt]] = [...e.sent.entries()];
        const [[outTok, outAmt]] = [...e.got.entries()];
        const fin = fmtNum(Number(formatUnits(inAmt, inTok.decimals)));
        const fout = fmtNum(Number(formatUnits(outAmt, outTok.decimals)));
        const isBuy = !isStock(inTok) && isStock(outTok);
        const isSell = isStock(inTok) && !isStock(outTok);
        const text = isBuy
          ? t("histBuy", fout, outTok.symbol, fin, inTok.symbol)
          : isSell
            ? t("histSell", fin, inTok.symbol, fout, outTok.symbol)
            : `${fin} ${inTok.symbol} → ${fout} ${outTok.symbol}`;
        const when = e.time ? new Date(e.time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
        return `<li><span class="swap__histdir ${isBuy ? "is-buy" : isSell ? "is-sell" : ""}">${isBuy ? "Buy" : isSell ? "Sell" : "Swap"}</span><span>${esc(text)}</span><a class="mono muted" href="${esc(`${CHAIN.explorer}/tx/${e.hash}`)}" target="_blank" rel="noopener">${esc(when)} ↗</a></li>`;
      })
      .join("");
  } catch (e) {
    if (mySeq !== histSeq) return;
    list.innerHTML = `<li class="muted">${esc(t("histErr"))}</li>`;
  }
}

async function startExec() {
  $("#swapBtn").addEventListener("click", onSwapClick);
  const histBtn = $("#swapHistoryRefresh");
  if (histBtn) histBtn.addEventListener("click", loadHistory);
  $$("#swapSlip button").forEach((b) =>
    b.addEventListener("click", () => {
      $$("#swapSlip button").forEach((x) => {
        const on = x === b;
        x.classList.toggle("is-active", on);
        x.setAttribute("aria-pressed", String(on));
      });
      ex.bps = Number(b.dataset.bps);
      renderExec();
    })
  );
  if (wallet()) {
    try {
      const [acct] = await wallet().request({ method: "eth_accounts" });
      if (acct) ex.account = getAddress(acct);
    } catch (e) {
      /* not connected yet */
    }
    await refreshChainId();
    if (wallet().on) {
      wallet().on("accountsChanged", (a) => {
        ex.account = a && a[0] ? getAddress(a[0]) : null;
        ex.info = null;
        $("#swapHistoryList").innerHTML = "";
        refreshChainId().then(refreshExec);
        loadHistory();
      });
      wallet().on("chainChanged", () => refreshChainId().then(refreshExec));
    }
  }
  renderExec();
  loadHistory();
}

start().then(startExec);
