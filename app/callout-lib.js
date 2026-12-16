/*
 * Callouts: reading a position the way people read it. Shared by the app (app.js) and the Live callouts page (callouts/).
 * No page state in here.
 */
import { BLOCKSCOUT_API, CHAIN, CONTRACTS } from "./chain.js?v=6";

const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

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
   min/max and below/above swap. USDG is recognised by address, never by its symbol. */
export function viewOf(currency0, m0, currency1, m1) {
  const inv = currency0.toLowerCase() === USDG;
  const inUsd = inv || currency1.toLowerCase() === USDG;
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

// When was a position opened, and in which transaction? The first transfer of its NFT (the mint), from Blockscout.
// { at: ms, tx: hash }, or null if unknown.
const mints = new Map();
export async function mintOf(tokenId) {
  if (mints.has(tokenId)) return mints.get(tokenId);
  let found = null;
  try {
    const res = await fetch(`${BLOCKSCOUT_API}/tokens/${CONTRACTS.positionManager}/instances/${tokenId}/transfers`, { headers: { accept: "application/json" } });
    if (res.ok) {
      const items = (await res.json()).items || [];
      // Newest first; a position NFT rarely moves, so its mint (from the zero address) is on the first page.
      const mint = items.find((x) => /^0x0{40}$/i.test(String(x.from?.hash || "")));
      if (mint?.timestamp) found = { at: Date.parse(mint.timestamp), tx: /^0x[0-9a-f]{64}$/i.test(mint.transaction_hash || "") ? mint.transaction_hash : null };
    }
  } catch (e) {
    found = null;
  }
  if (found) mints.set(tokenId, found);
  return found;
}

export const explorerLink = (id) => `${CHAIN.explorer}/token/${CONTRACTS.positionManager}/instance/${id}`;
export const txLink = (hash) => `${CHAIN.explorer}/tx/${hash}`;
