/*
 * RETRA Pools: liquidity math and Uniswap v4 PositionManager calldata for full-range positions.
 * No imports on purpose: the caller passes an ABI encoder `enc(types, values) -> 0x…`, so the exact same code runs
 * in the browser (viem) and in the mainnet-fork rehearsal (ethers, contracts/scripts/fork-pools.js).
 *
 * PositionManager.modifyLiquidities(unlockData, deadline), unlockData = abi.encode(bytes actions, bytes[] params):
 *   add:      MINT_POSITION(key, tickLower, tickUpper, liquidity, amount0Max, amount1Max, owner, hookData)
 *             SETTLE_PAIR(currency0, currency1)                 tokens are pulled through Permit2
 *   withdraw: DECREASE_LIQUIDITY(tokenId, liquidity, amount0Min, amount1Min, hookData)
 *             TAKE_PAIR(currency0, currency1, recipient)
 */
export const ACTIONS = { DECREASE_LIQUIDITY: 0x01, MINT_POSITION: 0x02, SETTLE_PAIR: 0x0d, TAKE_PAIR: 0x11 };
export const FULL_RANGE = { tickLower: -887270, tickUpper: 887270 }; // widest range for tick spacing 10
export const Q96 = 2n ** 96n;
// sqrt(1.0001^tick) * 2^96 at the two ends of the full range (only their rough size matters for the amounts).
export const SQRT_LOWER = BigInt(Math.round(Math.sqrt(1.0001 ** FULL_RANGE.tickLower) * 2 ** 96));
export const SQRT_UPPER = BigInt(Math.round(Math.exp((FULL_RANGE.tickUpper / 2) * Math.log(1.0001)) * 2 ** 96));

const KEY = "(address,address,uint24,int24,address)";
const keyTuple = (k) => [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks];
const ceilDiv = (a, b) => (a + b - 1n) / b;
const hexByte = (n) => n.toString(16).padStart(2, "0");

/** Liquidity for a full-range position that puts `usdgAmount` (raw, 6 decimals) on the USDG side. */
export function liquidityForUsdg({ sqrtPriceX96, usdgIs0, usdgAmount }) {
  const P = BigInt(sqrtPriceX96);
  if (usdgIs0) return (BigInt(usdgAmount) * P * SQRT_UPPER) / ((SQRT_UPPER - P) * Q96);
  return (BigInt(usdgAmount) * Q96) / (P - SQRT_LOWER);
}

/** Token amounts (raw, rounded up) that a full-range position of `liquidity` needs at the current price. */
export function amountsForLiquidity({ sqrtPriceX96, liquidity }) {
  const P = BigInt(sqrtPriceX96);
  const L = BigInt(liquidity);
  const amount0 = ceilDiv(L * Q96 * (SQRT_UPPER - P), P * SQRT_UPPER);
  const amount1 = ceilDiv(L * (P - SQRT_LOWER), Q96);
  return { amount0, amount1 };
}

/** Pool price as USDG per one whole stock token. */
export function usdgPerStock({ sqrtPriceX96, usdgIs0, stockDecimals = 18 }) {
  const ratio = (Number(BigInt(sqrtPriceX96)) / 2 ** 96) ** 2; // currency1 per currency0, raw units
  const usdgPerStockRaw = usdgIs0 ? 1 / ratio : ratio;
  return usdgPerStockRaw * 10 ** (stockDecimals - 6);
}

export const withSlippage = (amount, bps, up) => (up ? (BigInt(amount) * BigInt(10000 + bps)) / 10000n : (BigInt(amount) * BigInt(10000 - bps)) / 10000n);

function unlockData(enc, actions, params) {
  const actionBytes = "0x" + actions.map(hexByte).join("");
  return enc(["bytes", "bytes[]"], [actionBytes, params]);
}

/** unlockData to mint a full-range position owned by `owner`. */
export function mintUnlockData(enc, { key, liquidity, amount0Max, amount1Max, owner }) {
  const mint = enc(
    [KEY, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
    [keyTuple(key), FULL_RANGE.tickLower, FULL_RANGE.tickUpper, BigInt(liquidity), BigInt(amount0Max), BigInt(amount1Max), owner, "0x"]
  );
  const settle = enc(["address", "address"], [key.currency0, key.currency1]);
  return unlockData(enc, [ACTIONS.MINT_POSITION, ACTIONS.SETTLE_PAIR], [mint, settle]);
}

/** unlockData to take `liquidity` out of position `tokenId` and send both tokens to `recipient`. */
export function withdrawUnlockData(enc, { key, tokenId, liquidity, amount0Min, amount1Min, recipient }) {
  const decrease = enc(["uint256", "uint256", "uint128", "uint128", "bytes"], [BigInt(tokenId), BigInt(liquidity), BigInt(amount0Min), BigInt(amount1Min), "0x"]);
  const take = enc(["address", "address", "address"], [key.currency0, key.currency1, recipient]);
  return unlockData(enc, [ACTIONS.DECREASE_LIQUIDITY, ACTIONS.TAKE_PAIR], [decrease, take]);
}
