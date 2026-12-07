/*
 * RETRA: reference prices, shared by Swap (fair-price check) and Portfolio (values).
 * - Stock tokens: Chainlink's price in USD, read on-chain from the feeds listed in retra-pools.json (12 of the 13
 *   tokens; NFLX has no Chainlink feed on Robinhood Chain). The feeds already include Robinhood's
 *   corporate-action multiplier, so they compare 1:1 with one token. They update at least every 24 hours while
 *   the US market trades and stop when it is closed (nights, weekends, holidays): the age is always shown.
 * - ETH: valued from the best clean USDG/ETH pool (USDG is a dollar stablecoin), not from Chainlink.
 */
import { formatUnits, parseAbi } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";

export const FRESH_HOURS = 26; // older than this: the market is closed and the price isn't updating
export const WARN = 0.03; // 3% worse than the real price: warn
export const DANGER = 0.1; // 10% worse: strong warning

const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

let feedsP = null;
/** symbol → Chainlink feed address, from retra-pools.json (written by the RETRA Pools deploy). */
export function feeds() {
  if (!feedsP) {
    // Relative to this file, so other pages (security/) can use it too.
    feedsP = fetch(new URL("retra-pools.json?v=1", import.meta.url), { headers: { accept: "application/json" }, cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : { pools: [] }))
      .then((j) => new Map((j.pools || []).filter((p) => p.symbol && p.feed).map((p) => [p.symbol, p.feed])))
      .catch(() => new Map());
  }
  return feedsP;
}

let cache = { at: 0, data: null, pending: null };
/** symbol → { usd, updatedAt: Date, ageH, fresh } for every token with a feed. Cached for a minute. */
export async function chainlinkPrices(client) {
  if (cache.data && Date.now() - cache.at < 60_000) return cache.data;
  if (cache.pending) return cache.pending;
  cache.pending = (async () => {
    const f = await feeds();
    const syms = [...f.keys()];
    const res = await client.multicall({
      allowFailure: true,
      batchSize: 32768,
      contracts: syms.flatMap((s) => [
        { address: f.get(s), abi: feedAbi, functionName: "latestRoundData" },
        { address: f.get(s), abi: feedAbi, functionName: "decimals" },
      ]),
    });
    const out = new Map();
    syms.forEach((s, i) => {
      const round = res[2 * i];
      const dec = res[2 * i + 1];
      if (round.status !== "success" || dec.status !== "success" || round.result[1] <= 0n) return;
      const updated = Number(round.result[3]);
      const ageH = (Date.now() / 1000 - updated) / 3600;
      out.set(s, { usd: Number(formatUnits(round.result[1], Number(dec.result))), updatedAt: new Date(updated * 1000), ageH, fresh: ageH <= FRESH_HOURS });
    });
    cache = { at: Date.now(), data: out, pending: null };
    return out;
  })().catch((e) => {
    cache.pending = null;
    throw e;
  });
  return cache.pending;
}

let ethCache = { at: 0, usd: null };
/** USD per ETH from the best of the given USDG/ETH pools (quote for 0.1 ETH). null when none quotes. */
export async function ethUsd(client, quoter, pools, usdgDecimals = 6) {
  if (ethCache.usd && Date.now() - ethCache.at < 60_000) return ethCache.usd;
  if (!pools || !pools.length) return null;
  const probe = 100_000_000_000_000_000n; // 0.1 ETH
  const res = await client.multicall({
    allowFailure: true,
    batchSize: 32768,
    contracts: pools.map((p) => ({
      address: quoter,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [
        {
          poolKey: { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks },
          zeroForOne: p.currency0.toLowerCase() === "0x0000000000000000000000000000000000000000",
          exactAmount: probe,
          hookData: "0x",
        },
      ],
    })),
  });
  let best = 0n;
  for (const r of res) if (r.status === "success" && r.result[0] > best) best = r.result[0];
  if (best === 0n) return null;
  ethCache = { at: Date.now(), usd: Number(formatUnits(best, usdgDecimals)) * 10 };
  return ethCache.usd;
}

/** "4 min ago", "3 h ago", or a date for old prices ("Fri, Dec 4, 4:00 PM"). */
export function ago(date) {
  const min = (Date.now() - date.getTime()) / 60000;
  if (min < 1) return "just now";
  if (min < 60) return `${Math.round(min)} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return date.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export const usd = (x) =>
  Number.isFinite(x) ? `$${x.toLocaleString("en-US", { minimumFractionDigits: x >= 1 ? 2 : 2, maximumFractionDigits: x >= 1 ? 2 : 4 })}` : "—";
