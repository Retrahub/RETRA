/*
 * RETRA Tail: which positions may be copied inside RETRA, and how much of each token a copy needs.
 * Pure functions, no page and no network, so tools/tail-sim.mjs and tools/tail-sim-elysium.mjs test exactly what the app uses.
 *
 * "Cash" is the side of the pool that isn't the stock token, and the unit of the visitor's size: USDG on Robinhood
 * Chain, USDC or HYPE on Elysium.
 */
import { Q96, amountsForLiquidity, sqrtAtTick, withSlippage } from "./lp-tx.js?v=6";

const ZERO = "0x0000000000000000000000000000000000000000";
const lc = (a) => String(a).toLowerCase();
export const MAX_FEE = 10000; // 1%, the same limit as on the Swap tab
export const SLIP_BPS = 100; // at most 1% more of each token if the price moves before the transaction lands

/**
 * May this pool be tailed inside RETRA? Only the chain's dollar (or, with `native`, its own coin) paired with a stock
 * token from RETRA's own list, in a pool without a hook and with a fee of 1% or less, or in one of RETRA's own pools.
 * A callout can point at any Uniswap pool, also one with a fake token or a hook that takes the money, so everything
 * else is refused here.
 * `key` must come from the chain (PositionManager), never from the callouts server.
 * Returns { ok: true, stock, cashIs0, native, retra } or { ok: false, why: "pair" | "token" | "hook" | "fee" }.
 */
export function tailPool(key, { usdg, tokens, retraPools, native = false }) {
  const [a, b] = [lc(key.currency0), lc(key.currency1)];
  const dollar = [a, b].indexOf(lc(usdg));
  const withCoin = a === ZERO; // Uniswap puts the chain's own coin first
  if (withCoin ? !native || dollar >= 0 : dollar < 0) return { ok: false, why: "pair" };
  const cashIs0 = withCoin || dollar === 0;
  const stock = tokens.find((t) => lc(t.address) === (cashIs0 ? b : a));
  if (!stock) return { ok: false, why: "token" };
  const retra = retraPools.some(
    (p) => lc(p.currency0) === a && lc(p.currency1) === b && Number(p.fee) === Number(key.fee) && Number(p.tickSpacing) === Number(key.tickSpacing) && lc(p.hooks) === lc(key.hooks)
  );
  if (!retra && lc(key.hooks) !== ZERO) return { ok: false, why: "hook" };
  if (!retra && Number(key.fee) > MAX_FEE) return { ok: false, why: "fee" };
  return { ok: true, stock, cashIs0, native: withCoin, retra };
}

/** What `amount` (raw) of the stock token is worth in raw cash at the pool price. */
export function stockToCash({ sqrtPriceX96, cashIs0, amount }) {
  const P2 = BigInt(sqrtPriceX96) ** 2n;
  const Q192 = Q96 * Q96;
  return cashIs0 ? (BigInt(amount) * Q192) / P2 : (BigInt(amount) * P2) / Q192;
}

/**
 * A position with the same ticks, worth `budget` (raw cash) in total at the pool price, both tokens together.
 * Outside the range it needs one token only. Returns null when the budget is too small to make a position.
 */
export function tailPlan({ sqrtPriceX96, cashIs0, tickLower, tickUpper, budget }) {
  const at = { sqrtPriceX96, sqrtLower: sqrtAtTick(tickLower), sqrtUpper: sqrtAtTick(tickUpper) };
  const worth = (x) => (cashIs0 ? x.amount0 + stockToCash({ sqrtPriceX96, cashIs0, amount: x.amount1 }) : x.amount1 + stockToCash({ sqrtPriceX96, cashIs0, amount: x.amount0 }));
  const REF = 10n ** 30n;
  const total = worth(amountsForLiquidity({ ...at, liquidity: REF }));
  const liquidity = total > 0n ? (REF * BigInt(budget)) / total : 0n;
  if (liquidity <= 0n) return null;
  return { liquidity, ...tailNeeds({ ...at, cashIs0, liquidity }) };
}

/** Tokens that `liquidity` needs at this price, and the most the transaction may take (1% more). */
export function tailNeeds({ sqrtPriceX96, sqrtLower, sqrtUpper, cashIs0, liquidity }) {
  const { amount0, amount1 } = amountsForLiquidity({ sqrtPriceX96, liquidity, sqrtLower, sqrtUpper });
  const max0 = withSlippage(amount0, SLIP_BPS, true);
  const max1 = withSlippage(amount1, SLIP_BPS, true);
  return {
    max0,
    max1,
    cash: cashIs0 ? { need: amount0, max: max0 } : { need: amount1, max: max1 },
    stock: cashIs0 ? { need: amount1, max: max1 } : { need: amount0, max: max0 },
  };
}

/** Pool price as cash per one whole stock token. */
export const cashPerStock = ({ sqrtPriceX96, cashIs0, stockDecimals = 18, cashDecimals = 6 }) =>
  Number(stockToCash({ sqrtPriceX96, cashIs0, amount: 10n ** BigInt(stockDecimals) })) / 10 ** cashDecimals;

/**
 * The largest budget (in cash, rounded down to `digits`) this wallet can tail with, counting that missing stock tokens
 * are bought with its cash (4% kept aside for that swap). `plan` is any plan at the current price, `budget` its size.
 */
export function mostBudget({ plan, budget, cashBalance, stockBalance, sqrtPriceX96, cashIs0, cashDecimals = 6, digits = 2 }) {
  const unit = 10 ** cashDecimals;
  const inCash = (amount) => Number(stockToCash({ sqrtPriceX96, cashIs0, amount })) / unit;
  const u = Number(plan.cash.max) / unit / budget; // cash needed per unit of budget
  const s = inCash(plan.stock.max) / budget; // the same for the stock side
  const [U, S] = [Number(cashBalance) / unit, inCash(stockBalance)];
  const BUY = 1.04;
  const noBuy = u > 0 ? U / u : Infinity;
  const b = s * noBuy <= S ? noBuy : (U + BUY * S) / (u + BUY * s);
  return Math.max(0, Math.floor(b * 10 ** digits) / 10 ** digits);
}
