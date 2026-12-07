/*
 * RETRA Portfolio: what a wallet holds on Robinhood Chain (ETH, USDG and every stock token RETRA lists),
 * valued in dollars. Read-only: works for the connected wallet or any address typed in, and never asks
 * for a signature.
 * Prices: stock tokens at Chainlink's price (prices.js; the age is shown, since Chainlink stops updating
 * while the US market is closed); NFLX, which has no Chainlink feed, at the best pool's price for selling
 * one token for USDG; ETH from the best USDG/ETH pool; USDG at $1.
 * "Buy" / "Sell" open the Swap tab on that token (swap.js listens for the "retra:swap" event).
 */
import { createPublicClient, defineChain, fallback, formatUnits, getAddress, http, isAddress, parseAbi, parseUnits } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN, CONTRACTS } from "./chain.js?v=6";
import { ago, chainlinkPrices, ethUsd, usd } from "./prices.js?v=1";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
function fmtAmt(x) {
  if (!Number.isFinite(x) || x === 0) return "0";
  const a = Math.abs(x);
  return x.toLocaleString("en-US", { maximumFractionDigits: a >= 1000 ? 2 : a >= 1 ? 4 : 6 });
}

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
const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);
const mcAbi = parseAbi(["function getEthBalance(address addr) view returns (uint256 balance)"]);
const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

const S = {
  title: "Portfolio",
  sub: "What a wallet holds on Robinhood Chain: ETH, USDG and every stock token RETRA lists, valued in dollars. Read-only: nothing to sign.",
  label: "Wallet address",
  view: "View",
  mine: "Use my wallet",
  noWallet: "No wallet found in this browser. Paste any address instead.",
  bad: "That isn't a valid address (0x followed by 40 characters).",
  pick: "Connect your wallet or paste any address to see what it holds.",
  loading: "Reading balances from Robinhood Chain…",
  err: "Couldn't read the chain right now. Try again in a few seconds.",
  total: "Total value",
  stocks: "Stock tokens",
  cash: "USDG + ETH",
  token: "Token",
  balance: "Balance",
  price: "Price",
  value: "Value",
  share: "Share",
  empty: "This wallet holds none of these tokens yet.",
  buy: "Buy",
  sell: "Sell",
  srcCl: (when, old) => `Chainlink · ${when}${old ? " (market closed)" : ""}`,
  srcPool: "Pool price (no Chainlink feed)",
  srcEth: "USDG/ETH pool",
  srcUsdg: "Stablecoin, $1",
  noPrice: "No price",
  of: (who) => `Holdings of ${who}`,
  refresh: "Refresh",
  updated: (t) => `Updated ${t}`,
  fine:
    "Balances are read live from Robinhood Chain. Stock tokens are valued at Chainlink's price, the same one RETRA's real-price check uses; it stops updating while the US market is closed. NFLX has no Chainlink feed on Robinhood Chain, so it is valued at what one token sells for in the best pool. ETH is valued from the USDG/ETH pool. Values are estimates, not what a sale would pay.",
};

let data = null; // pools.json
let addr = null;
let seq = 0;
let last = null;

function shell() {
  const box = $("#viewPortfolio");
  box.innerHTML = `
    <header class="positions__head">
      <div>
        <h2>${esc(S.title)}</h2>
        <p class="muted feed__sub">${esc(S.sub)}</p>
      </div>
      <button type="button" class="btn btn--ghost btn--sm" id="pfRefresh">${esc(S.refresh)}</button>
    </header>
    <form class="lookup" id="pfLookup" novalidate>
      <label for="pfInput" class="mono muted">${esc(S.label)}</label>
      <div class="lookup__row">
        <input id="pfInput" class="input mono" type="text" placeholder="0x…" autocomplete="off" spellcheck="false" />
        <button type="submit" class="btn btn--ghost">${esc(S.view)}</button>
        <button type="button" class="btn btn--swap" id="pfMine">${esc(S.mine)}</button>
      </div>
      <p class="lookup__err" id="pfErr" role="alert"></p>
    </form>
    <p class="mono muted swap__status" id="pfStatus" role="status" aria-live="polite"></p>
    <dl class="pf__totals" id="pfTotals" hidden></dl>
    <div class="panel pf__panel" id="pfPanel" hidden>
      <div class="pools__scroll"><table class="ptable pf__table" id="pfTable"></table></div>
    </div>
    <p class="fine">${esc(S.fine)}</p>`;
  $("#pfLookup").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#pfInput").value.trim();
    if (!isAddress(v, { strict: false })) {
      $("#pfErr").textContent = S.bad;
      return;
    }
    $("#pfErr").textContent = "";
    show(getAddress(v));
  });
  $("#pfMine").addEventListener("click", async () => {
    if (!window.ethereum) {
      $("#pfErr").textContent = S.noWallet;
      return;
    }
    try {
      const [a] = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (a) {
        $("#pfErr").textContent = "";
        $("#pfInput").value = getAddress(a);
        show(getAddress(a));
      }
    } catch (e) {
      /* cancelled in the wallet */
    }
  });
  $("#pfRefresh").addEventListener("click", () => addr && show(addr));
  $("#pfTable").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-swap]");
    if (!b) return;
    const detail = { symbol: b.dataset.symbol, dir: b.dataset.swap, base: "USDG" };
    if (b.dataset.swap === "sell" && b.dataset.amount) detail.amount = b.dataset.amount;
    location.hash = "#swap";
    // Let the Swap tab open first, then point it at this token.
    setTimeout(() => window.dispatchEvent(new CustomEvent("retra:swap", { detail })), 0);
  });
}

