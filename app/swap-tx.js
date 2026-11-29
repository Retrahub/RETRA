/*
 * RETRA Swap: transaction builder for a single-pool Uniswap v4 exact-input swap on Robinhood Chain.
 *
 * Flow (all contracts are Uniswap's own, from developers.uniswap.org deployments for chain 4663):
 *   1. tokenIn.approve(Permit2, amountIn)                 only if the ERC-20 allowance is too low
 *   2. Permit2.approve(tokenIn, UniversalRouter, amountIn, now + 30 min)   only if needed
 *   3. UniversalRouter.execute(V4_SWAP, [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL], deadline)
 * Approvals are for the exact amount, the output goes to the caller (TAKE_ALL) and the swap reverts
 * if it would pay less than amountOutMinimum. The Robinhood Chain router's ExactInputSingleParams has
 * an extra `minHopPriceX36` field (checked against its verified source); 0 turns that extra check off.
 */
import { encodeAbiParameters, encodeFunctionData, parseAbi } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";

export const UNIVERSAL_ROUTER = "0x204FAca1764B154221e35c0d20aBb3c525710498"; // Universal Router 2.1.2
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

const V4_SWAP = "0x10";
const ACTIONS = "0x060c0f"; // SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL

export const routerAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "error V4TooLittleReceived(uint256 minAmountOutReceived, uint256 amountReceived)",
  "error V4TooLittleReceivedPerHopSingle(uint256 minHopPriceX36, uint256 priceX36)",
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

/** Calldata for UniversalRouter.execute: swap amountIn of tokenIn for tokenOut in one v4 pool. */
export function buildSwapCalldata({ pool, tokenIn, tokenOut, amountIn, amountOutMinimum, deadline }) {
  const zeroForOne = pool.currency0.toLowerCase() === tokenIn.toLowerCase();
  const swap = encodeAbiParameters(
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
        zeroForOne,
        amountIn,
        amountOutMinimum,
        minHopPriceX36: 0n,
        hookData: "0x",
      },
    ]
  );
  const settleAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenIn, amountIn]);
  const takeAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenOut, amountOutMinimum]);
  const v4Input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [ACTIONS, [swap, settleAll, takeAll]]);
  return encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [V4_SWAP, [v4Input], deadline] });
}

export const erc20ApproveCalldata = (amount) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, amount] });

export const permit2ApproveCalldata = (token, amount, expiration) =>
  encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, UNIVERSAL_ROUTER, amount, expiration] });
