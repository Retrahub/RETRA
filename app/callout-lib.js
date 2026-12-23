/*
 * Callouts: reading a position the way people read it. Shared by the app (app.js) and the Live callouts page (callouts/).
 * No page state in here.
 */
import { netOf } from "./nets.js?v=2";

const ZERO = "0x0000000000000000000000000000000000000000";
const DOLLARS = new Set([
  "0x5fc5360d0400a0fd4f2af552add042d716f1d168", // USDG on Robinhood Chain
  "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65", // USDC on Elysium
]);
export const isDollar = (address) => DOLLARS.has(String(address).toLowerCase());

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function fmtPrice(x) {
  if (!Number.isFinite(x)) return "∞";
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1e9 || a < 1e-6) return x.toExponential(3);
  if (a >= 1000) return x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (a >= 1) return x.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return x.toPrecision(4);
}

export const priceAt = (tick, d0, d1) => Math.pow(1.0001, tick) * Math.pow(10, d0 - d1);
/* How to read a pool's prices. Uniswap orders the two tokens by address, so USDG often comes first and prices would
   read "AAPL per USDG". People think in USDG per stock, so those pools are turned around: prices become 1/x, and
   min/max and below/above swap. The same goes for the gas coin (ETH, HYPE), which always comes first: "HYPE per wNVDAx",
   unless the other token is a dollar. Dollars are recognised by address, never by their symbol. */
export function viewOf(currency0, m0, currency1, m1) {
  const inv = isDollar(currency0) || (currency0.toLowerCase() === ZERO && !isDollar(currency1));
  const inUsd = isDollar(currency0) || isDollar(currency1);
  const price = (tick) => {
    const x = priceAt(tick, m0.decimals, m1.decimals);
    return inv ? 1 / x : x;
  };
  return {
    base: inv ? m1.symbol : m0.symbol,
    quote: inv ? m0.symbol : m1.symbol,
    price,
    fmt: (tick) => {
      const x = price(tick);
      return inUsd && x >= 1 && x < 1e9 ? x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : fmtPrice(x);
    },
    ends: (lo, hi) => (inv ? [hi, lo] : [lo, hi]),
    status: (st) => (inv ? { below: "above", above: "below" }[st] || st : st),
    bar: (lo, hi, tick) => (inv && tick !== null && tick !== undefined ? rangeBar(-hi, -lo, -tick) : rangeBar(lo, hi, tick)),
  };
}
export const MAX_TICK = 887272;
export const isFullRange = (lo, hi, spacing) => lo <= -MAX_TICK + spacing && hi >= MAX_TICK - spacing;

export function rangeText(v, lo, hi, spacing) {
  if (isFullRange(lo, hi, spacing)) return "Full range";
  const [a, b] = v.ends(lo, hi);
  return `${v.fmt(a)} – ${v.fmt(b)}`;
}

export function timeAgo(iso) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });
  const steps = [
    [60, "second"],
    [3600, "minute", 60],
    [86400, "hour", 3600],
    [604800, "day", 86400],
    [Infinity, "week", 604800],
  ];
  for (const [limit, unit, div = 1] of steps) if (Math.abs(s) < limit) return rtf.format(Math.round(s / div), unit);
  return "";
}
// Every wallet gets its own mix, always in greens so it fits the site.
export function avatarStyle(addr) {
  const n = parseInt(addr.slice(2, 10), 16);
  const h = 85 + (n % 95);
  const h2 = 85 + ((n >>> 8) % 95);
  return `background:linear-gradient(${(n >>> 4) % 360}deg, hsl(${h} 62% 68%), hsl(${h2} 60% 30%))`;
}

export function rangeBar(lo, hi, tick) {
  if (tick === null || tick === undefined) return "";
  const span = Math.max(hi - lo, 1);
  // keep a far-away price on screen: clamp it to three range-widths outside
  const cur = Math.min(Math.max(tick, lo - 3 * span), hi + 3 * span);
  const min = Math.min(lo, cur) - span * 0.4;
  const max = Math.max(hi, cur) + span * 0.4;
  const pct = (x) => ((x - min) / (max - min)) * 100;
  return `<div class="rbar" aria-hidden="true"><span class="rbar__range" style="left:${pct(lo).toFixed(2)}%;width:${(
    pct(hi) - pct(lo)
  ).toFixed(2)}%"></span><span class="rbar__now" style="left:${pct(cur).toFixed(2)}%"></span></div>`;
}

export const statusOf = (liquidity, tick, lo, hi) =>
  liquidity === 0n ? "closed" : tick === null ? "unknown" : tick < lo ? "below" : tick >= hi ? "above" : "in";

/* Links to the chain's explorer. Elysium's explorer has no page for a single position, so there the link goes to the
   transaction that opened it when that is known, otherwise to Uniswap's PositionManager. */
export const txLink = (hash, chain) => `${netOf(chain).chain.explorer}/tx/${hash}`;
export const addressLink = (address, chain) => `${netOf(chain).chain.explorer}/address/${address}`;
export function explorerLink(id, chain, tx = null) {
  const net = netOf(chain);
  if (net.blockscout) return `${net.chain.explorer}/token/${net.positionManager}/instance/${id}`;
  return tx ? txLink(tx, chain) : addressLink(net.positionManager, chain);
}
/** A small label with the chain's name, for callouts and positions. */
export const chainTag = (chain) => `<span class="tag chain-tag chain-tag--${netOf(chain).key}">${esc(netOf(chain).chain.name)}</span>`;
