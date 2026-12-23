/*
 * RETRA Tail: copy a callout's position (same Uniswap v4 pool, same price range) with your own size, inside RETRA.
 *
 * The position is read from the chain by its number, never from the callouts server, and only pools that pass
 * tailPool() (tail-math.js) can be used here: USDG (on Elysium: USDC or HYPE) with a listed stock token, no hook and a
 * fee of 1% or less, or one of RETRA's own pools. For any other pool the dialog shows the range and a link to the Uniswap app.
 * The transactions go through Uniswap's own PositionManager and Permit2, signed in the visitor's wallet: approvals for
 * the exact amount, at most 1% more of each token than shown, and a simulation before the last signature. HYPE needs no
 * approval: it is sent with the transaction, and the part that isn't used comes back in the same transaction.
 *
 * Opens from any button with data-tail="<token id>" (and data-chain="elysium"), or from a link:
 * app/?tail=<token id>#feed, app/?chain=elysium&tail=<token id>#feed
 */
import {
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  keccak256,
  parseAbi,
  parseAbiParameters,
  parseUnits,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { NETS, netOf } from "./nets.js?v=3";
import { PERMIT2, erc20Abi, permit2Abi } from "./swap-tx.js?v=11";
import * as lpTx from "./lp-tx.js?v=6";
import { cashPerStock, mostBudget, tailNeeds, tailPlan, tailPool } from "./tail-math.js?v=2";
import { ago, chainlinkPrices, ethUsd } from "./prices.js?v=2";
import { walletProblem } from "./wallet-errors.js?v=1";
import { esc, explorerLink, isFullRange, rangeText, short, statusOf, viewOf } from "./callout-lib.js?v=4";

const ZERO = "0x0000000000000000000000000000000000000000";
const DEV_WARN = 2; // % between the pool and Chainlink: say it
const DEV_ASK = 5; // %: also ask for a tick

let net = NETS.robinhood; // the chain of the position in the dialog; it only changes in openTail(), never while signing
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
const walletClient = () => createWalletClient({ chain: net.viem, transport: custom(wallet()) });
const coin = () => net.chain.nativeCurrency.symbol; // ETH or HYPE

/* ---------- lists: what may be tailed ---------- */
const listsP = new Map(); // one per chain
function lists(on) {
  if (!listsP.has(on.key)) {
    const get = (f) =>
      fetch(new URL(f, import.meta.url), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    listsP.set(
      on.key,
      Promise.all([get(on.poolsFile), on.retraPools ? get("retra-pools.json") : { pools: [] }])
        .then(([p, r]) => ({ usdg: p.usdg.address, dollar: p.usdg.symbol || "USDG", tokens: p.tokens, retraPools: r.pools, native: !!on.tail.coin, quoter: p.quoter, coinPools: p.ethUsdgPools }))
        .catch((e) => {
          listsP.delete(on.key); // try again next time
          throw e;
        })
    );
  }
  return listsP.get(on.key);
}

/* ---------- state ---------- */
let cur = null; // the position in the dialog
let seq = 0;
const me = { account: null, chainOk: null, info: null };
const typed = new Map(); // chain and token id -> amount, so it is still there after buying the stock token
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
    <div class="tail__row"><input id="tailAmount" class="input mono" type="text" inputmode="decimal" autocomplete="off" /><span class="mono" data-t="unit">USDG</span><button type="button" class="btn btn--ghost btn--sm" data-t="most" hidden>Max</button></div>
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
  openTail(back.dataset.id, back.dataset.chain);
});

function say(msg, tone = "", html = "") {
  Object.assign(ui, { msg, tone, html });
  render();
}
const txHtml = (hash) => ` <a href="${esc(`${net.chain.explorer}/tx/${hash}`)}" target="_blank" rel="noopener">View transaction ↗</a>`;

