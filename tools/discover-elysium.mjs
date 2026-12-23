// RETRA: find Uniswap v4 pools for tokenized stocks (xStocks) on Elysium, Kinetiq's L2 on HyperEVM (chain 99901).
// Writes app/pools-elysium.json, which the Swap tab quotes live when Elysium is picked:
//   node tools/discover-elysium.mjs
// The stock tokens are xStocks' own wrappers, bridged from HyperEVM. Anyone can create a token called
// "Wrapped NVIDIA xStock", so an address is never typed in here: it is worked out by Elysium's official bridge
// from the wrapper address xStocks publishes for HyperEVM, and its on-chain symbol is checked as well.
// Same shape as app/pools.json, where "usdg" is the chain's dollar (here USDC) and "eth" its gas coin (here HYPE).
// Reads only public chain data. Uses viem from api/node_modules (run `npm install` in api/ first).
// GitHub Actions runs it every Monday (.github/workflows/refresh-pools.yml).
import { writeFileSync } from "node:fs";
import { createPublicClient, encodeAbiParameters, fallback, http, keccak256, parseAbi, parseAbiItem, parseEther, parseUnits } from "../api/node_modules/viem/_esm/index.js";

const RPC = "https://rpc.elysium.kinetiq.xyz"; // allows 10M blocks per getLogs for one exact pair
const HYPEREVM_RPC = "https://rpc.hyperliquid.xyz/evm";
// Uniswap v4 on Elysium, from developers.uniswap.org/contracts/v4/deployments (checked on-chain 2026-12-23)
const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1";
const STATE_VIEW = "0x27eD73aE0652fdCf71d6793412A7525f32bE9dfE";
const QUOTER = "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5";
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
// From elysium.kinetiq.xyz/docs/contract-addresses
const GATEWAY_ROUTER = "0x61EbbC3A29f1970aF2Ce862bA9c5364832E14d17";
const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const ZERO = "0x0000000000000000000000000000000000000000";
const HYPE = ZERO; // the gas coin is address 0 in Uniswap v4
const CHUNK = 10_000_000n;

// Chainlink symbol, name, and the wrapper (wrapperAddressV2) on HyperEVM from api.xstocks.fi/api/v1/token.
const WRAPPERS = [
  ["NVDA", "NVIDIA xStock", "0xa8ddb5cd96b5222afe198316e9a57caa642850d5"],
  ["TSLA", "Tesla xStock", "0xc3fdbe3a68ee5de461d30415a8165cf9aefe1171"],
  ["SPY", "SP500 xStock", "0xe7e553cd128f0011777323a0b44a7b96ea1cb540"],
  ["QQQ", "Nasdaq xStock", "0x4c1ae29c159838fc1b224636e28e086eb69101f7"],
  ["MSFT", "Microsoft xStock", "0x166fbe68274b6a47e025f4ba17388c539f1fa1d0"],
  ["GOOGL", "Alphabet xStock", "0xf8c5308f80e459bb53d9ebe689854d9cbb2caa6f"],
  ["AMZN", "Amazon.com xStock", "0x910cabde3eba7fc1ce64fd14bd680b9f60fa0f90"],
  ["META", "Meta xStock", "0xe840946ffebcd66b7c4e95095effafadfa0d0e56"],
  ["PLTR", "Palantir xStock", "0x4a2df09536f62341c9f946427d16414c04e21342"],
  ["COIN", "Coinbase xStock", "0x44c7ed7ffdf8465c9d27f60aec845eed3d49d56e"],
  ["NFLX", "Netflix xStock", "0x7d87fd6a379714194a797c0bbb8b40c30d250856"],
];

// Same safety filter as Robinhood Chain: no custom hooks, a fee of at most 1%, and close to the best quote.
const MAX_FEE = 10_000;
const DIRECT = { keepWithin: 0.9, max: 5 };
const HUB = { keepWithin: 0.95, max: 4 };

const client = createPublicClient({ transport: fallback([http(RPC, { timeout: 60_000, retryCount: 1 }), http("https://elysium.drpc.org", { timeout: 60_000, retryCount: 1 })]) });
const logClient = createPublicClient({ transport: http(RPC, { timeout: 60_000, retryCount: 1 }) });
const hyperevm = createPublicClient({ transport: http(HYPEREVM_RPC, { timeout: 60_000, retryCount: 1 }) });
const initialize = parseAbiItem(
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)"
);
const abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function calculateL2TokenAddress(address l1) view returns (address)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);
const lc = (a) => a.toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withBackoff(what, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const text = `${e?.status ?? ""} ${e?.shortMessage ?? ""} ${e?.details ?? ""} ${e?.message ?? ""}`;
      if (i >= 5 || !/429|rate|limit|too many|timeout|timed out|took too long|fetch failed/i.test(text)) throw e;
      console.warn(`${what}: busy RPC, retrying in ${2 * 2 ** i} s`);
      await sleep(2000 * 2 ** i);
    }
  }
}
const multicall = (contracts, on = client) =>
  contracts.length ? withBackoff("multicall", () => on.multicall({ allowFailure: true, batchSize: 4096, multicallAddress: MULTICALL3, contracts })) : [];
const poolIdOf = (k) =>
  keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks])
  );

