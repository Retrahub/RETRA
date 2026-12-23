/*
 * RETRA Pools: liquidity math and Uniswap v4 PositionManager calldata for full-range and price-range positions.
 * No imports on purpose: the caller passes an ABI encoder `enc(types, values) -> 0x…`, so the exact same code runs
 * in the browser (viem) and in the mainnet-fork rehearsal (ethers, contracts/scripts/fork-pools.js).
 *
 * PositionManager.modifyLiquidities(unlockData, deadline), unlockData = abi.encode(bytes actions, bytes[] params):
 *   add:      MINT_POSITION(key, tickLower, tickUpper, liquidity, amount0Max, amount1Max, owner, hookData)
 *             SETTLE_PAIR(currency0, currency1)                 tokens are pulled through Permit2
 *             SWEEP(currency0, owner)                           only with ETH/HYPE: the unused part of the sent value goes back
 *   withdraw: DECREASE_LIQUIDITY(tokenId, liquidity, amount0Min, amount1Min, hookData)
 *             TAKE_PAIR(currency0, currency1, recipient)
 *
 * Without range arguments everything is full range, as before. With `sqrtLower`/`sqrtUpper` (from `sqrtAtTick`) and
 * `tickLower`/`tickUpper` (from `rangeTicks`) the same functions build a concentrated position: the same money then
 * gives more depth near the current price, but earns nothing while the price is outside the range.
 */
export const ACTIONS = { DECREASE_LIQUIDITY: 0x01, MINT_POSITION: 0x02, SETTLE_PAIR: 0x0d, TAKE_PAIR: 0x11, SWEEP: 0x14 };
const NATIVE = "0x0000000000000000000000000000000000000000"; // ETH or HYPE in Uniswap v4; always currency0
export const FULL_RANGE = { tickLower: -887270, tickUpper: 887270 }; // widest range for tick spacing 10
export const Q96 = 2n ** 96n;

/** sqrt(1.0001^tick) * 2^96. A float estimate of Uniswap's TickMath (relative error about 1e-14), well inside the 1% slippage margin. */
export const sqrtAtTick = (tick) => BigInt(Math.round(Math.exp((tick / 2) * Math.log(1.0001)) * 2 ** 96));
// The two ends of the full range.
export const SQRT_LOWER = sqrtAtTick(FULL_RANGE.tickLower);
export const SQRT_UPPER = sqrtAtTick(FULL_RANGE.tickUpper);

const KEY = "(address,address,uint24,int24,address)";
const keyTuple = (k) => [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks];
const ceilDiv = (a, b) => (a + b - 1n) / b;
const hexByte = (n) => n.toString(16).padStart(2, "0");
const clamp = (P, a, b) => (P < a ? a : P > b ? b : P);

/**
 * Ticks for a range of about ±pct% around the current tick: from price ÷ (1 + pct/100) to price × (1 + pct/100),
 * widened to the pool's tick spacing. `pct` null or 0 means full range.
 */
export function rangeTicks({ tick, pct, spacing = 10 }) {
  if (!pct) return { ...FULL_RANGE };
  const d = Math.round(Math.log(1 + pct / 100) / Math.log(1.0001));
  const s = Number(spacing);
  let tickLower = Math.floor((Number(tick) - d) / s) * s;
  let tickUpper = Math.ceil((Number(tick) + d) / s) * s;
  if (tickUpper <= Number(tick)) tickUpper += s;
  tickLower = Math.max(tickLower, FULL_RANGE.tickLower);
  tickUpper = Math.min(tickUpper, FULL_RANGE.tickUpper);
  return { tickLower, tickUpper };
}

/** Liquidity for a position that puts `usdgAmount` (raw, 6 decimals) on the USDG side. 0 if the range holds no USDG at this price. */
export function liquidityForUsdg({ sqrtPriceX96, usdgIs0, usdgAmount, sqrtLower = SQRT_LOWER, sqrtUpper = SQRT_UPPER }) {
  const a = BigInt(sqrtLower);
  const b = BigInt(sqrtUpper);
  const P = clamp(BigInt(sqrtPriceX96), a, b);
  if (usdgIs0) return P >= b ? 0n : (BigInt(usdgAmount) * P * b) / ((b - P) * Q96);
  return P <= a ? 0n : (BigInt(usdgAmount) * Q96) / (P - a);
}