/* ---------- reading ---------- */
async function readPosition(id) {
  const PM = net.positionManager;
  const [info, liq] = await net.client.multicall({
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
  const s = await net.client.readContract({ address: net.stateView, abi: svAbi, functionName: "getSlot0", args: [poolId] });
  return { sqrtP: s[0], tick: Number(s[1]) };
};

async function meta(address, l) {
  if (address === ZERO) return { symbol: coin(), decimals: 18 };
  if (address.toLowerCase() === l.usdg.toLowerCase()) return { symbol: l.dollar, decimals: 6 };
  const known = l.tokens.find((x) => x.address.toLowerCase() === address.toLowerCase());
  if (known) return { symbol: known.symbol, decimals: known.decimals };
  const [s, d] = await net.client.multicall({ allowFailure: true, contracts: [{ address, abi: tokenAbi, functionName: "symbol" }, { address, abi: tokenAbi, functionName: "decimals" }] });
  return { symbol: s.status === "success" ? String(s.result).slice(0, 12) : short(address), decimals: d.status === "success" ? Number(d.result) : 18 };
}

export async function openTail(id, chain) {
  id = String(id);
  if (!/^\d{1,30}$/.test(id) || ui.busy) return;
  const my = ++seq;
  net = netOf(chain);
  cur = { id, loading: true };
  lock = null;
  me.info = null;
  Object.assign(ui, { ack: false, msg: "", tone: "", html: "" });
  $("ack").checked = false;
  input.value = "";
  if (!dlg.open) dlg.showModal();
  render();
  try {
    const [l, p] = await Promise.all([lists(net), readPosition(id)]);
    if (my !== seq) return;
    if (p.gone) {
      cur = { id, gone: true };
      return render();
    }
    const [slot, m0, m1] = await Promise.all([readSlot(p.poolId), meta(p.key.currency0, l), meta(p.key.currency1, l)]);
    if (my !== seq) return;
    const may = tailPool(p.key, l);
    // The size is typed in the token next to the stock: USDG, USDC or HYPE.
    const cash = may.native ? { symbol: coin(), decimals: 18, digits: 4, ...net.tail.coin } : { symbol: l.dollar, address: l.usdg, decimals: 6, digits: 2, min: net.tail.min, start: net.tail.start };
    cur = { id, ...p, ...slot, m0, m1, may, cash, l, view: viewOf(p.key.currency0, m0, p.key.currency1, m1) };
    input.value = typed.get(typedKey()) || cash.start;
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

const typedKey = () => `${net.key}:${cur.id}`;

/** The stock's real price in the pool's own cash: Chainlink (on Robinhood Chain) × shares per token, ÷ the price of HYPE. */
async function readRef() {
  if (!cur.may.ok) return;
  const { stock, native } = cur.may;
  try {
    const [cl, perCoin] = await Promise.all([chainlinkPrices(NETS.robinhood.client), native ? ethUsd(net.client, cur.l.quoter, cur.l.coinPools) : 1]);
    const c = cl.get(stock.feed || stock.symbol);
    cur.ref = c && perCoin ? { price: (c.usd * (stock.perShare || 1)) / perCoin, updatedAt: c.updatedAt } : null;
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
  me.chainOk = me.account ? parseInt(await wallet().request({ method: "eth_chainId" }), 16) === net.chain.id : null;
}

async function readWallet() {
  if (!cur?.may?.ok || !me.account) return (me.info = null);
  const { stock } = cur.may;
  const account = me.account;
  const side = (token) => [
    { address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    { address: token, abi: erc20Abi, functionName: "allowance", args: [account, PERMIT2] },
    { address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [account, token, net.positionManager] },
  ];
  const { cash } = cur;
  const [r, eth] = await Promise.all([net.client.multicall({ allowFailure: false, contracts: [...side(stock.address), ...(cash.address ? side(cash.address) : [])] }), net.client.getBalance({ address: account })]);
  if (account !== me.account || cur?.cash !== cash) return;
  const of = (i) => ({ balance: r[i], erc20: r[i + 1], permit: r[i + 2][0], until: Number(r[i + 2][1]) });
  // Of the chain's own coin a little stays behind for the network fee.
  me.info = { stock: of(0), cash: cash.address ? of(3) : { balance: eth > net.gasReserve ? eth - net.gasReserve : 0n }, eth };
}

/* ---------- what to do next ---------- */
function budget() {
  const s = input.value.replace(",", ".").trim();
  if (!/^\d*\.?\d{0,6}$/.test(s) || !(Number(s) >= cur.cash.min)) return null;
  return parseUnits(s, cur.cash.decimals);
}
function plan() {
  if (lock) return lock;
  const b = budget();
  return b && cur.sqrtP ? tailPlan({ sqrtPriceX96: cur.sqrtP, cashIs0: cur.may.cashIs0, tickLower: cur.tickLower, tickUpper: cur.tickUpper, budget: b }) : null;
}
const poolPrice = () => cashPerStock({ sqrtPriceX96: cur.sqrtP, cashIs0: cur.may.cashIs0, stockDecimals: cur.may.stock.decimals, cashDecimals: cur.cash.decimals });
const deviation = () => (cur.ref ? (poolPrice() / cur.ref.price - 1) * 100 : NaN);
const risky = () => !Number.isFinite(deviation()) || Math.abs(deviation()) > DEV_ASK;

/** The most this wallet can tail with, in the pool's cash, or null. */
function most() {
  const ref = cur?.sqrtP && me.info ? tailPlan({ sqrtPriceX96: cur.sqrtP, cashIs0: cur.may.cashIs0, tickLower: cur.tickLower, tickUpper: cur.tickUpper, budget: parseUnits("100", cur.cash.decimals) }) : null;
  return ref ? mostBudget({ plan: ref, budget: 100, cashBalance: me.info.cash.balance, stockBalance: me.info.stock.balance, sqrtPriceX96: cur.sqrtP, cashIs0: cur.may.cashIs0, cashDecimals: cur.cash.decimals, digits: cur.cash.digits }) : null;
}

/** Signatures still needed, in order: two per token that isn't approved yet (HYPE needs none), then the position itself. */
function todo(pl) {
  const i = me.info;
  const out = [];
  const now = Date.now() / 1000;
  const tokens = [
    { symbol: cur.cash.symbol, address: cur.cash.address, need: pl.cash.max, have: i?.cash },
    { symbol: cur.may.stock.symbol, address: cur.may.stock.address, need: pl.stock.max, have: i?.stock },
  ].filter((t) => t.address && t.need > 0n);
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
  const { cash } = cur;
  const smaller = () => {
    const b = most();
    return b >= cash.min ? { key: "fit", fit: b } : { key: "low" };
  };
  if (i.cash.balance < pl.cash.max) return smaller();
  if (i.stock.balance < pl.stock.max) {
    const b = Number(formatUnits(budget(), cash.decimals));
    const cut = 10 ** cash.digits;
    const fit = Math.floor(b * (Number((i.stock.balance * 10000n) / pl.stock.max) / 10000) * cut) / cut;
    if (fit >= cash.min && fit >= b * 0.97) return { key: "fit", fit }; // a small price move since the purchase
    // Buy exactly what is missing plus 0.5%, with the same cash if enough is left for it. If not: with ETH or HYPE next to
    // a dollar pair, and a smaller size when that coin is the cash itself.
    const unit = 10n ** BigInt(Math.max(0, stock.decimals - 6));
    const missing = formatUnits((((pl.stock.max - i.stock.balance) * 1005n) / 1000n / unit + 1n) * unit, stock.decimals);
    const left = Number(formatUnits(i.cash.balance - pl.cash.max, cash.decimals));
    const enough = left >= Number(missing) * poolPrice() * 1.03;
    if (cur.may.native) return enough ? { key: "buy", missing, base: "ETH" } : smaller();
    return { key: "buy", missing, base: enough ? "USDG" : "ETH" };
  }
  return { key: "run", list: todo(pl) };
}

/* ---------- drawing ---------- */
const WHY = {
  pair: () => `This pool doesn't pair a stock token with ${cur.l.dollar}${cur.l.native ? ` or ${coin()}` : ""}, so RETRA can't add to it for you.`,
  token: () => "One of these tokens isn't on RETRA's list of stock tokens. Tokens with a copied name exist, so RETRA won't add to this pool.",
  hook: () => "This pool runs custom code (a hook) that RETRA hasn't reviewed, so RETRA won't add to it.",
  fee: () => "This pool charges more than 1% per swap, so RETRA won't add to it.",
};

function uniswapLink() {
  const k = cur.key;
  const name = (a) => (a === ZERO ? "ETH" : a);
  const url = new URL("https://app.uniswap.org/positions/create/v4");
  url.searchParams.set("chain", net.uniswap);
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
      ? `<p class="muted">Reading position #${esc(cur.id)} from ${esc(net.chain.name)}…</p>`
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
  $("body").innerHTML = `<div class="composer__pos"><strong>${esc(v.base)} / ${esc(v.quote)}</strong><span class="mono muted"><a href="${esc(explorerLink(cur.id, net.key))}" target="_blank" rel="noopener">#${esc(cur.id)}</a> · ${esc(net.chain.name)} · ${cur.sqrtP ? STATUS[st] : "Pool not open"}</span></div>
    <dl class="kv">
      <div><dt>Range (${esc(v.quote)} per ${esc(v.base)})</dt><dd class="mono">${esc(rangeText(v, cur.tickLower, cur.tickUpper, cur.key.tickSpacing))}</dd></div>
      <div><dt>Pool price now</dt><dd class="mono">${cur.sqrtP ? esc(v.fmt(cur.tick)) : "—"}</dd></div>
    </dl>
    ${cur.liquidity === 0n ? `<p class="swap__msg" data-tone="warn">The caller has closed this position.</p>` : ""}
    ${ok ? "" : `<p class="swap__msg" data-tone="warn">${esc(WHY[cur.may.why]())}</p>${linkOk ? `<p class="muted">You can still open the pool in the Uniswap app${full ? " and choose Full range" : " and type in this range"}.</p>` : ""}`}`;
  if (!ok || cur.done) return;

  const pl = plan();
  const step = nextStep(pl);
  const { stock } = cur.may;
  const { cash } = cur;
  $("unit").textContent = cash.symbol;
  const rows = [];
  if (pl) {
    const part = [pl.cash.max > 0n ? `${amt(pl.cash.need, cash.decimals)} ${cash.symbol}` : "", pl.stock.max > 0n ? `${amt(pl.stock.need, stock.decimals)} ${stock.symbol}` : ""].filter(Boolean).join(" + ");
    rows.push(["You put in", part]);
  }
  if (me.info) rows.push(["You have", `${amt(cash.address ? me.info.cash.balance : me.info.eth, cash.decimals)} ${cash.symbol} · ${amt(me.info.stock.balance, stock.decimals)} ${stock.symbol}`]);
  const dev = deviation();
  rows.push(["Pool vs Chainlink price", cur.ref ? `${dev > 0 ? "+" : ""}${dev.toFixed(2)}% · ${ago(cur.ref.updatedAt)}` : "Can't check", !(Math.abs(dev) <= DEV_WARN)]);
  $("rows").innerHTML = rows.map(([k, val, warn]) => `<div><dt>${esc(k)}</dt><dd class="mono${warn ? " warn" : ""}">${esc(val)}</dd></div>`).join("");

  const notes = [];
  if (raw !== "in") {
    const token = pl ? (pl.cash.max > 0n ? cash.symbol : stock.symbol) : "one token";
    notes.push(["", `The price is outside this range now. You put in ${token} only, and earn no fees until the price comes back into the range.`]);
  }
  if (cur.may.native && pl && pl.cash.max > 0n) notes.push(["", `The transaction carries up to 1% more ${cash.symbol} than shown, in case the price moves. What isn't used comes back in the same transaction.`]);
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
  $("most").hidden = !(most() >= cash.min) || ui.busy;
  input.disabled = ui.busy;

  const go = $("go");
  go.textContent = ui.busy
    ? "Working…"
    : {
        noWallet: "Connect wallet",
        connect: "Connect wallet",
        switch: `Switch to ${net.chain.name}`,
        bad: `Type at least ${cash.min} ${cash.symbol}`,
        wait: "Checking your wallet…",
        gas: `You need a little ${coin()} for gas`,
        low: `Not enough ${cash.symbol}`,
        fit: `Use ${num(step.fit, cash.digits)} ${cash.symbol} instead`,
        buy: `Buy ${step.missing} ${stock.symbol} first`,
        run: left > 1 ? `Tail it · ${left} confirmations in your wallet` : "Tail it · 1 confirmation in your wallet",
      }[step.key];
  go.disabled = ui.busy || ["bad", "wait", "gas", "low"].includes(step.key) || (step.key === "run" && risky() && !ui.ack);
}

/* ---------- sending ---------- */
async function send(to, data, what, value = 0n) {
  say(`${what}: confirm it in your wallet.`);
  const hash = await walletClient().sendTransaction({ account: me.account, to, data, value, chain: net.viem });
  say(`${what}: sent, waiting for the chain…`, "", txHtml(hash));
  const receipt = await net.client.waitForTransactionReceipt({ hash, timeout: 180000 }).catch((e) => {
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
    if (!me.chainOk) throw new Error(`Your wallet is on another network. Switch to ${net.chain.name} and try again.`);
    await readWallet();
    const step = nextStep(lock);
    if (step.key !== "run" || !still()) return;
    const next = step.list.find((x) => !x.done);
    render();
    if (next.key === "approve") {
      await send(next.t.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, next.t.need] }), next.label);
    } else if (next.key === "permit") {
      const until = Math.floor(Date.now() / 1000) + 1800;
      await send(PERMIT2, encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [next.t.address, net.positionManager, next.t.need, until] }), next.label);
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
  const now = tailNeeds({ sqrtPriceX96: cur.sqrtP, sqrtLower: lpTx.sqrtAtTick(cur.tickLower), sqrtUpper: lpTx.sqrtAtTick(cur.tickUpper), cashIs0: cur.may.cashIs0, liquidity: lock.liquidity });
  const moved = now.cash.need > lock.cash.max || now.stock.need > lock.stock.max;
  if (!still()) return;
  if (moved || (risky() && !wasRisky)) {
    lock = null;
    return say("The price moved while you were confirming. Nothing was added. Check the new amounts and go on.", "warn");
  }
  const unlock = lpTx.mintUnlockData(enc, { key: cur.key, liquidity: lock.liquidity, amount0Max: lock.max0, amount1Max: lock.max1, owner: me.account, tickLower: cur.tickLower, tickUpper: cur.tickUpper });
  const data = encodeFunctionData({ abi: pmAbi, functionName: "modifyLiquidities", args: [unlock, BigInt(Math.floor(Date.now() / 1000) + 1200)] });
  const PM = net.positionManager;
  const value = cur.may.native ? lock.max0 : 0n; // HYPE goes along with the transaction; mintUnlockData returns what is left
  say("Testing the transaction before you sign…");
  try {
    await net.client.call({ account: me.account, to: PM, data, value });
  } catch (e) {
    console.error("RETRA tail: simulation failed", e);
    lock = null;
    return say("The test failed, so nothing was sent. The price may have moved: try again in a moment.", "error");
  }
  const receipt = await send(PM, data, "Add the liquidity", value);
  const minted = receipt.logs.find((l) => l.address.toLowerCase() === PM.toLowerCase() && l.topics.length === 4 && BigInt(l.topics[1]) === 0n);
  cur.done = true;
  const id = minted ? String(BigInt(minted.topics[3])) : "";
  const manage = id ? `<a href="${esc(`https://app.uniswap.org/positions/v4/${net.uniswap}/${id}`)}" target="_blank" rel="noopener">Withdraw or change it on Uniswap ↗</a>` : "";
  say(`Done. Your own position${id ? ` #${id}` : ""} is open with the same range.`, "ok", `${txHtml(receipt.transactionHash)}<a href="#positions" data-t="mine">See my positions</a>${manage}`);
}

const PROBLEM = {
  rejected: () => "Cancelled in your wallet. Nothing more was sent.",
  open: () => "Your wallet already has a request open. Open the wallet to finish or cancel it.",
  slow: () => "Sent, but not confirmed yet. It can still go through, so check the transaction before you try again.",
  gas: () => `Not enough ${coin()} for the network fee. Nothing was sent. Add a little ${coin()} on ${net.chain.name} and try again.`,
  wallet: () => "Your wallet lost its connection. Open it, or reload this page, and try again.",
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
    back.dataset.chain = net.key;
    back.querySelector("span").textContent = `You are buying ${symbol} to tail position #${cur.id}. When the swap is done, go back.`;
    back.hidden = false;
    dlg.close();
    const detail = { symbol, dir: "buy", base: step.base, mode: "out", amount: step.missing, chain: net.key };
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
    if (what) say(PROBLEM[what](), "warn", e.hash ? txHtml(e.hash) : "");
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
  const c = net.chain;
  try {
    await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: c.hex }] });
  } catch (e) {
    if ((e?.code ?? e?.data?.originalError?.code) !== 4902) throw e;
    await wallet().request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: c.hex, chainName: c.name, nativeCurrency: c.nativeCurrency, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer] }],
    });
  }
}

/* ---------- events ---------- */
function onInput() {
  typed.set(typedKey(), input.value);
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
  else if (k === "retry") openTail(cur.id, net.key);
  else if (k === "most") {
    input.value = String(most());
    onInput();
  }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tail]");
  if (b) openTail(b.dataset.tail, b.dataset.chain);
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
  openTail(wanted, u.searchParams.get("chain"));
}
