// RETRA: find Uniswap v4 pools for stock tokens on Robinhood Chain.
// Writes app/pools.json, which the Swap page quotes live. Re-run to pick up new pools:
//   node tools/discover-pools.mjs
// Three kinds of pools:
//   tokens[].pools     stock token / USDG
//   tokens[].ethPools  stock token / ETH (native ETH, currency0 = address 0)
//   ethUsdgPools       USDG / ETH, for the two-step route ETH → USDG → stock token (and back)
// Reads only public chain data. Uses viem from api/node_modules (run `npm install` in api/ first).
// GitHub Actions runs it every Monday (.github/workflows/refresh-pools.yml).
import { writeFileSync } from "node:fs";
import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseEther,
  parseUnits,
} from "../api/node_modules/viem/_esm/index.js";

const RPC = "https://rpc.mainnet.chain.robinhood.com"; // allows 10M blocks per getLogs
const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const QUOTER = "0x8dc178efb8111bb0973dd9d722ebeff267c98f94";
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ZERO = "0x0000000000000000000000000000000000000000";
const ETH = ZERO; // native ETH is address 0 in Uniswap v4
const CHUNK = 10_000_000n;

// Stock tokens (Robinhood Chain StockFactory). Symbols are checked on-chain before use.
const TOKENS = [
  ["AAPL", "Apple", "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9"],
  ["NVDA", "NVIDIA", "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC"],
  ["TSLA", "Tesla", "0x322F0929c4625eD5bAd873c95208D54E1c003b2d"],
  ["SPY", "SPDR S&P 500 ETF", "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C"],
  ["QQQ", "Invesco QQQ", "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68"],
  ["MSFT", "Microsoft", "0xe93237C50D904957Cf27E7B1133b510C669c2e74"],
  ["GOOGL", "Alphabet", "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3"],
  ["AMZN", "Amazon", "0x12f190a9F9d7D37a250758b26824B97CE941bF54"],
  ["META", "Meta Platforms", "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35"],
  ["PLTR", "Palantir", "0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A"],
  ["AMD", "AMD", "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC"],
  ["COIN", "Coinbase", "0x6330D8C3178a418788dF01a47479c0ce7CCF450b"],
  ["NFLX", "Netflix", "0xE0444EF8BF4eD74f74FD73686e2ddF4C1c5591E8"],
];

// Safety filter for every pool: no custom hooks (their code isn't reviewed here) and a fee of at most 1%.
// Anyone can create a pool, and many have 50-99% fees or hooks that act as traps.
const MAX_FEE = 10_000; // 1% in Uniswap fee units (hundredths of a basis point)
// ETH pools are numerous and many are nearly empty: keep only those that quote close to the best one.
const ETH_DIRECT = { probe: parseEther("0.01"), keepWithin: 0.5, max: 5 }; // stock/ETH: quote >= 50% of best
const ETH_HUB = { probe: parseEther("0.1"), keepWithin: 0.95, max: 4 }; // USDG/ETH: quote >= 95% of best

const client = createPublicClient({ transport: http(RPC, { timeout: 90_000, retryCount: 3, retryDelay: 1500 }) });
const initialize = parseAbiItem(
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)"
);
const erc20 = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const stateView = parseAbi([
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);
const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);
const poolIdOf = (k) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]
    )
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lc = (a) => a.toLowerCase();
// The official RPC answers 429 when asked too much too fast (it happened on GitHub's runners):
// wait 5 s, 10 s, 20 s … and try again, up to 6 times.
async function withBackoff(what, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const text = `${e?.status ?? ""} ${e?.shortMessage ?? ""} ${e?.details ?? ""} ${e?.message ?? ""}`;
      if (i >= 6 || !/429|rate|limit|too many|timeout|timed out|fetch failed/i.test(text)) throw e;
      const wait = 5000 * 2 ** i;
      console.warn(`${what}: busy RPC, retrying in ${wait / 1000} s`);
      await sleep(wait);
    }
  }
}
const multicall = (contracts) =>
  withBackoff("multicall", () => client.multicall({ allowFailure: true, batchSize: 4096, multicallAddress: MULTICALL3, contracts }));

// 1. Verify tokens on-chain.
const usdgDecimals = Number(await client.readContract({ address: USDG, abi: erc20, functionName: "decimals" }));
const tokens = [];
for (const [symbol, name, address] of TOKENS) {
  const [onchain, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20, functionName: "symbol" }),
    client.readContract({ address, abi: erc20, functionName: "decimals" }),
  ]);
  if (onchain !== symbol) {
    console.warn(`skip ${symbol}: on-chain symbol is ${onchain}`);
    continue;
  }
  tokens.push({ symbol, name, address, decimals: Number(decimals), pools: [], ethPools: [] });
}
console.log(`tokens verified: ${tokens.map((t) => t.symbol).join(", ")}`);

