/*
 * RETRA Swap: transaction builder for Uniswap v4 swaps on Robinhood Chain and Elysium, through one pool, split
 * across several pools, or in two steps through USDG (ETH → USDG → stock token and back), always in one
 * transaction. Exact input ("I pay 100 USDG") or exact output ("I want exactly 1 AAPL",
 * buildExactOutCalldata below).
 *
 * Flow (all contracts are Uniswap's own, from developers.uniswap.org deployments for chain 4663):
 *   1. tokenIn.approve(Permit2, amountIn)                 only if the ERC-20 allowance is too low
 *   2. Permit2.approve(tokenIn, UniversalRouter, amountIn, now + 30 min)   only if needed
 *   3. UniversalRouter.execute(V4_SWAP, [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL], deadline)
 * Approvals are for the exact amount, the output goes to the caller (TAKE_ALL) and the swap reverts
 * if it would pay less than amountOutMinimum. Native ETH (address 0) needs no approval: it is sent as
 * the transaction's value (routeValue) and SETTLE_ALL pays the pool from it; ETH out goes straight to
 * the caller. The Robinhood Chain router's ExactInputSingleParams has
 * an extra `minHopPriceX36` field (checked against its verified source); 0 turns that extra check off.
 */
import { encodeAbiParameters, encodeFunctionData, parseAbi } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";

export const UNIVERSAL_ROUTER = "0x204FAca1764B154221e35c0d20aBb3c525710498"; // Universal Router 2.1.2
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
export const NATIVE = "0x0000000000000000000000000000000000000000"; // ETH in Uniswap v4
export const isNative = (address) => address.toLowerCase() === NATIVE;

const V4_SWAP = "0x10";
// Actions: SWAP_EXACT_IN_SINGLE = 0x06 (once per leg), SETTLE_ALL = 0x0c, TAKE_ALL = 0x0f
// A leg with amountIn 0 (ActionConstants.OPEN_DELTA) swaps everything the previous leg produced.
const OPEN_DELTA = 0n;

export const routerAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "error V4TooLittleReceived(uint256 minAmountOutReceived, uint256 amountReceived)",
  "error V4TooLittleReceivedPerHopSingle(uint256 minHopPriceX36, uint256 priceX36)",
  "error V4TooMuchRequested(uint256 maxAmountInRequested, uint256 amountRequested)",
  "error V4TooMuchRequestedPerHopSingle(uint256 minHopPriceX36, uint256 priceX36)",
  "error V4ExactOutputUnfilled(uint256 amountOutRequested, uint256 amountOutReceived)",
  "error DeltaNotPositive(address currency)",
  "error DeltaNotNegative(address currency)",
  "error TransactionDeadlinePassed()",
  "error ExecutionFailed(uint256 commandIndex, bytes message)",
  "error AllowanceExpired(uint256 deadline)",
  "error InsufficientAllowance(uint256 amount)",
]);
export const permit2Abi = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
]);

const POOL_KEY = {
  name: "poolKey",
  type: "tuple",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
};
const EXACT_INPUT_SINGLE = {
  type: "tuple",
  components: [
    POOL_KEY,
    { name: "zeroForOne", type: "bool" },
    { name: "amountIn", type: "uint128" },
    { name: "amountOutMinimum", type: "uint128" },
    { name: "minHopPriceX36", type: "uint256" },
    { name: "hookData", type: "bytes" },
  ],
};

/** Minimum output after slippage, rounded down. slippageBps: 50 = 0.5%. */
export const minOut = (quoted, slippageBps) => (quoted * BigInt(10000 - slippageBps)) / 10000n;

function encodeExactInSingle(pool, tokenIn, amountIn, amountOutMinimum) {
  return encodeAbiParameters(
    [EXACT_INPUT_SINGLE],
    [
      {
        poolKey: {
          currency0: pool.currency0,
          currency1: pool.currency1,
          fee: pool.fee,
          tickSpacing: pool.tickSpacing,
          hooks: pool.hooks,
        },
        zeroForOne: pool.currency0.toLowerCase() === tokenIn.toLowerCase(),
        amountIn,
        amountOutMinimum,
        minHopPriceX36: 0n,
        hookData: "0x",
      },
    ]
  );
}

// What the caller pays in: the legs that spend tokenIn (a two-step route's second leg spends the
// first leg's output instead).
const paidIn = (legs, tokenIn) =>
  legs.filter((l) => (l.tokenIn || tokenIn).toLowerCase() === tokenIn.toLowerCase()).reduce((s, l) => s + l.amountIn, 0n);

/** ETH to send with the transaction: the input amount when paying in native ETH, otherwise 0. */
export const routeValue = ({ legs, tokenIn }) => (isNative(tokenIn) ? paidIn(legs, tokenIn) : 0n);

/**
 * Calldata for UniversalRouter.execute: swap tokenIn for tokenOut in one transaction, as a list of
 * SWAP_EXACT_IN_SINGLE legs:
 *   one pool      [{ pool, amountIn }]
 *   split route   [{ pool: A, amountIn: a }, { pool: B, amountIn: total - a }]
 *   two steps     [{ pool: ETH/USDG, amountIn }, { pool: USDG/stock, tokenIn: USDG, amountIn: 0n }]
 * (leg.tokenIn defaults to tokenIn; amountIn 0 = swap all of the previous leg's output). One SETTLE_ALL
 * pays the input and one TAKE_ALL sends the total output to the caller, reverting below
 * amountOutMinimum. With several legs the per-leg minimum is 0 and the total minimum protects the trade.
 */