// Best pool price in USDG for one token, for tokens without a Chainlink feed.
async function poolPrices(tokens) {
  const calls = [];
  const idx = [];
  tokens.forEach((tk) =>
    tk.pools.forEach((p) => {
      idx.push(tk.symbol);
      calls.push({
        address: data.quoter,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [
          {
            poolKey: { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks },
            zeroForOne: p.currency0.toLowerCase() === tk.address.toLowerCase(),
            exactAmount: parseUnits("1", tk.decimals),
            hookData: "0x",
          },
        ],
      });
    })
  );
  const out = new Map();
  if (!calls.length) return out;
  const res = await client.multicall({ allowFailure: true, batchSize: 32768, contracts: calls });
  res.forEach((r, i) => {
    if (r.status !== "success") return;
    const px = Number(formatUnits(r.result[0], data.usdg.decimals));
    if (px > (out.get(idx[i]) || 0)) out.set(idx[i], px);
  });
  return out;
}

async function show(a) {
  addr = a;
  const mySeq = ++seq;
  $("#pfStatus").textContent = S.loading;
  try {
    const [bals, cl, eth] = await Promise.all([
      client.multicall({
        allowFailure: true,
        batchSize: 32768,
        contracts: [
          { address: CONTRACTS.multicall3, abi: mcAbi, functionName: "getEthBalance", args: [a] },
          { address: data.usdg.address, abi: erc20Abi, functionName: "balanceOf", args: [a] },
          ...data.tokens.map((tk) => ({ address: tk.address, abi: erc20Abi, functionName: "balanceOf", args: [a] })),
        ],
      }),
      chainlinkPrices(client).catch(() => new Map()),
      ethUsd(client, data.quoter, data.ethUsdgPools, data.usdg.decimals).catch(() => null),
    ]);
    if (mySeq !== seq) return;
    const amt = (r, dec) => (r.status === "success" ? Number(formatUnits(r.result, dec)) : 0);
    const rows = [
      { symbol: "ETH", name: "Ether", amount: amt(bals[0], 18), price: eth, src: S.srcEth, cash: true },
      { symbol: "USDG", name: "Global Dollar", amount: amt(bals[1], data.usdg.decimals), price: 1, src: S.srcUsdg, cash: true },
      ...data.tokens.map((tk, i) => {
        const c = cl.get(tk.symbol);
        return { symbol: tk.symbol, name: tk.name, amount: amt(bals[i + 2], tk.decimals), raw: bals[i + 2], tk, price: c ? c.usd : null, src: c ? S.srcCl(ago(c.updatedAt), !c.fresh) : null };
      }),
    ];
    // Pool price only for held tokens without a Chainlink feed.
    const noFeed = rows.filter((r) => r.tk && r.price == null && r.amount > 0).map((r) => r.tk);
    if (noFeed.length) {
      const px = await poolPrices(noFeed).catch(() => new Map());
      if (mySeq !== seq) return;
      for (const r of rows) if (r.tk && r.price == null && px.has(r.symbol)) Object.assign(r, { price: px.get(r.symbol), src: S.srcPool });
    }
    for (const r of rows) r.value = r.price != null ? r.amount * r.price : null;
    last = { rows, at: new Date() };
    render();
  } catch (e) {
    if (mySeq !== seq) return;
    console.error("RETRA portfolio: read failed", e);
    $("#pfStatus").textContent = S.err;
  }
}

