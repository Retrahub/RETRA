// RETRA: find Uniswap v4 pools that pair stock tokens with USDG on Robinhood Chain.
// Writes app/pools.json, which the Swap page quotes live. Re-run to pick up new pools:
//   node tools/discover-pools.mjs
// Reads only public chain data. Uses viem from api/node_modules (run `npm install` in api/ first).
import { writeFileSync } from "node:fs";
import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseUnits,
} from "../api/node_modules/viem/_esm/index.js";

const RPC = "https://rpc.mainnet.chain.robinhood.com"; // allows 10M blocks per getLogs
const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const QUOTER = "0x8dc178efb8111bb0973dd9d722ebeff267c98f94";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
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
  tokens.push({ symbol, name, address, decimals: Number(decimals), pools: [] });
}
const bySymbolAddr = new Map(tokens.map((t) => [lc(t.address), t]));
console.log(`tokens verified: ${tokens.map((t) => t.symbol).join(", ")}`);

// 2. Initialize events for each exact token/USDG pair, in 10M-block chunks.
//    (USDG alone matches far too many launchpad pools; an exact pair keeps results small.)
const latest = await client.getBlockNumber();
const found = [];
for (const t of tokens) {
  const [c0, c1] = lc(USDG) < lc(t.address) ? [USDG, t.address] : [t.address, USDG];
  for (let from = 0n; from <= latest; from += CHUNK) {
    const to = from + CHUNK - 1n > latest ? latest : from + CHUNK - 1n;
    const logs = await client.getLogs({
      address: POOL_MANAGER,
      event: initialize,
      args: { currency0: c0, currency1: c1 },
      fromBlock: from,
      toBlock: to,
    });
    for (const l of logs) found.push(l);
    await sleep(200);
  }
  console.log(`${t.symbol}/USDG: ${found.filter((l) => [lc(l.args.currency0), lc(l.args.currency1)].includes(lc(t.address))).length} pool(s) initialised`);
}

// 3. Keep pools whose other side is one of our stock tokens, with liquidity and a working quote.
//    Safety filter: no custom hooks (their code isn't reviewed here) and a fee of at most 1%.
//    Anyone can create a pool, and many have 50-99% fees or hooks that act as traps.
const MAX_FEE = 10_000; // 1% in Uniswap fee units (hundredths of a basis point)
for (const l of found) {
  const { currency0, currency1, fee, tickSpacing, hooks } = l.args;
  const token = bySymbolAddr.get(lc(currency0)) || bySymbolAddr.get(lc(currency1));
  if (!token) continue;
  if (lc(hooks) !== "0x0000000000000000000000000000000000000000" || Number(fee) > MAX_FEE) continue;
  const key = { currency0, currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks };
  const id = poolIdOf(key);
  if (id !== l.args.id) {
    console.warn(`pool id mismatch for ${token.symbol}, skipped`);
    continue;
  }
  const [liquidity, slot0] = await Promise.all([
    client.readContract({ address: STATE_VIEW, abi: stateView, functionName: "getLiquidity", args: [id] }),
    client.readContract({ address: STATE_VIEW, abi: stateView, functionName: "getSlot0", args: [id] }),
  ]);
  if (liquidity === 0n) continue;
  const usdgIs0 = lc(currency0) === lc(USDG);
  let quoteOk = false;
  try {
    const { result } = await client.simulateContract({
      address: QUOTER,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: key, zeroForOne: usdgIs0, exactAmount: parseUnits("10", usdgDecimals), hookData: "0x" }],
    });
    quoteOk = result[0] > 0n;
  } catch (e) {
    quoteOk = false;
  }
  if (!quoteOk) {
    console.warn(`${token.symbol} pool ${id.slice(0, 10)} (fee ${fee}, hooks ${hooks}) does not quote, skipped`);
    continue;
  }
  token.pools.push({
    id,
    currency0,
    currency1,
    fee: key.fee,
    tickSpacing: key.tickSpacing,
    hooks,
    lpFee: Number(slot0[3]),
    liquidity: liquidity.toString(),
    createdBlock: Number(l.blockNumber),
  });
  await sleep(150);
}

const out = {
  generatedAt: new Date().toISOString(),
  chainId: 4663,
  quoter: QUOTER,
  stateView: STATE_VIEW,
  usdg: { symbol: "USDG", address: USDG, decimals: usdgDecimals },
  tokens: tokens.filter((t) => t.pools.length).map((t) => ({ ...t, pools: t.pools.sort((a, b) => (BigInt(b.liquidity) > BigInt(a.liquidity) ? 1 : -1)) })),
};
writeFileSync(new URL("../app/pools.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(
  out.tokens.map((t) => `${t.symbol}: ${t.pools.length} pool(s)`).join("\n") + `\nwrote app/pools.json (${out.tokens.length} tokens)`
);