/** Token amounts (raw, rounded up) that a position of `liquidity` needs at the current price. */
export function amountsForLiquidity({ sqrtPriceX96, liquidity, sqrtLower = SQRT_LOWER, sqrtUpper = SQRT_UPPER }) {
  const a = BigInt(sqrtLower);
  const b = BigInt(sqrtUpper);
  const P = clamp(BigInt(sqrtPriceX96), a, b);
  const L = BigInt(liquidity);
  const amount0 = P < b ? ceilDiv(L * Q96 * (b - P), P * b) : 0n;
  const amount1 = P > a ? ceilDiv(L * (P - a), Q96) : 0n;
  return { amount0, amount1 };
}

/** Pool price as USDG per one whole stock token. */
export function usdgPerStock({ sqrtPriceX96, usdgIs0, stockDecimals = 18 }) {
  const ratio = (Number(BigInt(sqrtPriceX96)) / 2 ** 96) ** 2; // currency1 per currency0, raw units
  const usdgPerStockRaw = usdgIs0 ? 1 / ratio : ratio;
  return usdgPerStockRaw * 10 ** (stockDecimals - 6);
}

/**
 * Largest swap each way, in raw USDG units (fee ignored), that RetraSessionHook's price band lets through: after the
 * swap the pool price may be at most maxDeviationBps from the Chainlink price (a swap that ends closer than it started
 * is also allowed). Uses the hook's own units, currency1 per currency0 in raw amounts; oracleX128 is the Chainlink
 * price in those units × 2^128 (RetraSessionHook.status). `liquidity` is the active liquidity, assumed to reach from
 * sqrtLower to sqrtUpper. Returns Numbers: { buy, sell } = USDG paid for a stock purchase / received for a sale.
 */
export function bandRoom({ sqrtPriceX96, liquidity, usdgIs0, oracleX128, maxDeviationBps, sqrtLower = SQRT_LOWER, sqrtUpper = SQRT_UPPER }) {
  const band = Number(maxDeviationBps) / 10000;
  const O = Number(BigInt(oracleX128)) / 2 ** 128;
  const s = Number(BigInt(sqrtPriceX96)) / 2 ** 96;
  const sUp = Math.min(Math.sqrt(O * (1 + band)), Number(BigInt(sqrtUpper)) / 2 ** 96);
  const sDown = Math.max(Math.sqrt(O * (1 - band)), Number(BigInt(sqrtLower)) / 2 ** 96);
  const L = Number(BigInt(liquidity));
  // Price up = more currency1 per currency0: with USDG as currency0 that is a stock sale, otherwise a purchase.
  const up = sUp > s ? (usdgIs0 ? L * (1 / s - 1 / sUp) : L * (sUp - s)) : 0;
  const down = sDown < s ? (usdgIs0 ? L * (1 / sDown - 1 / s) : L * (s - sDown)) : 0;
  return usdgIs0 ? { buy: down, sell: up } : { buy: up, sell: down };
}

/** Liquidity that uses `amount` (raw) of one token in a range lying fully on one side of the current price. */
export function liquidityOneSided({ isToken0, amount, sqrtLower, sqrtUpper }) {
  const a = BigInt(sqrtLower);
  const b = BigInt(sqrtUpper);
  return isToken0 ? (BigInt(amount) * a * b) / ((b - a) * Q96) : (BigInt(amount) * Q96) / (b - a);
}

/* ---------- setting a (nearly) empty pool's price to the Chainlink price ---------- */
const LOG = Math.log(1.0001);
/** The tick of a Chainlink price given as oracleX128 (RetraSessionHook.status), not rounded. */
export const oracleTick = (oracleX128) => Math.log(Number(BigInt(oracleX128)) / 2 ** 128) / LOG;

/** Tick-bitmap words (StateView.getTickBitmap) covering every position edge that matters between `tick` and the target. */
export function syncWords({ tick, oracleX128, spacing = 10 }) {
  const at = (t) => Math.floor(Math.floor(t / spacing) / 256);
  const target = oracleTick(oracleX128);
  const [from, to] = [at(Math.min(Number(tick), target) - 200), at(Math.max(Number(tick), target) + 200)];
  return Array.from({ length: to - from + 1 }, (x, i) => from + i);
}
/** Initialized ticks in one bitmap word. */
export function ticksInWord(word, bitmap, spacing = 10) {
  const out = [];
  for (let b = 0; b < 256; b++) if ((BigInt(bitmap) >> BigInt(b)) & 1n) out.push((word * 256 + b) * spacing);
  return out;
}

