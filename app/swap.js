/*
 * RETRA Swap (beta, quotes only)
 * Live quotes from every Uniswap v4 pool in pools.json that pairs a stock token with USDG on
 * Robinhood Chain, using the official V4Quoter. The swap itself happens in the Uniswap app:
 * RETRA never builds or sends a transaction here.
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
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN, CONTRACTS } from "./chain.js?v=6";
import {
  PERMIT2,
  UNIVERSAL_ROUTER,
  buildSwapCalldata,
  erc20Abi,
  erc20ApproveCalldata,
  minOut,
  permit2Abi,
  permit2ApproveCalldata,
  routerAbi,
} from "./swap-tx.js?v=7";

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
    retraFee: "fee by market session",
    vsBest: (p) => `${p} vs best`,
    price: (base, quote, p) => `1 ${base} = ${p} ${quote}`,
    go: (pay, get) => `Swap ${pay} → ${get} on Uniswap ↗`,
    noData: "The pool list couldn't be loaded.",
    exConnect: "Connect wallet",
    exNoWallet: "No wallet found in this browser. Install MetaMask, Rabby or OKX Wallet.",
    exSwitch: "Switch to Robinhood Chain",
    exApprove: (sym) => `Approve ${sym} (exact amount)`,
    exPermit: "Allow the Uniswap router",
    exSwap: (a, b) => `Swap ${a} → ${b}`,
    exLow: (sym) => `Not enough ${sym}`,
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
    retraFee: "fee ikut sesi bursa",
    vsBest: (p) => `${p} dari terbaik`,
    price: (base, quote, p) => `1 ${base} = ${p} ${quote}`,
    go: (pay, get) => `Swap ${pay} → ${get} di Uniswap ↗`,
    noData: "Daftar pool belum bisa dimuat.",
    exConnect: "Hubungkan wallet",
    exNoWallet: "Tidak ada wallet di browser ini. Pasang MetaMask, Rabby, atau OKX Wallet.",
    exSwitch: "Pindah ke Robinhood Chain",
    exApprove: (sym) => `Approve ${sym} (jumlah pas)`,
    exPermit: "Izinkan router Uniswap",
    exSwap: (a, b) => `Swap ${a} → ${b}`,
    exLow: (sym) => `Saldo ${sym} tidak cukup`,
    exWait: "Menunggu harga…",
    exStep1: (sym) => `Approve ${sym} untuk Permit2 (jumlah pas)`,
    exStep2: "Izinkan router Uniswap lewat Permit2, selama 30 menit",
    exStep3: "Simulasi, lalu swap",
    exPool: "Pool terbaik",
    exExpect: "Kamu dapat sekitar",
    exMin: "Minimum yang kamu dapat",
    exBal: "Saldo kamu",
    exConfirm: "Konfirmasi di wallet kamu…",
    exPending: "Menunggu transaksi di Robinhood Chain…",
    exSim: "Menyimulasikan swap di chain…",
    exSimFail: (why) => `Swap akan gagal di chain, jadi tidak ada yang dikirim: ${why}.`,
    exWhyPrice: "harga bergerak melewati batas slippage",
    exWhyAllow: "approval belum aktif",
    exWhyDeadline: "waktunya terlalu lama",
    exWhyOther: "alasan tidak diketahui",
    exRejected: "Dibatalkan di wallet. Tidak ada yang dikirim.",
    exFailed: "Transaksi gagal di chain. Hanya biaya jaringan yang terpakai.",
    exDone: (amt, sym) => `Swap berhasil. Kamu menerima ${amt} ${sym}.`,
    exStepDone: "Selesai. Langkah berikutnya siap.",
    exAdd: (sym) => `Tambahkan ${sym} ke wallet`,
    exTx: "Lihat transaksi ↗",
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
        return { pool: p, out: outAmt, raw: r.result[0], amountIn: exact };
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
      const feeTxt = p.retra ? t("retraFee") : dyn ? `${t("dynamic")} ${fmtFee(p.lpFee)}` : fmtFee(p.fee);
      const hooked = p.hooks.toLowerCase() !== ZERO && !p.retra;
      // Price of one stock token in USDG for this quote.
      const px = state.dir === "buy" ? Number(state.amount) / q.out : q.out / Number(state.amount);
      const diff = i === 0 ? "" : `<span class="qrow__diff mono">${esc(t("vsBest", `${(((q.out - best) / best) * 100).toFixed(2)}%`))}</span>`;
      return `<li class="qrow${i === 0 ? " qrow--best" : ""}">
        <span class="qrow__name">${p.retra ? "RETRA Pools" : "Uniswap v4"} · ${esc(feeTxt)}${hooked ? ` <span class="tag" title="${esc(p.hooks)}">${esc(t("hook"))}</span>` : ""}${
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
    const res = await fetch("pools.json?v=6", { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (e) {
    $("#swapUpdated").textContent = t("noData");
    return;
  }
  // RETRA's own pools (market-hours fee, set by the RETRA hook), once they are deployed.
  try {
    const res = await fetch("retra-pools.json?v=1", { headers: { accept: "application/json" } });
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

/* =========================================================
   Swap inside RETRA
   1. tokenIn.approve(Permit2, exact)   2. Permit2.approve(tokenIn, router, exact, 30 min)
   3. simulate UniversalRouter.execute from the user's address, then send it
   ========================================================= */