// 1. Which xStocks are on Elysium: the bridge's address for each wrapper, with the right symbol there.
const bridged = await multicall(WRAPPERS.map((w) => ({ address: GATEWAY_ROUTER, abi, functionName: "calculateL2TokenAddress", args: [w[2]] })));
const found = await multicall(bridged.flatMap((b) => ["symbol", "decimals"].map((functionName) => ({ address: b.result ?? ZERO, abi, functionName }))));
// One wrapped token stands for slightly more than one share: the wrapper keeps reinvested dividends.
const ratios = await multicall(WRAPPERS.map((w) => ({ address: w[2], abi, functionName: "convertToAssets", args: [parseEther("1")] })), hyperevm);
const tokens = [];
WRAPPERS.forEach(([feed, name], i) => {
  const symbol = found[2 * i]?.result;
  const decimals = Number(found[2 * i + 1]?.result ?? 0);
  if (symbol !== `w${feed}x` || decimals !== 18 || ratios[i]?.status !== "success") return;
  tokens.push({ symbol, name, address: bridged[i].result, decimals, feed, perShare: Number(ratios[i].result) / 1e18, pools: [], ethPools: [] });
});
const [usdcSymbol, usdcDecimals] = await multicall(["symbol", "decimals"].map((functionName) => ({ address: USDC, abi, functionName })));
if (usdcSymbol.result !== "USDC" || Number(usdcDecimals.result) !== 6) throw new Error("USDC on Elysium does not answer as expected");
console.log(`on Elysium: ${tokens.map((t) => t.symbol).join(", ") || "none"}`);

// 2. Pools of one exact pair.
const latest = await withBackoff("block", () => logClient.getBlockNumber());
async function initLogs(a, b) {
  const [currency0, currency1] = lc(a) < lc(b) ? [a, b] : [b, a];
  const logs = [];
  for (let from = 0n; from <= latest; from += CHUNK) {
    const to = from + CHUNK - 1n > latest ? latest : from + CHUNK - 1n;
    logs.push(...(await withBackoff(`getLogs ${from}`, () => logClient.getLogs({ address: POOL_MANAGER, event: initialize, args: { currency0, currency1 }, fromBlock: from, toBlock: to }))));
    await sleep(150);
  }
  return logs;
}

// 3. Clean ones that hold liquidity and quote the probe, close to the best quote.
async function cleanPools(logs, tokenIn, probe, { keepWithin, max }) {
  const keys = [];
  for (const l of logs) {
    const { currency0, currency1, fee, tickSpacing, hooks, id } = l.args;
    const key = { currency0, currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks };
    if (lc(hooks) !== ZERO || key.fee > MAX_FEE || poolIdOf(key) !== id) continue;
    keys.push({ key, id, createdBlock: Number(l.blockNumber) });
  }
  const state = await multicall(
    keys.flatMap((k) => [
      { address: STATE_VIEW, abi, functionName: "getLiquidity", args: [k.id] },
      { address: STATE_VIEW, abi, functionName: "getSlot0", args: [k.id] },
    ])
  );
  const live = keys.map((k, i) => ({ ...k, liquidity: state[2 * i].result, slot0: state[2 * i + 1].result })).filter((k) => k.liquidity > 0n && k.slot0);
  const quotes = await multicall(
    live.map((k) => ({ address: QUOTER, abi, functionName: "quoteExactInputSingle", args: [{ poolKey: k.key, zeroForOne: lc(k.key.currency0) === lc(tokenIn), exactAmount: probe, hookData: "0x" }] }))
  );
  const good = live.map((k, i) => ({ ...k, quoted: quotes[i].status === "success" ? quotes[i].result[0] : 0n })).filter((k) => k.quoted > 0n);
  good.sort((a, b) => (b.quoted > a.quoted ? 1 : b.quoted < a.quoted ? -1 : 0));
  // Measure from the best pool, or from the next two when they agree: one odd price must not push out the real pools.
  const [a, b, c] = good.map((k) => Number(k.quoted));
  const floor = (c >= b * 0.95 ? b : a) * keepWithin;
  return good
    .filter((k) => Number(k.quoted) >= floor)
    .slice(0, max)
    .map((k) => ({ id: k.id, ...k.key, lpFee: Number(k.slot0[3]), liquidity: k.liquidity.toString(), createdBlock: k.createdBlock }));
}
for (const t of tokens) {
  const dollar = await initLogs(USDC, t.address);
  t.pools = await cleanPools(dollar, USDC, parseUnits("10", 6), DIRECT);
  const gas = await initLogs(HYPE, t.address);
  t.ethPools = await cleanPools(gas, HYPE, parseEther("0.2"), DIRECT);
  console.log(`${t.symbol}: USDC ${dollar.length} pool(s), ${t.pools.length} kept · HYPE ${gas.length} pool(s), ${t.ethPools.length} kept`);
}
const hub = await initLogs(HYPE, USDC);
const ethUsdgPools = await cleanPools(hub, HYPE, parseEther("2"), HUB);
console.log(`HYPE/USDC: ${hub.length} pool(s), ${ethUsdgPools.length} kept`);

const kept = tokens.filter((t) => t.pools.length || t.ethPools.length);
if (!kept.length || !ethUsdgPools.length) throw new Error("no usable pools found: app/pools-elysium.json was left as it is");
const out = {
  generatedAt: new Date().toISOString(),
  chainId: 99901,
  quoter: QUOTER,
  stateView: STATE_VIEW,
  usdg: { symbol: "USDC", address: USDC, decimals: 6 },
  eth: { symbol: "HYPE", address: HYPE, decimals: 18 },
  ethUsdgPools,
  tokens: kept,
};
writeFileSync(new URL("../app/pools-elysium.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote app/pools-elysium.json (${kept.map((t) => t.symbol).join(", ")})`);
