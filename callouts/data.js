/*
 * Callouts, caller scores and pool activity, used by the Live callouts page (leaderboard.js) and the home page
 * (assets/activity.js). Everything is worked out in the browser from public data: callouts from RETRA's server,
 * positions from the chain they are on (Robinhood Chain or Elysium), prices from Chainlink on Robinhood Chain. Nothing
 * here touches the page.
 *
 * How a callout is scored (keep in step with the text in callouts/index.html):
 *   - result = change in the value of the position's range, in USDG, between two Chainlink prices. The pool's own price
 *     is never used: in a small pool anyone could move it.
 *   - start = the first Chainlink update AFTER the callout. Posting on news while the feed sleeps gains nothing.
 *   - end = now, or the first update after the author closed, burned or moved the position. Closed calls keep their
 *     result, so closing a losing position doesn't hide it.
 *   - on Elysium only positions paired with USDC are scored: the stock tokens there are wrapped shares, so the Chainlink
 *     price counts times the shares per token. Pairs with HYPE stay unscored, there is no Chainlink HYPE price to use.
 *   - swap fees earned are left out: an author could pay them to himself.
 *   - callers are ordered by the average of all their scored callouts; a rank needs MIN_CALLS of them.
 */
import { parseAbi, parseAbiItem } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { API_URL, CONTRACTS } from "../app/chain.js?v=6";
import { NETS, netOf } from "../app/nets.js?v=3";
import { sentAt } from "../app/nft.js?v=1";

export { avatarStyle, short } from "../app/callout-lib.js?v=4";

export const MIN_CALLS = 3;
const MAX_CALLOUTS = 500;
const ROUNDS_PER_READ = 100;
const MAX_ROUND_READS = 40;
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

const client = NETS.robinhood.client; // Chainlink and RETRA's pools are there
const pmAbi = parseAbi(["function getPositionLiquidity(uint256) view returns (uint128)", "function ownerOf(uint256) view returns (address)"]);
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);
const modifyEvent = parseAbiItem("event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)");
const swapEvent = parseAbiItem("event SessionSwap(bytes32 indexed id, uint8 session, bool priceStale, uint256 usdgAmount, uint24 fee)");

/* ---------- reading ---------- */
async function getJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
export const poolsConfig = () => getJson(new URL("../app/retra-pools.json?v=1", import.meta.url));
export const countCallers = (callouts) => new Set(callouts.map((c) => c.address.toLowerCase())).size;
export async function allCallouts() {
  const out = [];
  for (let before = null; out.length < MAX_CALLOUTS; ) {
    const { items, next } = await getJson(`${API_URL}/callouts?limit=50${before ? `&before=${before}` : ""}`);
    out.push(...items);
    if (!next) break;
    before = next;
  }
  return out;
}
const liquidityLogs = (cfg, poolId) =>
  client.getLogs({ address: CONTRACTS.poolManager, event: modifyEvent, args: { id: poolId }, fromBlock: BigInt(cfg.deployBlock), toBlock: "latest" });

const blockTimes = new Map();
export async function timeOfBlock(n) {
  if (!blockTimes.has(n)) blockTimes.set(n, client.getBlock({ blockNumber: n }).then((b) => Number(b.timestamp) * 1000));
  return blockTimes.get(n);
}

/** Chainlink updates of a feed, oldest first, back to at least `since` (ms): [{ at, price }]. */
async function feedHistory(feed, since) {
  const [last, decimals] = await Promise.all(
    ["latestRoundData", "decimals"].map((functionName) => client.readContract({ address: feed, abi: feedAbi, functionName }))
  );
  const point = (r) => ({ at: Number(r[3]) * 1000, price: Number(r[1]) / 10 ** decimals });
  const out = [point(last)];
  const first = (last[0] >> 64n) << 64n; // ids count up inside a phase
  let id = last[0] - 1n;
  for (let n = 0; n < MAX_ROUND_READS && out[0].at >= since && id > first; n++) {
    const ids = [];
    for (; ids.length < ROUNDS_PER_READ && id > first; id--) ids.push(id);
    const res = await client.multicall({ allowFailure: false, contracts: ids.map((x) => ({ address: feed, abi: feedAbi, functionName: "getRoundData", args: [x] })) });
    res.forEach((r) => r[3] > 0n && r[1] > 0n && out.unshift(point(r)));
  }
  return { points: out, complete: out[0].at < since };
}

