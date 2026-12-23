/*
 * The chains RETRA works on. On both: Swap, positions, callouts, Tail and Portfolio. Only on Robinhood Chain: RETRA Pools.
 * On Elysium (Kinetiq's L2 on HyperEVM, gas HYPE) RETRA uses Uniswap's own v4 contracts and has none of its own, because
 * its pools need a stock price on the same chain (none there on 2026-12-24: no feed, and Elysium's EL1Read isn't live).
 * Elysium addresses: developers.uniswap.org/contracts/v4/deployments, checked on-chain on 2026-12-23.
 */
import { createPublicClient, defineChain, fallback, http } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { BLOCKSCOUT_API, CHAIN, CONTRACTS } from "./chain.js?v=6";
import { chainTransport } from "./rpc.js?v=2";
import { UNIVERSAL_ROUTER } from "./swap-tx.js?v=11";

const ELYSIUM = {
  id: 99901,
  hex: "0x1863d",
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
  rpcFallback: "https://elysium.drpc.org",
  explorer: "https://elysium.kinetiq.xyz",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
};
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"; // same address on both chains

const viemChain = (c) =>
  defineChain({ id: c.id, name: c.name, nativeCurrency: c.nativeCurrency, rpcUrls: { default: { http: [c.rpc] } }, contracts: { multicall3: { address: MULTICALL3 } } });
const make = (chain, transport, rest) => {
  const viem = viemChain(chain);
  return { chain, viem, client: createPublicClient({ chain: viem, transport }), ...rest };
};

export const NETS = {
  robinhood: make(CHAIN, chainTransport(), {
    key: "robinhood",
    poolsFile: "pools.json?v=8",
    retraPools: true, // quote RETRA's own pools too
    history: true, // Blockscout lists the wallet's swaps
    uniswap: "robinhood", // chain name in links to the Uniswap app
    tail: { min: 1, start: "10" }, // smallest and first size in Tail (tail.js), in USDG
    router: UNIVERSAL_ROUTER,
    poolManager: CONTRACTS.poolManager,
    positionManager: CONTRACTS.positionManager,
    stateView: CONTRACTS.stateView,
    blockscout: BLOCKSCOUT_API, // lists position NFTs and their transfers
    base: "USDG",
    nativeAmount: "0.01",
    gasReserve: 100_000_000_000_000n, // 0.0001 ETH kept back for the network fee when paying in ETH
  }),
  elysium: make(ELYSIUM, fallback([ELYSIUM.rpc, ELYSIUM.rpcFallback].map((u) => http(u, { timeout: 6000, retryCount: 0 })), { retryCount: 1 }), {
    key: "elysium",
    uniswap: "elysium",
    tail: { min: 1, start: "10", coin: { min: 0.02, start: "0.2" } }, // in USDC, or in HYPE for a HYPE pair
    logs: createPublicClient({ transport: http(ELYSIUM.rpc, { timeout: 12_000, retryCount: 0 }) }), // long event searches: the free backup only does 100 blocks
    poolsFile: "pools-elysium.json?v=1",
    viaNative: true, // the liquidity is in HYPE pairs, so USDC goes USDC → HYPE → stock token
    router: "0xA13f7611115752DEB2B13813BDDE16A5073e4b45", // Universal Router 2.1.2, the same version as on Robinhood Chain
    poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1",
    positionManager: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518",
    stateView: "0x27eD73aE0652fdCf71d6793412A7525f32bE9dfE",
    blockscout: null, // no such API there: nft.js reads the PositionManager's own Transfer events
    base: "ETH", // the gas coin's side of the switch: HYPE
    nativeAmount: "0.5",
    gasReserve: 1_000_000_000_000_000n, // 0.001 HYPE
  }),
};

/** The chain a callout or a link names; Robinhood Chain when it names none (callouts from before Elysium). */
export const netOf = (key) => (Object.hasOwn(NETS, String(key)) ? NETS[key] : NETS.robinhood);