export function buildRouteCalldata({ legs, tokenIn, tokenOut, amountOutMinimum, deadline }) {
  if (!legs.length) throw new Error("no legs");
  const total = paidIn(legs, tokenIn);
  if (total === 0n) throw new Error("nothing paid in");
  const swaps = legs.map((l) =>
    encodeExactInSingle(l.pool, l.tokenIn || tokenIn, l.amountIn ?? OPEN_DELTA, legs.length === 1 ? amountOutMinimum : 0n)
  );
  const actions = "0x" + "06".repeat(legs.length) + "0c0f"; // SWAP_EXACT_IN_SINGLE × n, SETTLE_ALL, TAKE_ALL
  const settleAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenIn, total]);
  const takeAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenOut, amountOutMinimum]);
  const v4Input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, [...swaps, settleAll, takeAll]]);
  return encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [V4_SWAP, [v4Input], deadline] });
}

/* ---------- exact output: "I want exactly 1 AAPL" ---------- */
const EXACT_OUTPUT_SINGLE = {
  type: "tuple",
  components: [
    POOL_KEY,
    { name: "zeroForOne", type: "bool" },
    { name: "amountOut", type: "uint128" },
    { name: "amountInMaximum", type: "uint128" },
    { name: "minHopPriceX36", type: "uint256" },
    { name: "hookData", type: "bytes" },
  ],
};
const SWEEP = "04"; // Universal Router command: send the router's leftover balance of a token (ETH: address 0)
const MSG_SENDER = "0x0000000000000000000000000000000000000001"; // ActionConstants.MSG_SENDER

/** Maximum input after slippage, rounded up. slippageBps: 50 = 0.5%. */
export const maxIn = (quoted, slippageBps) => (quoted * BigInt(10000 + slippageBps) + 9999n) / 10000n;

function encodeExactOutSingle(pool, tokenIn, amountOut, amountInMaximum) {
  return encodeAbiParameters(
    [EXACT_OUTPUT_SINGLE],
    [
      {
        poolKey: { currency0: pool.currency0, currency1: pool.currency1, fee: pool.fee, tickSpacing: pool.tickSpacing, hooks: pool.hooks },
        zeroForOne: pool.currency0.toLowerCase() === tokenIn.toLowerCase(),
        amountOut,
        amountInMaximum,
        minHopPriceX36: 0n,
        hookData: "0x",
      },
    ]
  );
}

/** ETH to send with an exact-output swap: the maximum input when paying in ETH (the rest comes back). */
export const exactOutValue = ({ tokenIn, amountInMaximum }) => (isNative(tokenIn) ? amountInMaximum : 0n);

/**
 * Calldata for UniversalRouter.execute: receive exactly amountOut of tokenOut, paying at most
 * amountInMaximum of tokenIn, with SWAP_EXACT_OUT_SINGLE (0x08) legs in the order they run, from the
 * output side back to the input:
 *   one pool    [{ pool, tokenIn }]
 *   two steps   [{ pool: USDG/stock, tokenIn: USDG, amountInMaximum: usdgMax }, { pool: ETH/USDG, tokenIn: ETH }]
 * The first leg asks for amountOut; each later leg produces exactly the debt the previous leg left
 * (amountOut 0 = OPEN_DELTA). The router reverts if a pool can't deliver the full amount
 * (V4ExactOutputUnfilled) or if a leg or the whole trade costs more than its maximum (V4TooMuchRequested).
 * SETTLE_ALL pays the input, TAKE_ALL sends the output to the caller. Paying in ETH sends
 * amountInMaximum as value, so a SWEEP after the swap returns the unused ETH to the caller.
 */
export function buildExactOutCalldata({ legs, tokenIn, tokenOut, amountOut, amountInMaximum, deadline }) {
  if (!legs.length) throw new Error("no legs");
  if (!(amountOut > 0n) || !(amountInMaximum > 0n)) throw new Error("bad amounts");
  const swaps = legs.map((l, i) =>
    encodeExactOutSingle(l.pool, l.tokenIn || tokenIn, i === 0 ? amountOut : OPEN_DELTA, i === legs.length - 1 ? amountInMaximum : l.amountInMaximum)
  );
  const actions = "0x" + "08".repeat(legs.length) + "0c0f"; // SWAP_EXACT_OUT_SINGLE × n, SETTLE_ALL, TAKE_ALL
  const settleAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenIn, amountInMaximum]);
  const takeAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenOut, amountOut]);
  const v4Input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, [...swaps, settleAll, takeAll]]);
  if (!isNative(tokenIn)) return encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [V4_SWAP, [v4Input], deadline] });
  const sweep = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint160" }], [NATIVE, MSG_SENDER, 0n]);
  return encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [V4_SWAP + SWEEP, [v4Input, sweep], deadline] });
}

/** Calldata for UniversalRouter.execute: swap amountIn of tokenIn for tokenOut in one v4 pool. */
export function buildSwapCalldata({ pool, tokenIn, tokenOut, amountIn, amountOutMinimum, deadline }) {
  return buildRouteCalldata({ legs: [{ pool, amountIn }], tokenIn, tokenOut, amountOutMinimum, deadline });
}

export const erc20ApproveCalldata = (amount) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, amount] });

export const permit2ApproveCalldata = (token, amount, expiration, router = UNIVERSAL_ROUTER) =>
  encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, router, amount, expiration] });