/**
 * Plan to bring the price of an empty or nearly empty pool to the Chainlink price. Where a pool has no liquidity a swap
 * moves the price for free, and where it has little, for little. Up to two small transactions:
 *   1. unless the pool has enough depth there already (`ready`): a tiny position (about 1 USDG, 1% wide) that begins at
 *      the Chainlink price and lies beyond it as seen from the current price, so it holds one token only (USDG when the
 *      pool price is too high, stock when it is too low). It stops the price there;
 *   2. a swap of `swapIn`, just enough to trade through what lies in between and arrive at the Chainlink price.
 * RetraSessionHook lets the swap through because it ends closer to the Chainlink price than it started.
 *   liquidity: active liquidity now; nets: [{ tick, net }] for the initialized ticks found with syncWords/ticksInWord
 *   (net = StateView.getTickLiquidity's liquidityNet); feePips: LP fee now, 500 = 0.05%.
 * Returns null when the pool is within `minDevPct` of the Chainlink price already, and { tooDeep: true } when the swap
 * would cost more than `maxUsdg`: then the pool has real liquidity and its price is for traders to correct.
 * Amounts are raw. `swapMin` is the least the swap must return (3% under the computed amount).
 */
export function syncPlan({ sqrtPriceX96, tick, liquidity, nets, oracleX128, usdgIs0, spacing = 10, feePips = 0, minDevPct = 0.5, sizeUsdg = 1_000_000n, maxUsdg = 5_000_000n }) {
  const O = BigInt(oracleX128);
  const ratio = Number(O) / 2 ** 128; // Chainlink price in the pool's units: currency1 per currency0, raw
  const s0 = Number(BigInt(sqrtPriceX96)) / 2 ** 96;
  if (!(ratio > 0) || !(s0 > 0) || Math.abs((s0 * s0) / ratio - 1) * 100 < minDevPct) return null;
  const s = Number(spacing);
  const target = oracleTick(O);
  const down = s0 * s0 > ratio; // the pool's raw price has to fall: token0 is sold for token1
  const dir = down ? -1 : 1;
  const toStock = (usdg) => (usdgIs0 ? (BigInt(usdg) * O) >> 128n : (BigInt(usdg) << 128n) / O);
  const raw = (isToken0, usdg) => (isToken0 === usdgIs0 ? BigInt(usdg) : toStock(usdg)); // `usdg` worth of that token
  const inIs0 = down; // the swap pays with token0 when the price falls, with token1 when it rises

  // The tiny position. It begins one spacing before the Chainlink price, so the swap ends a little inside it.
  const edge = Math.round((target - dir * s) / s) * s;
  const ticks = down ? { tickLower: edge - 10 * s, tickUpper: edge } : { tickLower: edge, tickUpper: edge + 10 * s };
  if (down ? ticks.tickUpper > Number(tick) : ticks.tickLower <= Number(tick)) return null; // would touch the current price
  const range = { sqrtLower: sqrtAtTick(ticks.tickLower), sqrtUpper: sqrtAtTick(ticks.tickUpper) };
  const miniL = liquidityOneSided({ isToken0: !inIs0, amount: raw(!inIs0, sizeUsdg), ...range });
  const need = amountsForLiquidity({ sqrtPriceX96, liquidity: miniL, ...range });

  // Walk from the current price to the Chainlink price, adding up what the liquidity on the way takes and gives.
  const wall = Number(miniL) / 2; // enough depth to stop the price
  const sq = (t) => Math.exp((t / 2) * LOG);
  const walk = (list) => {
    const ahead = list
      .map((x) => ({ tick: Number(x.tick), net: Number(x.net) }))
      .filter((x) => (down ? x.tick <= Number(tick) : x.tick > Number(tick)))
      .sort((a, b) => dir * (a.tick - b.tick));
    let at = s0;
    let L = Number(BigInt(liquidity));
    let paid = 0;
    let got = 0;
    const go = (to) => {
      if (dir * (to - at) <= 0) return;
      paid += down ? L * (1 / to - 1 / at) : L * (to - at);
      got += down ? L * (at - to) : L * (1 / at - 1 / to);
      at = to;
    };
    const cross = (x) => (L = Math.max(0, L + dir * x.net));
    for (const x of ahead.filter((x) => dir * (x.tick - target) <= 0)) {
      go(sq(x.tick));
      cross(x);
    }
    go(Math.sqrt(ratio));
    // Depth may also begin just past the Chainlink price (a tiny position made before that price moved a little).
    for (const x of ahead.filter((x) => dir * (x.tick - target) > 0 && dir * (x.tick - target) <= 40)) {
      if (L >= wall) break;
      go(sq(x.tick));
      cross(x);
    }
    return { paid, got, ready: L >= wall };
  };
  const now = walk(nets);
  const end = now.ready ? now : walk([...nets, { tick: ticks.tickLower, net: miniL }, { tick: ticks.tickUpper, net: -miniL }]);
  // The fee on top, and 0.02 USDG so the swap surely arrives inside the liquidity.
  const swapIn = BigInt(Math.ceil(end.paid / (1 - Number(feePips) / 1e6))) + raw(inIs0, 20_000n);
  if (swapIn > raw(inIs0, maxUsdg)) return { tooDeep: true };
  return {
    ready: now.ready, // true: skip the tiny position, the swap is enough
    ticks,
    liquidity: miniL,
    amount0Max: withSlippage(need.amount0, 100, true),
    amount1Max: withSlippage(need.amount1, 100, true),
    holdsUsdg: !inIs0 === usdgIs0, // the tiny position's token; the swap pays with the other one
    zeroForOne: down,
    swapIn,
    swapMin: BigInt(Math.floor(end.got * 0.97)),
    tickTarget: Math.floor(target),
    sqrtTarget: BigInt(Math.round(Math.sqrt(ratio) * 2 ** 96)),
  };
}