// 2. Initialize events for one exact pair, in 10M-block chunks.
//    USDG or ETH alone match far too many launchpad pools; an exact pair keeps results small. The RPC
//    allows a 10M-block range only with one value per topic (with OR lists only 100k blocks), so it is one
//    pair per request: about 27 pairs × 14 chunks. The tokens date from the chain's first blocks, so a
//    later start block wouldn't save requests. Paced, and retried with backoff when the RPC is busy.
const latest = await client.getBlockNumber();
async function initLogs(a, b) {
  const [c0, c1] = lc(a) < lc(b) ? [a, b] : [b, a];
  const logs = [];
  for (let from = 0n; from <= latest; from += CHUNK) {
    const to = from + CHUNK - 1n > latest ? latest : from + CHUNK - 1n;
    logs.push(
      ...(await withBackoff(`getLogs ${from}`, () =>
        client.getLogs({ address: POOL_MANAGER, event: initialize, args: { currency0: c0, currency1: c1 }, fromBlock: from, toBlock: to })
      ))
    );
    await sleep(400);
  }
  return logs;
}

// 3. Clean pools of one pair that have liquidity and quote `probe` of `tokenIn` (batched with Multicall3).
async function cleanPools(logs, tokenIn, probe) {
  const keys = [];
  for (const l of logs) {
    const { currency0, currency1, fee, tickSpacing, hooks } = l.args;
    if (lc(hooks) !== ZERO || Number(fee) > MAX_FEE) continue;
    const key = { currency0, currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks };
    if (poolIdOf(key) !== l.args.id) {
      console.warn(`pool id mismatch ${l.args.id.slice(0, 10)}, skipped`);
      continue;
    }
    keys.push({ key, id: l.args.id, createdBlock: Number(l.blockNumber) });
  }
  const state = await multicall(
    keys.flatMap((k) => [
      { address: STATE_VIEW, abi: stateView, functionName: "getLiquidity", args: [k.id] },
      { address: STATE_VIEW, abi: stateView, functionName: "getSlot0", args: [k.id] },
    ])
  );
  const live = keys
    .map((k, i) => ({ ...k, liquidity: state[2 * i].result, slot0: state[2 * i + 1].result }))
    .filter((k) => k.liquidity && k.liquidity > 0n && k.slot0);
  const quotes = await multicall(
    live.map((k) => ({
      address: QUOTER,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: k.key, zeroForOne: lc(k.key.currency0) === lc(tokenIn), exactAmount: probe, hookData: "0x" }],
    }))
  );
  const out = [];
  live.forEach((k, i) => {
    const q = quotes[i];
    if (q.status !== "success" || q.result[0] === 0n) {
      console.warn(`  pool ${k.id.slice(0, 10)} (fee ${k.key.fee}) does not quote, skipped`);
      return;
    }
    out.push({
      id: k.id,
      ...k.key,
      lpFee: Number(k.slot0[3]),
      liquidity: k.liquidity.toString(),
      createdBlock: k.createdBlock,
      quoted: q.result[0],
    });
  });
  return out;
}
// Keep pools that quote within `keepWithin` of the best one, at most `max`, best first. When the next two agree with each
// other (within 5%), measure from them instead: one small pool with a price far off must not push out the real ones.
function nearBest(pools, { keepWithin, max }) {
  const sorted = [...pools].sort((a, b) => (b.quoted > a.quoted ? 1 : b.quoted < a.quoted ? -1 : 0));
  if (!sorted.length) return [];
  const [a, b, c] = sorted.map((p) => Number(p.quoted));
  const floor = (c >= b * 0.95 ? b : a) * keepWithin;
  return sorted.filter((p) => Number(p.quoted) >= floor).slice(0, max);
}
const strip = ({ quoted, ...p }) => p;
const byLiquidity = (a, b) => (BigInt(b.liquidity) > BigInt(a.liquidity) ? 1 : -1);

// 4. Stock token / USDG pools (all clean ones), then stock token / ETH pools (the best few).
for (const t of tokens) {
  const logs = await initLogs(USDG, t.address);
  t.pools = (await cleanPools(logs, USDG, parseUnits("10", usdgDecimals))).map(strip).sort(byLiquidity);
  console.log(`${t.symbol}/USDG: ${logs.length} pool(s) initialised, ${t.pools.length} kept`);
}
for (const t of tokens) {
  const logs = await initLogs(ETH, t.address);
  t.ethPools = nearBest(await cleanPools(logs, ETH, ETH_DIRECT.probe), ETH_DIRECT).map(strip);
  console.log(`${t.symbol}/ETH: ${logs.length} pool(s) initialised, ${t.ethPools.length} kept`);
}

// 5. USDG / ETH pools for the two-step route.
const hubLogs = await initLogs(ETH, USDG);
const ethUsdgPools = nearBest(await cleanPools(hubLogs, ETH, ETH_HUB.probe), ETH_HUB).map(strip);
console.log(`USDG/ETH: ${hubLogs.length} pool(s) initialised, ${ethUsdgPools.length} kept`);
if (!ethUsdgPools.length) console.warn("no USDG/ETH pool: the ETH → USDG → stock route is off");

const out = {
  generatedAt: new Date().toISOString(),
  chainId: 4663,
  quoter: QUOTER,
  stateView: STATE_VIEW,
  usdg: { symbol: "USDG", address: USDG, decimals: usdgDecimals },
  eth: { symbol: "ETH", address: ETH, decimals: 18 },
  ethUsdgPools,
  tokens: tokens.filter((t) => t.pools.length),
};
writeFileSync(new URL("../app/pools.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(
  out.tokens.map((t) => `${t.symbol}: ${t.pools.length} USDG pool(s), ${t.ethPools.length} ETH pool(s)`).join("\n") +
    `\nUSDG/ETH: ${ethUsdgPools.length} pool(s)\nwrote app/pools.json (${out.tokens.length} tokens)`
);