/** When the author stopped holding this position (ms), null while they still hold it, NaN when it can't be found. */
async function endOf(net, c, cfg, liquidity, owner) {
  const posted = Date.parse(c.createdAt);
  const times = [];
  if (!owner || !same(owner, c.address)) {
    times.push(...(await sentAt(net, c.tokenId, c.address)));
  }
  if (liquidity === 0n) {
    const logs = net === NETS.robinhood
      ? await liquidityLogs(cfg, c.poolId)
      : await net.logs.getLogs({ address: net.poolManager, event: modifyEvent, args: { id: c.poolId, sender: net.positionManager }, fromBlock: 0n, toBlock: "latest" });
    const out = logs.filter((l) => BigInt(l.args.salt) === BigInt(c.tokenId) && l.args.liquidityDelta < 0n);
    if (out.length) {
      const block = await net.client.getBlock({ blockNumber: out[out.length - 1].blockNumber });
      times.push(Number(block.timestamp) * 1000);
    }
  }
  if (owner && same(owner, c.address) && liquidity > 0n) return null;
  const after = times.filter((t) => t >= posted);
  return after.length ? Math.min(...after) : NaN;
}

/* ---------- scoring ---------- */
/** Value in dollars of one unit of liquidity in a range, if the pool sat exactly at `price` (dollars per stock token). */
function rangeValue(c, usdgIs0, price) {
  const shift = 10 ** (c.token1.decimals - c.token0.decimals);
  const ratio = (usdgIs0 ? 1 / price : price) * shift; // raw token1 per raw token0
  const lo = 1.0001 ** (c.tickLower / 2);
  const hi = 1.0001 ** (c.tickUpper / 2);
  const p = Math.min(Math.max(Math.sqrt(ratio), lo), hi);
  const a0 = 1 / p - 1 / hi;
  const a1 = p - lo;
  return usdgIs0 ? a0 + a1 / ratio : a1 + a0 * ratio;
}
function result({ c, usdgIs0, shares }, history, end) {
  const posted = Date.parse(c.createdAt);
  const after = (t) => history.points.find((x) => x.at >= t);
  const start = after(posted);
  if (!start) return { state: "waiting" };
  const last = history.points[history.points.length - 1];
  const stop = end === null ? last : after(end) || last;
  const pct = (rangeValue(c, usdgIs0, stop.price * shares) / rangeValue(c, usdgIs0, start.price * shares) - 1) * 100;
  return { state: "scored", pct, ended: end !== null };
}

/** Per chain: its dollar, and for each stock token its Chainlink feed (on Robinhood Chain) and the shares one token holds. */
async function priceBook(cfg, withElysium) {
  const book = { robinhood: { dollar: cfg.usdg, stocks: new Map(cfg.pools.map((p) => [p.token.toLowerCase(), { feed: p.feed, shares: 1 }])) } };
  if (withElysium) {
    const list = await getJson(new URL(`../app/${NETS.elysium.poolsFile}`, import.meta.url));
    const feeds = new Map(cfg.pools.map((p) => [p.symbol, p.feed]));
    book.elysium = { dollar: list.usdg.address, stocks: new Map(list.tokens.filter((t) => feeds.has(t.feed)).map((t) => [t.address.toLowerCase(), { feed: feeds.get(t.feed), shares: t.perShare || 1 }])) };
  }
  return book;
}

