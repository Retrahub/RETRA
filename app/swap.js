/*
 * RETRA Swap (beta, quotes only)
 * Live quotes from every Uniswap v4 pool in pools.json that pairs a stock token with USDG on
 * Robinhood Chain, using the official V4Quoter. The swap itself happens in the Uniswap app:
 * RETRA never builds or sends a transaction here.
 */
import {
  createPublicClient,
  defineChain,
  fallback,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN, CONTRACTS } from "./chain.js?v=6";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const ZERO = "0x0000000000000000000000000000000000000000";

const STR = {
  en: {
    pay: "You pay",
    get: "You get",
    loading: "Getting live quotes…",
    updated: (t, n) => `Live from ${n} pool${n === 1 ? "" : "s"} · updated ${t}`,
    none: "No pool on Robinhood Chain can fill this amount right now.",
    err: "Couldn't get quotes from the chain. Trying again in a few seconds.",
    bad: "Enter an amount above zero.",
    best: "Best",
    hook: "hook",
    dynamic: "dynamic fee",
    vsBest: (p) => `${p} vs best`,
    price: (base, quote, p) => `1 ${base} = ${p} ${quote}`,
    go: (pay, get) => `Swap ${pay} → ${get} on Uniswap ↗`,
    noData: "The pool list couldn't be loaded.",
  },
  id: {
    pay: "Kamu bayar",
    get: "Kamu dapat",
    loading: "Mengambil harga live…",
    updated: (t, n) => `Live dari ${n} pool · diperbarui ${t}`,
    none: "Saat ini tidak ada pool di Robinhood Chain yang bisa memenuhi jumlah ini.",
    err: "Harga belum bisa diambil dari chain. Mencoba lagi beberapa detik lagi.",
    bad: "Masukkan jumlah lebih dari nol.",
    best: "Terbaik",
    hook: "hook",
    dynamic: "fee dinamis",
    vsBest: (p) => `${p} dari terbaik`,
    price: (base, quote, p) => `1 ${base} = ${p} ${quote}`,
    go: (pay, get) => `Swap ${pay} → ${get} di Uniswap ↗`,
    noData: "Daftar pool belum bisa dimuat.",
  },
};
let lang = document.documentElement.lang === "id" ? "id" : "en";
const t = (k, ...a) => {
  const v = STR[lang][k] ?? STR.en[k];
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
const state = { dir: "buy", amount: "100", symbol: "AAPL", quotes: null, error: null, loading: false, updatedAt: null };
let seq = 0;
let timer = null;

const token = () => data && data.tokens.find((x) => x.symbol === state.symbol);
const sides = () => {
  const tk = token();
  const usdg = data.usdg;
  return state.dir === "buy" ? { inp: usdg, out: tk } : { inp: tk, out: usdg };
};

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
    const res = await client.multicall({
      allowFailure: true,
      batchSize: 32768,
      contracts: tk.pools.map((p) => ({
        address: data.quoter,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [
          {
            poolKey: { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks },
            zeroForOne: p.currency0.toLowerCase() === inp.address.toLowerCase(),
            exactAmount: exact,
            hookData: "0x",
          },
        ],
      })),
    });
    if (mySeq !== seq) return;
    state.quotes = tk.pools
      .map((p, i) => {
        const r = res[i];
        if (r.status !== "success" || r.result[0] === 0n) return null;
        const outAmt = Number(formatUnits(r.result[0], out.decimals));
        return { pool: p, out: outAmt };
      })
      .filter(Boolean)
      .sort((a, b) => b.out - a.out);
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
  const rows = $("#swapRows");
  const status = $("#swapUpdated");
  const go = $("#swapGo");

  // Uniswap deep link with the same tokens and amount (Uniswap's router picks its own route).
  const url = new URL("https://app.uniswap.org/swap");
  url.searchParams.set("chain", "robinhood");
  url.searchParams.set("inputCurrency", inp.address);
  url.searchParams.set("outputCurrency", out.address);
  if (Number(state.amount) > 0) {
    url.searchParams.set("value", String(state.amount));
    url.searchParams.set("field", "input");
  }
  go.href = url.toString();
  go.textContent = t("go", inp.symbol, out.symbol);

  if (state.error === "bad") {
    rows.innerHTML = "";
    status.textContent = t("bad");
    return;
  }
  if (state.error === "err" && !state.quotes) {
    rows.innerHTML = "";
    status.textContent = t("err");
    return;
  }
  if (!state.quotes) {
    rows.innerHTML = '<li class="skel skel--row"></li>'.repeat(Math.min(3, token().pools.length));
    status.textContent = t("loading");
    return;
  }
  if (!state.quotes.length) {
    rows.innerHTML = "";
    status.textContent = t("none");
    return;
  }

  const best = state.quotes[0].out;
  const stock = state.dir === "buy" ? out : inp;
  rows.innerHTML = state.quotes
    .map((q, i) => {
      const p = q.pool;
      const dyn = (p.fee & 0x800000) !== 0;
      const feeTxt = dyn ? `${t("dynamic")} ${fmtFee(p.lpFee)}` : fmtFee(p.fee);
      const hooked = p.hooks.toLowerCase() !== ZERO;
      // Price of one stock token in USDG for this quote.
      const px = state.dir === "buy" ? Number(state.amount) / q.out : q.out / Number(state.amount);
      const diff = i === 0 ? "" : `<span class="qrow__diff mono">${esc(t("vsBest", `${(((q.out - best) / best) * 100).toFixed(2)}%`))}</span>`;
      return `<li class="qrow${i === 0 ? " qrow--best" : ""}">
        <span class="qrow__name">Uniswap v4 · ${esc(feeTxt)}${hooked ? ` <span class="tag" title="${esc(p.hooks)}">${esc(t("hook"))}</span>` : ""}${
          i === 0 ? ` <span class="tag tag--swap">${esc(t("best"))}</span>` : ""
        }</span>
        <span class="qrow__out">${fmtNum(q.out)} ${esc(out.symbol)}</span>
        <span class="qrow__meta mono muted">${esc(t("price", stock.symbol, "USDG", fmtNum(px, 4)))}${diff}</span>
        <span class="qrow__bar"><span style="width:${((q.out / best) * 100).toFixed(1)}%"></span></span>
      </li>`;
    })
    .join("");
  const time = state.updatedAt ? state.updatedAt.toLocaleTimeString(lang === "id" ? "id-ID" : "en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  status.textContent = state.error === "err" ? t("err") : t("updated", time, state.quotes.length);
}

/* ---------- wiring ---------- */
function schedule(delay = 400) {
  clearTimeout(timer);
  timer = setTimeout(quote, delay);
}
const visible = () => !$("#viewSwap").hidden && document.visibilityState === "visible";

async function start() {
  try {
    const res = await fetch("pools.json?v=6", { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (e) {
    $("#swapUpdated").textContent = t("noData");
    return;
  }
  const sel = $("#swapToken");
  sel.innerHTML = data.tokens
    .map((tk) => `<option value="${esc(tk.symbol)}">${esc(tk.symbol)} · ${esc(tk.name)} (${tk.pools.length} pool${tk.pools.length === 1 ? "" : "s"})</option>`)
    .join("");
  if (!token()) state.symbol = data.tokens[0]?.symbol;
  sel.value = state.symbol;

  sel.addEventListener("change", () => {
    state.symbol = sel.value;
    state.quotes = null;
    render();
    schedule(0);
  });
  $("#swapAmount").addEventListener("input", (e) => {
    state.amount = e.target.value.replace(",", ".").trim();
    schedule();
  });
  $$("#swapDir button").forEach((b) =>
    b.addEventListener("click", () => {
      $$("#swapDir button").forEach((x) => {
        const on = x === b;
        x.classList.toggle("is-active", on);
        x.setAttribute("aria-pressed", String(on));
      });
      state.dir = b.dataset.dir;
      // A sensible default size for each direction.
      state.amount = state.dir === "buy" ? "100" : "1";
      $("#swapAmount").value = state.amount;
      state.quotes = null;
      render();
      schedule(0);
    })
  );
  $("#swapForm").addEventListener("submit", (e) => e.preventDefault());

  // Quote now if the Swap tab is open, and refresh every 15 s while it stays open.
  render();
  if (visible()) schedule(0);
  setInterval(() => visible() && !state.loading && schedule(0), 15000);
  new MutationObserver(() => visible() && !state.quotes && schedule(0)).observe($("#viewSwap"), { attributes: true, attributeFilter: ["hidden"] });
}

window.addEventListener("retra:lang", (e) => {
  lang = e.detail === "id" ? "id" : "en";
  render();
});
start();
