/*
 * RETRA Tail: copy a callout's position (same Uniswap v4 pool, same price range) with your own size, inside RETRA.
 *
 * The position is read from the chain by its number, never from the callouts server, and only pools that pass
 * tailPool() (tail-math.js) can be used here: USDG with a listed stock token, no hook and a fee of 1% or less, or one
 * of RETRA's own pools. For any other pool the dialog shows the range and a link to the Uniswap app.
 * The transactions go through Uniswap's own PositionManager and Permit2, signed in the visitor's wallet: approvals for
 * the exact amount, at most 1% more of each token than shown, and a simulation before the last signature.
 *
 * Opens from any button with data-tail="<token id>", or from a link: app/?tail=<token id>#feed
 */
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  keccak256,
  parseAbi,
  parseAbiParameters,
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN, CONTRACTS } from "./chain.js?v=6";
import { chainTransport } from "./rpc.js?v=2";
import { PERMIT2, erc20Abi, permit2Abi } from "./swap-tx.js?v=10";
import * as lpTx from "./lp-tx.js?v=5";
import { MIN_USDG, mostBudget, tailNeeds, tailPlan, tailPool } from "./tail-math.js?v=1";
import { ago, chainlinkPrices } from "./prices.js?v=1";
import { walletProblem } from "./wallet-errors.js?v=1";
import { esc, explorerLink, isFullRange, rangeText, short, statusOf, viewOf } from "./callout-lib.js?v=3";

const PM = CONTRACTS.positionManager;
const ZERO = "0x0000000000000000000000000000000000000000";
const DEV_WARN = 2; // % between the pool and Chainlink: say it
const DEV_ASK = 5; // %: also ask for a tick
const START = "10"; // USDG