const wallet = () => window.ethereum;
const walletClient = () => (wallet() ? createWalletClient({ chain, transport: custom(wallet()) }) : null);
const ex = { account: null, chainOk: null, bps: 50, info: null, busy: false, msg: "", args: [], tone: "", tx: null, added: null };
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

// Balance and both allowances for the current input token and amount.
async function refreshExec() {
  const best = state.quotes && state.quotes[0];
  if (!ex.account || !best || ex.busy) return renderExec();
  const mySeq = ++exSeq;
  const { inp } = sides();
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
  const best = state.quotes && state.quotes[0];
  if (!wallet()) return { key: "nowallet" };
  if (!ex.account) return { key: "connect" };
  if (ex.chainOk === false) return { key: "switch" };
  if (!best || !ex.info) return { key: "wait" };
  if (ex.info.balance < best.amountIn) return { key: "low" };
  if (ex.info.needApprove) return { key: "approve" };
  if (ex.info.needPermit) return { key: "permit" };
  return { key: "swap" };
}

function renderExec() {
  const box = $("#swapExec");
  if (!box || !data) return;
  const { inp, out } = sides();
  const best = state.quotes && state.quotes[0];
  const step = nextStep();

  // Summary: pool, expected, minimum, balance.
  const rows = [];
  if (best) {
    const p = best.pool;
    const feeTxt = p.retra ? t("retraFee") : (p.fee & 0x800000) !== 0 ? `${t("dynamic")} ${fmtFee(p.lpFee)}` : fmtFee(p.fee);
    rows.push([t("exPool"), `${p.retra ? "RETRA Pools" : "Uniswap v4"} · ${feeTxt}`]);
    rows.push([t("exExpect"), `${fmtNum(best.out)} ${out.symbol}`]);
    rows.push([t("exMin"), `${fmtNum(Number(formatUnits(minOut(best.raw, ex.bps), out.decimals)))} ${out.symbol}`]);
  }
  if (ex.info) rows.push([t("exBal"), `${fmtNum(Number(formatUnits(ex.info.balance, inp.decimals)))} ${inp.symbol}`]);
  $("#swapSummary").innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd></div>`).join("");

  // Steps with their state.
  const order = ["approve", "permit", "swap"];
  const at = order.indexOf(step.key);
  const done = (k) => ex.info && ((k === "approve" && !ex.info.needApprove) || (k === "permit" && !ex.info.needPermit));
  const labels = { approve: t("exStep1", inp.symbol), permit: t("exStep2"), swap: t("exStep3") };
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
    low: t("exLow", inp.symbol),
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
async function sendTx(to, dataHex) {
  exMessage("exConfirm");
  const hash = await walletClient().sendTransaction({ account: ex.account, to, data: dataHex, chain });
  exMessage("exPending", "", hash);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (receipt.status !== "success") throw Object.assign(new Error("reverted"), { reverted: true, hash });
  return receipt;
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
      const best = state.quotes[0];
      const { inp, out } = sides();
      if (step.key === "approve") {
        await sendTx(inp.address, erc20ApproveCalldata(best.amountIn));
        exMessage("exStepDone", "ok");
      } else if (step.key === "permit") {
        const expiration = Math.floor(Date.now() / 1000) + 1800;
        await sendTx(PERMIT2, permit2ApproveCalldata(inp.address, best.amountIn, expiration));
        exMessage("exStepDone", "ok");
      } else if (step.key === "swap") {
        // Fresh quote for the chosen pool, minimum after slippage, then an on-chain simulation.
        exMessage("exSim");
        const p = best.pool;
        const { result } = await client.simulateContract({
          address: data.quoter,
          abi: parseAbi([
            "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
          ]),
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks }, zeroForOne: p.currency0.toLowerCase() === inp.address.toLowerCase(), exactAmount: best.amountIn, hookData: "0x" }],
        });
        const minimum = minOut(result[0], ex.bps);
        const calldata = buildSwapCalldata({
          pool: p,
          tokenIn: inp.address,
          tokenOut: out.address,
          amountIn: best.amountIn,
          amountOutMinimum: minimum,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
        });
        try {
          await client.call({ account: ex.account, to: UNIVERSAL_ROUTER, data: calldata });
        } catch (e) {
          ex.busy = false;
          return exMessage("exSimFail", "error", null, null, [whyFailed(e)]);
        }
        const receipt = await sendTx(UNIVERSAL_ROUTER, calldata);
        // Amount actually received, from the token's Transfer log to the user.
        const topic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
        const log = receipt.logs.find(
          (l) => l.address.toLowerCase() === out.address.toLowerCase() && l.topics[0] === topic && ("0x" + l.topics[2].slice(26)).toLowerCase() === ex.account.toLowerCase()
        );
        const got = log ? fmtNum(Number(formatUnits(BigInt(log.data), out.decimals))) : fmtNum(Number(formatUnits(result[0], out.decimals)));
        exMessage("exDone", "ok", receipt.transactionHash, out.symbol === "USDG" ? null : out, [got, out.symbol]);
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

async function startExec() {
  $("#swapBtn").addEventListener("click", onSwapClick);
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
        refreshChainId().then(refreshExec);
      });
      wallet().on("chainChanged", () => refreshChainId().then(refreshExec));
    }
  }
  renderExec();
}

window.addEventListener("retra:lang", (e) => {
  lang = e.detail === "id" ? "id" : "en";
  render();
  renderExec();
});
start().then(startExec);
