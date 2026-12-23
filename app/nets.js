/*
 * The chains RETRA's Swap tab works on. Robinhood Chain is home: RETRA Pools, callouts and $RETRA live there.
 * On Elysium (Kinetiq's L2 on HyperEVM, gas HYPE) the Swap tab quotes and uses Uniswap's own v4 contracts; RETRA has
 * no contract of its own there, because its pools need a Chainlink stock price on the same chain.
 * Elysium addresses: developers.uniswap.org/contracts/v4/deployments, checked on-chain on 2026-12-23.
 */
import { createPublicClient, defineChain, fallback, http } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN, CONTRACTS } from "./chain.js?v=6";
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
    router: UNIVERSAL_ROUTER,
    poolManager: CONTRACTS.poolManager,
    base: "USDG",
    nativeAmount: "0.01",
    gasReserve: 100_000_000_000_000n, // 0.0001 ETH kept back for the network fee when paying in ETH
  }),
  elysium: make(ELYSIUM, fallback([ELYSIUM.rpc, ELYSIUM.rpcFallback].map((u) => http(u, { timeout: 6000, retryCount: 0 })), { retryCount: 1 }), {
    key: "elysium",
    poolsFile: "pools-elysium.json?v=1",
    viaNative: true, // the liquidity is in HYPE pairs, so USDC goes USDC → HYPE → stock token
    router: "0xA13f7611115752DEB2B13813BDDE16A5073e4b45", // Universal Router 2.1.2, the same version as on Robinhood Chain
    poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1",
    base: "ETH", // the gas coin's side of the switch: HYPE
    nativeAmount: "0.5",
    gasReserve: 1_000_000_000_000_000n, // 0.001 HYPE
  }),
};