const chain = defineChain({
  id: CHAIN.id,
  name: CHAIN.name,
  nativeCurrency: CHAIN.nativeCurrency,
  rpcUrls: { default: { http: [CHAIN.rpc] } },
  contracts: { multicall3: { address: CONTRACTS.multicall3 } },
});
const client = createPublicClient({ chain, transport: chainTransport() });
const pmAbi = parseAbi([
  "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, uint256 info)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128 liquidity)",
  "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
]);
const svAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
const tokenAbi = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const enc = (types, values) => encodeAbiParameters(parseAbiParameters(types.join(",")), values);
const poolIdOf = (k) => keccak256(enc(["address", "address", "uint24", "int24", "address"], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
const int24 = (x) => {
  const n = Number(BigInt(x) & 0xffffffn);
  return n >= 0x800000 ? n - 0x1000000 : n;
};
const num = (x, d = 2) => (Number.isFinite(x) ? x.toLocaleString("en-US", { maximumFractionDigits: d }) : "—");
const amt = (raw, decimals) => num(Number(formatUnits(raw, decimals)), decimals === 6 ? 2 : 6);
const wallet = () => window.ethereum;
const walletClient = () => createWalletClient({ chain, transport: custom(wallet()) });

/* ---------- lists: what may be tailed ---------- */
let listsP = null;
function lists() {
  if (!listsP) {
    const get = (f) =>
      fetch(new URL(f, import.meta.url), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    listsP = Promise.all([get("pools.json"), get("retra-pools.json")])
      .then(([p, r]) => ({ usdg: p.usdg.address, tokens: p.tokens, retraPools: r.pools }))
      .catch((e) => {
        listsP = null; // try again next time
        throw e;
      });
  }
  return listsP;
}

/* ---------- state ---------- */
let cur = null; // the position in the dialog
let seq = 0;
const me = { account: null, chainOk: null, info: null };
const typed = new Map(); // token id -> amount, so it is still there after buying the stock token
const ui = { busy: false, ack: false, msg: "", tone: "", html: "" };
let lock = null; // the plan whose amounts are being approved: it stays the same until the last signature

/* ---------- dialog ---------- */
const dlg = document.createElement("dialog");
dlg.className = "composer tail";
dlg.setAttribute("aria-labelledby", "tailTitle");
dlg.innerHTML = `<form method="dialog" novalidate>
  <header class="composer__head"><h2 id="tailTitle">Tail this position</h2><button type="button" class="composer__x" data-t="close" aria-label="Close">×</button></header>
  <div data-t="body"></div>
  <div data-t="form" hidden>
    <label for="tailAmount">Your size, both tokens together</label>
    <div class="tail__row"><input id="tailAmount" class="input mono" type="text" inputmode="decimal" autocomplete="off" /><span class="mono">USDG</span><button type="button" class="btn btn--ghost btn--sm" data-t="most" hidden>Max</button></div>
    <dl class="kv" data-t="rows"></dl>
    <div class="tail__notes" data-t="notes"></div>
    <label class="check" data-t="ackRow" hidden><input type="checkbox" data-t="ack" /> I understand and want to go on</label>
    <ol class="swap__steps" data-t="steps"></ol>
    <button type="button" class="btn btn--primary" data-t="go"></button>
  </div>
  <p class="swap__msg" data-t="msg" role="status" aria-live="polite"></p>
  <p class="fine">Tail copies a range, not a result. Liquidity can lose value. RETRA takes no fee. <a class="link" data-t="uni" target="_blank" rel="noopener" hidden>Use the Uniswap app instead ↗</a></p>
</form>`;
document.body.append(dlg);
const $ = (k) => dlg.querySelector(`[data-t="${k}"]`);
const input = dlg.querySelector("#tailAmount");

// While the visitor buys a missing stock token on the Swap tab, a bar there leads back.
const back = document.createElement("p");
back.className = "tail__back";
back.hidden = true;
back.innerHTML = `<span></span><button type="button" class="btn btn--primary btn--sm">Back to Tail</button>`;
document.querySelector("#viewSwap")?.prepend(back);
back.querySelector("button").addEventListener("click", () => {
  back.hidden = true;
  openTail(back.dataset.id);
});

function say(msg, tone = "", html = "") {
  Object.assign(ui, { msg, tone, html });
  render();
}
const txHtml = (hash) => ` <a href="${esc(`${CHAIN.explorer}/tx/${hash}`)}" target="_blank" rel="noopener">View transaction ↗</a>`;

/* ---------- reading ---------- */
async function readPosition(id) {
  const [info, liq] = await client.multicall({
    allowFailure: false,
    contracts: [
      { address: PM, abi: pmAbi, functionName: "getPoolAndPositionInfo", args: [BigInt(id)] },
      { address: PM, abi: pmAbi, functionName: "getPositionLiquidity", args: [BigInt(id)] },
    ],
  });
  const [key, packed] = info;
  if (key.tickSpacing === 0) return { gone: true };
  return { key, liquidity: liq, tickLower: int24(packed >> 8n), tickUpper: int24(packed >> 32n), poolId: poolIdOf(key) };
}

const readSlot = async (poolId) => {
  const s = await client.readContract({ address: CONTRACTS.stateView, abi: svAbi, functionName: "getSlot0", args: [poolId] });
  return { sqrtP: s[0], tick: Number(s[1]) };
};

async function meta(address, l) {
  if (address === ZERO) return { symbol: "ETH", decimals: 18 };
  if (address.toLowerCase() === l.usdg.toLowerCase()) return { symbol: "USDG", decimals: 6 };
  const known = l.tokens.find((x) => x.address.toLowerCase() === address.toLowerCase());
  if (known) return { symbol: known.symbol, decimals: known.decimals };
  const [s, d] = await client.multicall({ allowFailure: true, contracts: [{ address, abi: tokenAbi, functionName: "symbol" }, { address, abi: tokenAbi, functionName: "decimals" }] });
  return { symbol: s.status === "success" ? String(s.result).slice(0, 12) : short(address), decimals: d.status === "success" ? Number(d.result) : 18 };
}

export async function openTail(id) {
  id = String(id);
  if (!/^\d{1,30}$/.test(id) || ui.busy) return;
  const my = ++seq;
  cur = { id, loading: true };
  lock = null;
  me.info = null;
  Object.assign(ui, { ack: false, msg: "", tone: "", html: "" });
  $("ack").checked = false;
  input.value = typed.get(id) || START;
  if (!dlg.open) dlg.showModal();
  render();
  try {
    const [l, p] = await Promise.all([lists(), readPosition(id)]);
    if (my !== seq) return;
    if (p.gone) {
      cur = { id, gone: true };
      return render();
    }
    const [slot, m0, m1] = await Promise.all([readSlot(p.poolId), meta(p.key.currency0, l), meta(p.key.currency1, l)]);
    if (my !== seq) return;
    cur = { id, ...p, ...slot, m0, m1, may: tailPool(p.key, l), usdg: l.usdg, view: viewOf(p.key.currency0, m0, p.key.currency1, m1) };
    await readRef();
    if (my !== seq) return;
    // Not awaited: a wallet that doesn't answer must not hold up the position.
    findWallet()
      .then(() => my === seq && readWallet())
      .then(() => my === seq && render())
      .catch((e) => console.error("RETRA tail: wallet read failed", e));
  } catch (e) {
    console.error("RETRA tail: read failed", e);
    if (my === seq) cur = { id, error: true };
  }
  if (my === seq) render();
}

async function readRef() {
  if (!cur.may.ok) return;
  try {
    cur.ref = (await chainlinkPrices(client)).get(cur.may.stock.symbol) || null;
  } catch (e) {
    cur.ref = null;
  }
}

/** Follow a wallet that is already connected to RETRA; never opens the wallet. */
async function findWallet() {
  if (!wallet()) return;
  try {
    const [a] = await wallet().request({ method: "eth_accounts" });
    me.account = a ? getAddress(a) : null;
    await readChainId();
  } catch (e) {
    me.account = null;
  }
}
async function readChainId() {
  me.chainOk = me.account ? parseInt(await wallet().request({ method: "eth_chainId" }), 16) === CHAIN.id : null;
}

async function readWallet() {
  if (!cur?.may?.ok || !me.account) return (me.info = null);
  const { stock } = cur.may;
  const account = me.account;
  const side = (token) => [
    { address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    { address: token, abi: erc20Abi, functionName: "allowance", args: [account, PERMIT2] },
    { address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [account, token, PM] },
  ];
  const [r, eth] = await Promise.all([client.multicall({ allowFailure: false, contracts: [...side(cur.usdg), ...side(stock.address)] }), client.getBalance({ address: account })]);
  if (account !== me.account) return;
  const of = (i) => ({ balance: r[i], erc20: r[i + 1], permit: r[i + 2][0], until: Number(r[i + 2][1]) });
  me.info = { usdg: of(0), stock: of(3), eth };
}

/* ---------- what to do next ---------- */
function budget() {
  const s = input.value.replace(",", ".").trim();
  if (!/^\d*\.?\d{0,6}$/.test(s) || !(Number(s) >= MIN_USDG)) return null;
  return parseUnits(s, 6);
}
function plan() {
  if (lock) return lock;
  const b = budget();
  return b && cur.sqrtP ? tailPlan({ sqrtPriceX96: cur.sqrtP, usdgIs0: cur.may.usdgIs0, tickLower: cur.tickLower, tickUpper: cur.tickUpper, budget: b }) : null;
}
const poolPrice = () => lpTx.usdgPerStock({ sqrtPriceX96: cur.sqrtP, usdgIs0: cur.may.usdgIs0, stockDecimals: cur.may.stock.decimals });
const deviation = () => (cur.ref ? (poolPrice() / cur.ref.usd - 1) * 100 : NaN);
const risky = () => !Number.isFinite(deviation()) || Math.abs(deviation()) > DEV_ASK;

/** The most this wallet can tail with, in USDG, or null. */
function most() {
  const ref = cur?.sqrtP && me.info ? tailPlan({ sqrtPriceX96: cur.sqrtP, usdgIs0: cur.may.usdgIs0, tickLower: cur.tickLower, tickUpper: cur.tickUpper, budget: 100_000_000n }) : null;
  return ref ? mostBudget({ plan: ref, budget: 100, usdgBalance: me.info.usdg.balance, stockBalance: me.info.stock.balance, sqrtPriceX96: cur.sqrtP, usdgIs0: cur.may.usdgIs0 }) : null;
}

/** Signatures still needed, in order: two per token that isn't approved yet, then the position itself. */
function todo(pl) {
  const i = me.info;
  const out = [];
  const now = Date.now() / 1000;
  const tokens = [
    { symbol: "USDG", address: cur.usdg, need: pl.usdg.max, have: i?.usdg },
    { symbol: cur.may.stock.symbol, address: cur.may.stock.address, need: pl.stock.max, have: i?.stock },
  ].filter((t) => t.need > 0n);
  for (const t of tokens) {
    out.push({ key: "approve", t, label: `Approve ${t.symbol}, exact amount`, done: !!t.have && t.have.erc20 >= t.need });
    out.push({ key: "permit", t, label: `Let Uniswap use that ${t.symbol} for 30 minutes`, done: !!t.have && t.have.permit >= t.need && t.have.until > now + 120 });
  }
  out.push({ key: "mint", label: "Add the liquidity", done: false });
  return out;
}

function nextStep(pl) {
  if (!wallet()) return { key: "noWallet" };
  if (!me.account) return { key: "connect" };
  if (me.chainOk === false) return { key: "switch" };
  if (!pl) return { key: "bad" };
  const i = me.info;
  if (!i) return { key: "wait" };
  if (i.eth === 0n) return { key: "gas" };
  const { stock } = cur.may;
  if (i.usdg.balance < pl.usdg.max) {
    const b = most();
    return b >= MIN_USDG ? { key: "fit", fit: b } : { key: "low" };
  }
  if (i.stock.balance < pl.stock.max) {
    const b = Number(budget()) / 1e6;
    const fit = Math.floor(b * (Number((i.stock.balance * 10000n) / pl.stock.max) / 10000) * 100) / 100;
    if (fit >= MIN_USDG && fit >= b * 0.97) return { key: "fit", fit }; // a small price move since the purchase
    // Buy exactly what is missing plus 0.5%, with USDG if enough is left for it, otherwise with ETH.
    const unit = 10n ** BigInt(Math.max(0, stock.decimals - 6));
    const missing = formatUnits((((pl.stock.max - i.stock.balance) * 1005n) / 1000n / unit + 1n) * unit, stock.decimals);
    const left = Number(formatUnits(i.usdg.balance - pl.usdg.max, 6));
    return { key: "buy", missing, base: left >= Number(missing) * poolPrice() * 1.03 ? "USDG" : "ETH" };
  }
  return { key: "run", list: todo(pl) };
}

/* ---------- drawing ---------- */
const WHY = {
  pair: "This pool doesn't pair a stock token with USDG, so RETRA can't add to it for you.",
  token: "One of these tokens isn't on RETRA's list of stock tokens. Tokens with a copied name exist, so RETRA won't add to this pool.",
  hook: "This pool runs custom code (a hook) that RETRA hasn't reviewed, so RETRA won't add to it.",
  fee: "This pool charges more than 1% per swap, so RETRA won't add to it.",
};

function uniswapLink() {
  const k = cur.key;
  const name = (a) => (a === ZERO ? "ETH" : a);
  const url = new URL("https://app.uniswap.org/positions/create/v4");
  url.searchParams.set("chain", "robinhood");
  url.searchParams.set("currencyA", name(k.currency0));
  url.searchParams.set("currencyB", name(k.currency1));
  url.searchParams.set("fee", JSON.stringify({ feeAmount: k.fee, tickSpacing: k.tickSpacing, isDynamic: (k.fee & 0x800000) !== 0 }));
  url.searchParams.set("hook", k.hooks);
  return url.toString();
}

const STATUS = { in: "In range", below: "Out of range · below", above: "Out of range · above" };

function render() {
  const loaded = cur && cur.key;
  const ok = loaded && cur.may.ok;
  $("form").hidden = !ok || !!cur.done;
  const linkOk = loaded && (ok || ["pair", "fee"].includes(cur.may.why)); // no link to a pool with an unknown token or hook
  $("uni").hidden = !linkOk;
  $("msg").dataset.tone = ui.tone;
  $("msg").innerHTML = ui.msg ? `<span>${esc(ui.msg)}</span>${ui.html}` : "";
  if (!cur) return;
  if (!loaded) {
    $("body").innerHTML = cur.loading
      ? `<p class="muted">Reading position #${esc(cur.id)} from Robinhood Chain…</p>`
      : cur.gone
        ? `<p class="muted">Position #${esc(cur.id)} no longer exists, so there is nothing to copy.</p>`
        : `<p class="muted">Couldn't read this position right now.</p><button type="button" class="btn btn--ghost btn--sm" data-t="retry">Try again</button>`;
    return;
  }
  const v = cur.view;
  const raw = statusOf(1n, cur.tick, cur.tickLower, cur.tickUpper);
  const st = v.status(raw);
  const full = isFullRange(cur.tickLower, cur.tickUpper, cur.key.tickSpacing);
  $("uni").href = uniswapLink();
  $("body").innerHTML = `<div class="composer__pos"><strong>${esc(v.base)} / ${esc(v.quote)}</strong><span class="mono muted"><a href="${explorerLink(esc(cur.id))}" target="_blank" rel="noopener">#${esc(cur.id)}</a> · ${cur.sqrtP ? STATUS[st] : "Pool not open"}</span></div>
    <dl class="kv">
      <div><dt>Range (${esc(v.quote)} per ${esc(v.base)})</dt><dd class="mono">${esc(rangeText(v, cur.tickLower, cur.tickUpper, cur.key.tickSpacing))}</dd></div>
      <div><dt>Pool price now</dt><dd class="mono">${cur.sqrtP ? esc(v.fmt(cur.tick)) : "—"}</dd></div>
    </dl>
    ${cur.liquidity === 0n ? `<p class="swap__msg" data-tone="warn">The caller has closed this position.</p>` : ""}
    ${ok ? "" : `<p class="swap__msg" data-tone="warn">${WHY[cur.may.why]}</p>${linkOk ? `<p class="muted">You can still open the pool in the Uniswap app${full ? " and choose Full range" : " and type in this range"}.</p>` : ""}`}`;
  if (!ok || cur.done) return;

  const pl = plan();
  const step = nextStep(pl);
  const { stock } = cur.may;
  const rows = [];
  if (pl) {
    const part = [pl.usdg.max > 0n ? `${amt(pl.usdg.need, 6)} USDG` : "", pl.stock.max > 0n ? `${amt(pl.stock.need, stock.decimals)} ${stock.symbol}` : ""].filter(Boolean).join(" + ");
    rows.push(["You put in", part]);
  }
  if (me.info) rows.push(["You have", `${amt(me.info.usdg.balance, 6)} USDG · ${amt(me.info.stock.balance, stock.decimals)} ${stock.symbol}`]);
  const dev = deviation();
  rows.push(["Pool vs Chainlink price", cur.ref ? `${dev > 0 ? "+" : ""}${dev.toFixed(2)}% · ${ago(cur.ref.updatedAt)}` : "Can't check", !(Math.abs(dev) <= DEV_WARN)]);
  $("rows").innerHTML = rows.map(([k, val, warn]) => `<div><dt>${esc(k)}</dt><dd class="mono${warn ? " warn" : ""}">${esc(val)}</dd></div>`).join("");

  const notes = [];
  if (raw !== "in") {
    const token = pl ? (pl.usdg.max > 0n ? "USDG" : stock.symbol) : "one token";
    notes.push(["", `The price is outside this range now. You put in ${token} only, and earn no fees until the price comes back into the range.`]);
  }
  if (!cur.ref) notes.push(["warn", `There is no Chainlink price to check this pool against. If the pool price is wrong, you lose money to traders.`]);
  else if (Math.abs(dev) > DEV_WARN) {
    notes.push(["warn", `The pool price is ${Math.abs(dev).toFixed(2)}% ${dev > 0 ? "above" : "below"} the Chainlink price. Traders can earn that gap from whoever adds liquidity.${cur.may.retra ? " For RETRA pools, look at the Pools tab first: it can set the price of a nearly empty pool." : ""}`]);
  }
  $("notes").innerHTML = notes.map(([tone, text]) => `<p class="swap__msg" data-tone="${tone}">${esc(text)}</p>`).join("");
  $("ackRow").hidden = !risky();

  const list = pl ? todo(pl) : [];
  const at = step.key === "run" ? list.findIndex((x) => !x.done) : -1;
  $("steps").innerHTML = list.map((x, i) => `<li class="${x.done ? "is-done" : i === at ? "is-next" : ""}"><span class="swap__stepn mono">${x.done ? "✓" : i + 1}</span>${esc(x.label)}</li>`).join("");
  const left = list.filter((x) => !x.done).length;
  $("most").hidden = !(most() >= MIN_USDG) || ui.busy;
  input.disabled = ui.busy;

  const go = $("go");
  go.textContent = ui.busy
    ? "Working…"
    : {
        noWallet: "Connect wallet",
        connect: "Connect wallet",
        switch: "Switch to Robinhood Chain",
        bad: `Type at least ${MIN_USDG} USDG`,
        wait: "Checking your wallet…",
        gas: "You need a little ETH for gas",
        low: "Not enough USDG",
        fit: `Use ${num(step.fit)} USDG instead`,
        buy: `Buy ${step.missing} ${stock.symbol} first`,
        run: left > 1 ? `Tail it · ${left} confirmations in your wallet` : "Tail it · 1 confirmation in your wallet",
      }[step.key];
  go.disabled = ui.busy || ["bad", "wait", "gas", "low"].includes(step.key) || (step.key === "run" && risky() && !ui.ack);
}

/* ---------- sending ---------- */
async function send(to, data, what) {
  say(`${what}: confirm it in your wallet.`);
  const hash = await walletClient().sendTransaction({ account: me.account, to, data, chain });
  say(`${what}: sent, waiting for the chain…`, "", txHtml(hash));
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180000 }).catch((e) => {
    throw Object.assign(e, { hash });
  });
  if (receipt.status !== "success") throw Object.assign(new Error("reverted"), { hash });
  return receipt;
}

/** All signatures in a row: the visitor taps once here and confirms each one in the wallet. */
async function run() {
  lock = plan(); // keeps the approvals exact: the same amounts are used for the last step
  const my = seq;
  const still = () => dlg.open && my === seq;
  for (let guard = 0; guard < 6; guard++) {
    await readChainId();
    if (!me.chainOk) throw new Error("Your wallet is on another network. Switch to Robinhood Chain and try again.");
    await readWallet();
    const step = nextStep(lock);
    if (step.key !== "run" || !still()) return;
    const next = step.list.find((x) => !x.done);
    render();
    if (next.key === "approve") {
      await send(next.t.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, next.t.need] }), next.label);
    } else if (next.key === "permit") {
      const until = Math.floor(Date.now() / 1000) + 1800;
      await send(PERMIT2, encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [next.t.address, PM, next.t.need, until] }), next.label);
    } else {
      return mint(still);
    }
    if (!still()) return;
  }
}