function render() {
  if (!last) return;
  const { rows, at } = last;
  const held = rows.filter((r) => r.amount > 0);
  const total = held.reduce((s, r) => s + (r.value || 0), 0);
  const stocks = held.filter((r) => !r.cash).reduce((s, r) => s + (r.value || 0), 0);
  const cash = held.filter((r) => r.cash).reduce((s, r) => s + (r.value || 0), 0);
  $("#pfStatus").innerHTML = `${esc(S.of(short(addr)))} · <a href="${esc(`${CHAIN.explorer}/address/${addr}`)}" target="_blank" rel="noopener">${esc(CHAIN.explorer.replace("https://", ""))} ↗</a> · ${esc(S.updated(at.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })))}`;
  const totals = $("#pfTotals");
  totals.hidden = false;
  totals.innerHTML = [
    [S.total, usd(total)],
    [S.stocks, usd(stocks)],
    [S.cash, usd(cash)],
  ]
    .map(([k, v]) => `<div class="panel"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
    .join("");
  const panel = $("#pfPanel");
  panel.hidden = false;
  if (!held.length) {
    $("#pfTable").innerHTML = `<tbody><tr><td class="muted">${esc(S.empty)}</td></tr></tbody>`;
    return;
  }
  held.sort((a, b) => (b.value || 0) - (a.value || 0));
  $("#pfTable").innerHTML = `
    <thead><tr><th>${esc(S.token)}</th><th>${esc(S.balance)}</th><th>${esc(S.price)}</th><th>${esc(S.value)}</th><th>${esc(S.share)}</th><th></th></tr></thead>
    <tbody>${held
      .map((r) => {
        const share = total > 0 && r.value != null ? `${((r.value / total) * 100).toFixed(1)}%` : "—";
        const sellAmt = r.tk && r.raw && r.raw.status === "success" ? formatUnits(r.raw.result, r.tk.decimals) : "";
        const actions = r.tk
          ? `<button type="button" class="btn btn--ghost btn--sm" data-swap="buy" data-symbol="${esc(r.symbol)}">${esc(S.buy)}</button>
             <button type="button" class="btn btn--ghost btn--sm" data-swap="sell" data-symbol="${esc(r.symbol)}" data-amount="${esc(sellAmt)}">${esc(S.sell)}</button>`
          : "";
        return `<tr>
          <td><strong>${esc(r.symbol)}</strong> <span class="muted pf__name">${esc(r.name)}</span></td>
          <td class="mono">${esc(fmtAmt(r.amount))}</td>
          <td class="mono">${r.price != null ? esc(usd(r.price)) : esc(S.noPrice)}<span class="pf__src muted">${esc(r.src || "")}</span></td>
          <td class="mono">${r.value != null ? esc(usd(r.value)) : "—"}</td>
          <td class="mono">${esc(share)}</td>
          <td class="pf__actions">${actions}</td>
        </tr>`;
      })
      .join("")}</tbody>`;
}

async function start() {
  if (!$("#viewPortfolio")) return;
  shell();
  try {
    const res = await fetch("pools.json?v=7", { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (e) {
    $("#pfStatus").textContent = S.err;
    return;
  }
  // Start with the connected wallet, if the browser already shares it (eth_accounts never prompts).
  let first = null;
  if (window.ethereum) {
    try {
      const [a] = await window.ethereum.request({ method: "eth_accounts" });
      if (a) first = getAddress(a);
    } catch (e) {
      /* not connected */
    }
    if (window.ethereum.on) {
      window.ethereum.on("accountsChanged", (a) => {
        if (a && a[0] && (!addr || addr === $("#pfInput").value)) {
          $("#pfInput").value = getAddress(a[0]);
          show(getAddress(a[0]));
        }
      });
    }
  }
  if (first) {
    $("#pfInput").value = first;
    if (!$("#viewPortfolio").hidden) show(first);
    else addr = first;
  } else {
    $("#pfStatus").textContent = S.pick;
  }
  // Load when the tab opens (and refresh each time it is opened again).
  new MutationObserver(() => {
    if (!$("#viewPortfolio").hidden && addr) show(addr);
  }).observe($("#viewPortfolio"), { attributes: true, attributeFilter: ["hidden"] });
}

start();