export async function scoreAll(callouts, cfg) {
  const book = await priceBook(cfg, callouts.some((c) => netOf(c.chain) === NETS.elysium));
  const rows = callouts.map((c) => {
    const net = netOf(c.chain);
    const { dollar, stocks } = book[net.key];
    const usdgIs0 = same(c.token0.address, dollar);
    const usdgIs1 = same(c.token1.address, dollar);
    const stock = usdgIs0 || usdgIs1 ? stocks.get((usdgIs0 ? c.token1 : c.token0).address.toLowerCase()) : undefined;
    return { c, net, usdgIs0, feed: stock?.feed, shares: stock?.shares, score: { state: "unpriced" } };
  });
  const priced = rows.filter((r) => r.feed);
  if (!priced.length) return rows;

  await Promise.all(Object.values(NETS).map(async (net) => {
    const mine = priced.filter((r) => r.net === net);
    if (!mine.length) return;
    const pm = { address: net.positionManager, abi: pmAbi };
    const chain = await net.client.multicall({
      allowFailure: true,
      contracts: mine.flatMap((r) => [
        { ...pm, functionName: "getPositionLiquidity", args: [BigInt(r.c.tokenId)] },
        { ...pm, functionName: "ownerOf", args: [BigInt(r.c.tokenId)] },
      ]),
    });
    // Multicall reports a dead RPC and a burned position alike; a burned one still answers getPositionLiquidity with 0.
    if (chain.every((x) => x.status !== "success")) throw new Error(`positions on ${net.chain.name} can't be read`);
    mine.forEach((r, i) => {
      r.liquidity = chain[2 * i].status === "success" ? chain[2 * i].result : null;
      r.owner = chain[2 * i + 1].status === "success" ? chain[2 * i + 1].result : null;
    });
  }));

  const history = new Map();
  for (const feed of new Set(priced.map((r) => r.feed))) {
    const since = Math.min(...priced.filter((r) => r.feed === feed).map((r) => Date.parse(r.c.createdAt)));
    history.set(feed, await feedHistory(feed, since));
  }
  await Promise.all(priced.map(async (r) => {
    const h = history.get(r.feed);
    const end = r.liquidity === null ? NaN : await endOf(r.net, r.c, cfg, r.liquidity, r.owner).catch(() => NaN);
    const reaches = h.complete || h.points[0].at <= Date.parse(r.c.createdAt);
    r.score = Number.isNaN(end) || !reaches ? { state: "unknown" } : result(r, h, end);
  }));
  return rows;
}

export function byCaller(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = r.c.address.toLowerCase();
    if (!map.has(k)) map.set(k, { address: r.c.address, calls: 0, scored: [], ended: 0, waiting: 0, unscored: 0 });
    const x = map.get(k);
    x.calls += 1;
    if (r.score.state === "scored") {
      x.scored.push(r.score.pct);
      if (r.score.ended) x.ended += 1;
    } else if (r.score.state === "waiting") x.waiting += 1;
    else x.unscored += 1;
  }
  const list = [...map.values()].map((x) => ({
    ...x,
    avg: x.scored.length ? x.scored.reduce((a, b) => a + b, 0) / x.scored.length : null,
    up: x.scored.filter((p) => p > 0).length,
    ranked: x.scored.length >= MIN_CALLS,
  }));
  return list.sort((a, b) => b.ranked - a.ranked || (b.avg ?? -Infinity) - (a.avg ?? -Infinity) || b.calls - a.calls);
}

/* ---------- activity in RETRA's pools ---------- */
export async function readActivity(cfg) {
  const [block, swaps] = await Promise.all([
    client.getBlockNumber(),
    client.getLogs({ address: cfg.hook, event: swapEvent, fromBlock: BigInt(cfg.deployBlock), toBlock: "latest" }),
  ]);
  // One pool per request (the server only allows a long range for a single pool id), and a few at a time: a burst of
  // twelve gets refused.
  const liquidity = [];
  for (let i = 0; i < cfg.pools.length; i += 3) {
    const part = await Promise.all(cfg.pools.slice(i, i + 3).map((p) => liquidityLogs(cfg, p.poolId)));
    liquidity.push(...part.flat());
  }
  const moves = liquidity.filter((l) => l.args.liquidityDelta !== 0n);
  const open = new Map();
  moves.forEach((l) => open.set(l.args.salt, (open.get(l.args.salt) || 0n) + l.args.liquidityDelta));
  const volume = Number(swaps.reduce((a, l) => a + l.args.usdgAmount, 0n)) / 1e6;
  return {
    block: Number(block),
    swaps,
    moves,
    positions: [...open.values()].filter((x) => x > 0n).length,
    volumeText: `${volume.toLocaleString("en-US", { maximumFractionDigits: volume < 100 ? 2 : 0 })} USDG`,
  };
}

export function fmtPct(p) {
  const v = Math.abs(p) < 0.005 ? 0 : p;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}%`;
}