async function mint(still) {
  // The price may have moved during the approvals: read it again before the last signature.
  const wasRisky = risky();
  Object.assign(cur, await readSlot(cur.poolId));
  await readRef();
  const now = tailNeeds({ sqrtPriceX96: cur.sqrtP, sqrtLower: lpTx.sqrtAtTick(cur.tickLower), sqrtUpper: lpTx.sqrtAtTick(cur.tickUpper), usdgIs0: cur.may.usdgIs0, liquidity: lock.liquidity });
  const moved = now.usdg.need > lock.usdg.max || now.stock.need > lock.stock.max;
  if (!still()) return;
  if (moved || (risky() && !wasRisky)) {
    lock = null;
    return say("The price moved while you were confirming. Nothing was added. Check the new amounts and go on.", "warn");
  }
  const unlock = lpTx.mintUnlockData(enc, { key: cur.key, liquidity: lock.liquidity, amount0Max: lock.max0, amount1Max: lock.max1, owner: me.account, tickLower: cur.tickLower, tickUpper: cur.tickUpper });
  const data = encodeFunctionData({ abi: pmAbi, functionName: "modifyLiquidities", args: [unlock, BigInt(Math.floor(Date.now() / 1000) + 1200)] });
  say("Testing the transaction before you sign…");
  try {
    await client.call({ account: me.account, to: PM, data });
  } catch (e) {
    console.error("RETRA tail: simulation failed", e);
    lock = null;
    return say("The test failed, so nothing was sent. The price may have moved: try again in a moment.", "error");
  }
  const receipt = await send(PM, data, "Add the liquidity");
  const minted = receipt.logs.find((l) => l.address.toLowerCase() === PM && l.topics.length === 4 && BigInt(l.topics[1]) === 0n);
  cur.done = true;
  say(`Done. Your own position${minted ? ` #${BigInt(minted.topics[3])}` : ""} is open with the same range.`, "ok", `${txHtml(receipt.transactionHash)}<a href="#positions" data-t="mine">See my positions</a>`);
}

const PROBLEM = {
  rejected: "Cancelled in your wallet. Nothing more was sent.",
  open: "Your wallet already has a request open. Open the wallet to finish or cancel it.",
  slow: "Sent, but not confirmed yet. It can still go through, so check the transaction before you try again.",
  gas: "Not enough ETH for the network fee. Nothing was sent. Add a little ETH on Robinhood Chain and try again.",
  wallet: "Your wallet lost its connection. Open it, or reload this page, and try again.",
};

async function onGo() {
  if (ui.busy || !cur?.may?.ok) return;
  const step = nextStep(plan());
  if (step.key === "noWallet") return say("No wallet found in this browser. On a phone, open RETRA inside your wallet app. On a computer, install OKX Wallet, MetaMask or Rabby.", "warn");
  if (step.key === "fit") {
    input.value = String(step.fit);
    return onInput();
  }
  if (step.key === "buy") {
    const symbol = cur.may.stock.symbol;
    back.dataset.id = cur.id;
    back.querySelector("span").textContent = `You are buying ${symbol} to tail position #${cur.id}. When the swap is done, go back.`;
    back.hidden = false;
    dlg.close();
    const detail = { symbol, dir: "buy", base: step.base, mode: "out", amount: step.missing };
    location.hash = "#swap";
    setTimeout(() => window.dispatchEvent(new CustomEvent("retra:swap", { detail })), 0); // swap.js listens for this
    return;
  }
  ui.busy = true;
  render();
  try {
    if (step.key === "connect") {
      const [a] = await wallet().request({ method: "eth_requestAccounts" });
      me.account = a ? getAddress(a) : null;
      await readChainId();
      await readWallet();
      say("");
    } else if (step.key === "switch") {
      await switchChain();
      await readChainId();
      await readWallet();
      say("");
    } else if (step.key === "run") {
      await run();
    }
  } catch (e) {
    const what = walletProblem(e);
    if (what === "slow") cur.done = true; // it can still go through: don't offer to send a second one
    if (what) say(PROBLEM[what], "warn", e.hash ? txHtml(e.hash) : "");
    else if (e?.hash) say("The transaction failed on the chain. Only the network fee was spent.", "error", txHtml(e.hash));
    else say(e?.shortMessage || e?.message || String(e), "error");
  } finally {
    lock = null;
    ui.busy = false;
    await readWallet().catch(() => {});
    render();
  }
}

async function switchChain() {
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

/* ---------- events ---------- */
function onInput() {
  typed.set(cur.id, input.value);
  Object.assign(ui, { msg: "", tone: "", html: "" });
  render();
}
input.addEventListener("input", onInput);
dlg.querySelector("form").addEventListener("submit", (e) => e.preventDefault());
$("ack").addEventListener("change", (e) => {
  ui.ack = e.target.checked;
  render();
});
dlg.addEventListener("click", (e) => {
  const el = e.target.closest("[data-t]");
  const k = el && el.dataset.t;
  if (k === "close" || k === "mine") dlg.close();
  else if (k === "go") onGo();
  else if (k === "retry") openTail(cur.id);
  else if (k === "most") {
    input.value = String(most());
    onInput();
  }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tail]");
  if (b) openTail(b.dataset.tail);
});
for (const ev of ["accountsChanged", "chainChanged"]) {
  wallet()?.on?.(ev, async () => {
    if (!dlg.open || ui.busy) return;
    await findWallet();
    await readWallet().catch(() => {});
    render();
  });
}
// A fresh price every 15 seconds while the dialog is open and nothing is being signed.
setInterval(async () => {
  if (!dlg.open || document.hidden || ui.busy || !cur?.may?.ok || cur.done) return;
  const my = seq;
  try {
    const slot = await readSlot(cur.poolId);
    if (my !== seq || ui.busy) return;
    Object.assign(cur, slot);
    await Promise.all([readRef(), readWallet()]);
    if (my === seq && !ui.busy) render();
  } catch (e) {
    /* the numbers on screen stay; they are read again before anything is signed */
  }
}, 15000);

const wanted = new URL(location.href).searchParams.get("tail");
if (wanted) {
  const u = new URL(location.href);
  u.searchParams.delete("tail");
  history.replaceState(null, "", u); // so a refresh doesn't open it again
  openTail(wanted);
}