export const withSlippage = (amount, bps, up) => (up ? (BigInt(amount) * BigInt(10000 + bps)) / 10000n : (BigInt(amount) * BigInt(10000 - bps)) / 10000n);

function unlockData(enc, actions, params) {
  const actionBytes = "0x" + actions.map(hexByte).join("");
  return enc(["bytes", "bytes[]"], [actionBytes, params]);
}

/**
 * unlockData to mint a position owned by `owner` (full range unless tickLower/tickUpper are given). When currency0 is the
 * chain's own coin, send amount0Max as the transaction's value: what the position doesn't need is returned to `owner`.
 */
export function mintUnlockData(enc, { key, liquidity, amount0Max, amount1Max, owner, tickLower = FULL_RANGE.tickLower, tickUpper = FULL_RANGE.tickUpper }) {
  const mint = enc(
    [KEY, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
    [keyTuple(key), tickLower, tickUpper, BigInt(liquidity), BigInt(amount0Max), BigInt(amount1Max), owner, "0x"]
  );
  const settle = enc(["address", "address"], [key.currency0, key.currency1]);
  if (key.currency0 !== NATIVE) return unlockData(enc, [ACTIONS.MINT_POSITION, ACTIONS.SETTLE_PAIR], [mint, settle]);
  const sweep = enc(["address", "address"], [NATIVE, owner]);
  return unlockData(enc, [ACTIONS.MINT_POSITION, ACTIONS.SETTLE_PAIR, ACTIONS.SWEEP], [mint, settle, sweep]);
}

/** unlockData to take `liquidity` out of position `tokenId` and send both tokens to `recipient`. */
export function withdrawUnlockData(enc, { key, tokenId, liquidity, amount0Min, amount1Min, recipient }) {
  const decrease = enc(["uint256", "uint256", "uint128", "uint128", "bytes"], [BigInt(tokenId), BigInt(liquidity), BigInt(amount0Min), BigInt(amount1Min), "0x"]);
  const take = enc(["address", "address", "address"], [key.currency0, key.currency1, recipient]);
  return unlockData(enc, [ACTIONS.DECREASE_LIQUIDITY, ACTIONS.TAKE_PAIR], [decrease, take]);
}
