// RETRA: end-to-end test of Tail on Elysium, without real money. The Elysium twin of tools/tail-sim.mjs.
// Uses the app's own code (app/tail-math.js, app/lp-tx.js, app/swap-tx.js) and its lists (app/pools-elysium.json).
//   1. Rules: only HYPE or USDC with a listed stock token. Fake tokens, hooks and high fees must be refused.
//   2. "Max": a wallet with only HYPE must be able to buy the missing stock and still have enough.
//   3. Transactions, run with eth_simulateV1 on Elysium's current state. A made-up address gets test HYPE inside the
//      simulation only. For the HYPE pool of every stock token, and a USDC pool that exists only in the simulation, four
//      kinds of range: approve the exact amount, add the liquidity (HYPE is sent along), withdraw. The position must get
//      the planned liquidity, unused HYPE must come back, and a maximum that is too low must be refused.
// Exit code 0 = all passed, 1 = something failed. Runs weekly and on changes (.github/workflows/swap-tests.yml).
// Usage: node tools/tail-sim-elysium.mjs        Uses viem from api/node_modules. Reads only public chain data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viemUrl = pathToFileURL(path.join(root, "api/node_modules/viem/_esm/index.js")).href;
const { createPublicClient, decodeFunctionResult, defineChain, encodeAbiParameters, encodeFunctionData, fallback, formatUnits, http, keccak256, parseAbi, parseAbiParameters, parseEther, parseUnits } = await import(viemUrl);

// The app's modules, copied next to each other with the CDN import pointed at the local viem.
const dir = mkdtempSync(path.join(tmpdir(), "retra-tail-sim-"));
for (const f of ["swap-tx", "lp-tx", "tail-math"]) {
  const src = readFileSync(path.join(root, `app/${f}.js`), "utf8");
  writeFileSync(path.join(dir, `${f}.mjs`), src.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/viem@[^"]+\/\+esm/, viemUrl).replace(/"\.\/([a-z-]+)\.js\?v=\d+"/g, '"./$1.mjs"'));
}
const load = (f) => import(pathToFileURL(path.join(dir, `${f}.mjs`)).href);
const [tx, lp, tail] = [await load("swap-tx"), await load("lp-tx"), await load("tail-math")];
rmSync(dir, { recursive: true, force: true });

// The contracts the app uses on Elysium, read from its own settings so the two can't drift apart.
const nets = readFileSync(path.join(root, "app/nets.js"), "utf8").split('key: "elysium"')[1];
const address = (name) => nets.match(new RegExp(`${name}: "(0x[0-9a-fA-F]{40})"`))[1];
const [ROUTER, POSM, STATE_VIEW] = [address("router"), address("positionManager"), address("stateView")];
const MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const RPCS = ["https://rpc.elysium.kinetiq.xyz", "https://elysium.drpc.org"];
const chain = defineChain({ id: 99901, name: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } }, contracts: { multicall3: { address: MC3 } } });
const client = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u, { timeout: 30000, retryCount: 2, retryDelay: 1500 }))) });
const list = JSON.parse(readFileSync(path.join(root, "app/pools-elysium.json"), "utf8"));
const USDC = list.usdg.address;
const HYPE = tx.NATIVE;
const ME = "0x000000000000000000000000000000000000bEEF"; // made-up address, funded only inside the simulation
const lists = { usdg: USDC, tokens: list.tokens, retraPools: [], native: true };
const lc = (a) => a.toLowerCase();
const keyOf = ({ currency0, currency1, fee, tickSpacing, hooks }) => ({ currency0, currency1, fee, tickSpacing, hooks });
const enc = (types, values) => encodeAbiParameters(parseAbiParameters(types.join(",")), values);
const idOf = (k) => keccak256(enc(["address", "address", "uint24", "int24", "address"], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));

let failed = 0;
const report = (name, ok, note = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? ` · ${note}` : ""}`);
};

/* ---------- 1. rules ---------- */
console.log("Rules");
const nvda = list.tokens.find((t) => t.symbol === "wNVDAx");
const hypePool = keyOf(nvda.ethPools[0]);
const FAKE = "0x00000000000000000000000000000000000fa4e0";
const pairOf = (a, b) => (BigInt(a) < BigInt(b) ? { currency0: a, currency1: b } : { currency0: b, currency1: a });
const rule = (name, key, want, l = lists) => {
  const r = tail.tailPool(key, l);
  report(name, (r.ok ? "ok" : r.why) === want, r.ok ? `allowed, ${r.stock.symbol} with ${r.native ? "HYPE" : "USDC"}` : `refused: ${r.why}`);
};
rule("wNVDAx with HYPE", hypePool, "ok");
rule("wNVDAx with USDC", { ...hypePool, ...pairOf(USDC, nvda.address) }, "ok");
rule("unknown token with HYPE", { ...hypePool, currency1: FAKE }, "token");
rule("unknown token with USDC", { ...hypePool, ...pairOf(USDC, FAKE) }, "token");
rule("HYPE with USDC, no stock token", { ...hypePool, currency1: USDC }, "pair");
rule("two stock tokens", { ...hypePool, ...pairOf(nvda.address, list.tokens[1].address) }, "pair");
rule("unknown hook", { ...hypePool, hooks: FAKE }, "hook");
rule("5% fee", { ...hypePool, fee: 50000 }, "fee");
rule("dynamic fee without a hook", { ...hypePool, fee: 0x800000 }, "fee");
rule("a list that doesn't allow the chain's coin", hypePool, "pair", { ...lists, native: false });

/* ---------- chain helpers ---------- */
const abi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
  "function initializePool((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, uint160 sqrtPriceX96) payable returns (int24)",
  "function nextTokenId() view returns (uint256)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function getEthBalance(address) view returns (uint256)",
]);
const call = (to, data, value = 0n) => ({ account: ME, to, data, value });
const run = (to, functionName, args = [], value = 0n) => call(to, encodeFunctionData({ abi, functionName, args }), value);
const simulate = async (calls, blockNumber) => (await client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("20") }], calls }], validation: false, ...(blockNumber ? { blockNumber } : {}) }))[0].calls;
const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);

/** Buy `out` with `amount` HYPE in the best listed pool, as the Swap tab does. */
async function buy(pools, out, amount) {
  const res = await client.multicall({ allowFailure: true, contracts: pools.map((p) => ({ address: list.quoter, abi, functionName: "quoteExactInputSingle", args: [{ poolKey: keyOf(p), zeroForOne: true, exactAmount: amount, hookData: "0x" }] })) });
  const best = pools.map((pool, i) => ({ pool, out: res[i].status === "success" ? res[i].result[0] : 0n })).sort((a, b) => (b.out > a.out ? 1 : -1))[0];
  return call(ROUTER, tx.buildRouteCalldata({ legs: [{ pool: best.pool, amountIn: amount }], tokenIn: HYPE, tokenOut: out, amountOutMinimum: tx.minOut(best.out, 100), deadline }), amount);
}

/* ---------- 2 and 3, per pool ---------- */
async function testPool(label, key, tk, setup, budget) {
  const may = tail.tailPool(key, lists);
  if (!may.ok) return report(`${label}: allowed`, false, may.why);
  const u0 = may.cashIs0;
  const [cash, dec, digits] = may.native ? ["HYPE", 18, 4] : ["USDC", 6, 2];
  const first = await simulate([...setup, run(STATE_VIEW, "getSlot0", [idOf(key)])]);
  const bad = first.findIndex((c) => c.status !== "success");
  if (bad >= 0) return report(`${label}: setup step ${bad + 1}`, false);
  const [sqrtP, tickNow] = decodeFunctionResult({ abi, functionName: "getSlot0", data: first[setup.length].data });
  const tick = Number(tickNow);
  const s = key.tickSpacing;
  const snap = (t) => Math.round(t / s) * s;
  const edge = Math.floor(887272 / s) * s;
  const ranges = { "full range": [-edge, edge], "±10%": [snap(tick - 953), snap(tick + 953)], "above the price": [snap(tick) + 2 * s, snap(tick) + 12 * s], "below the price": [snap(tick) - 12 * s, snap(tick) - 2 * s] };
  const worth = (c, stock) => Number(formatUnits(c + tail.stockToCash({ sqrtPriceX96: sqrtP, cashIs0: u0, amount: stock }), dec));

  await Promise.all(
    Object.entries(ranges).map(async ([name, [tickLower, tickUpper]]) => {
      const at = { sqrtPriceX96: sqrtP, cashIs0: u0, tickLower, tickUpper };
      const plan = tail.tailPlan({ ...at, budget: parseUnits(String(budget), dec) });
      if (!plan) return report(`${label}, ${name}`, false, "no plan");

      // "Max" for a wallet that holds five times the budget in cash and no stock token.
      const have = budget * 5;
      const most = tail.mostBudget({ plan, budget, cashBalance: parseUnits(String(have), dec), stockBalance: 0n, sqrtPriceX96: sqrtP, cashIs0: u0, cashDecimals: dec, digits });
      const big = tail.tailPlan({ ...at, budget: parseUnits(most.toFixed(digits), dec) });
      const cost = Number(formatUnits(big.cash.max, dec)) + worth(0n, big.stock.max) * 1.005 * 1.03;
      report(`${label}, ${name}: Max with ${have} ${cash}`, cost <= have && cost > have * 0.94, `${most} ${cash}, costs up to ${cost.toFixed(4)}`);

      const mint = (over = {}) => {
        const amounts = { amount0Max: plan.max0, amount1Max: plan.max1, ...over };
        return run(POSM, "modifyLiquidities", [lp.mintUnlockData(enc, { key, liquidity: plan.liquidity, ...amounts, owner: ME, tickLower, tickUpper }), deadline], may.native ? amounts.amount0Max : 0n);
      };
      const until = Math.floor(Date.now() / 1000) + 1800;
      const approvals = [...(may.native ? [] : [[USDC, plan.cash.max]]), [tk.address, plan.stock.max]]
        .filter(([, max]) => max > 0n)
        .flatMap(([token, max]) => [run(token, "approve", [tx.PERMIT2, max]), call(tx.PERMIT2, encodeFunctionData({ abi: tx.permit2Abi, functionName: "approve", args: [token, POSM, max, until] }))]);
      const balances = [may.native ? run(MC3, "getEthBalance", [ME]) : run(USDC, "balanceOf", [ME]), run(tk.address, "balanceOf", [ME])];
      // The position's number and the simulation must come from the same block (see tail-sim.mjs).
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const id = await client.readContract({ address: POSM, abi, functionName: "nextTokenId", blockNumber });
      const withdraw = run(POSM, "modifyLiquidities", [lp.withdrawUnlockData(enc, { key, tokenId: id, liquidity: plan.liquidity, amount0Min: 0n, amount1Min: 0n, recipient: ME }), deadline]);
      const head = [...setup, ...approvals];
      const c = await simulate([...head, ...balances, mint({ amount0Max: plan.max0 / 2n, amount1Max: plan.max1 / 2n }), mint(), run(POSM, "getPositionLiquidity", [id]), ...balances, withdraw, ...balances], blockNumber);
      const n = head.length;
      const stuck = head.findIndex((x, i) => c[i].status !== "success");
      if (stuck >= 0 || c[n + 3].status !== "success" || c[n + 7].status !== "success") {
        return report(`${label}, ${name}`, false, stuck >= 0 ? `step ${stuck + 1} failed` : c[n + 3].status !== "success" ? `adding failed: ${String(c[n + 3].data).slice(0, 10)}` : "withdrawing failed");
      }
      const bal = (i) => [BigInt(c[i].data), BigInt(c[i + 1].data)];
      const [before, mid, end] = [bal(n), bal(n + 5), bal(n + 8)];
      const spent = [before[0] - mid[0], before[1] - mid[1]];
      const value = worth(...spent);
      const good = {
        liquidity: BigInt(c[n + 4].data) === plan.liquidity,
        maximum: spent[0] <= plan.cash.max && spent[1] <= plan.stock.max,
        // At most a hair more than needed was taken: the extra 1% that was sent along came back.
        "unused part returned": Number(spent[0]) <= Number(plan.cash.need) * 1.0005 + 1000,
        size: Math.abs(value / budget - 1) < 0.005,
        back: worth(end[0] - mid[0], end[1] - mid[1]) / value > 0.999,
        "low maximum refused": c[n + 2].status !== "success",
      };
      const wrong = Object.keys(good).filter((k) => !good[k]);
      report(`${label}, ${name}`, !wrong.length, `${wrong.length ? `wrong: ${wrong.join(", ")} · ` : ""}put in ${Number(formatUnits(spent[0], dec)).toFixed(4)} ${cash} + ${Number(formatUnits(spent[1], tk.decimals)).toFixed(6)} ${tk.symbol} = ${value.toFixed(4)} ${cash}, gas ${c[n + 3].gasUsed}`);
    })
  );
}

for (const tk of list.tokens.filter((t) => t.ethPools.length)) {
  console.log(`\n${tk.symbol}`);
  try {
    const stock = await buy(tk.ethPools, tk.address, parseEther("2"));
    for (const p of tk.ethPools.slice(0, 2)) await testPool(`${tk.symbol} with HYPE ${p.fee / 10000}%`, keyOf(p), tk, [stock], 0.5);
  } catch (e) {
    report(`${tk.symbol}: test could not run`, false, String(e?.shortMessage || e?.message || e).split("\n")[0]);
  }
}

// USDC pairs: Elysium has no usable one yet (2026-12-24), so the simulation opens one at about today's price first.
console.log("\nUSDC pair (made inside the simulation)");
try {
  const [hub, stock] = await Promise.all([list.ethUsdgPools[0], nvda.ethPools[0]].map((p) => client.readContract({ address: STATE_VIEW, abi, functionName: "getSlot0", args: [p.id] })));
  const usdcPerStock = 1.0001 ** hub[1] / 1.0001 ** stock[1]; // raw units
  const key = { ...pairOf(USDC, nvda.address), fee: 500, tickSpacing: 10, hooks: HYPE };
  const price = lc(key.currency0) === lc(USDC) ? 1 / usdcPerStock : usdcPerStock;
  const setup = [await buy(nvda.ethPools, nvda.address, parseEther("2")), await buy(list.ethUsdgPools, USDC, parseEther("2")), run(POSM, "initializePool", [key, BigInt(Math.round(Math.sqrt(price) * 2 ** 96))])];
  await testPool("wNVDAx with USDC 0.05%", key, nvda, setup, 20);
} catch (e) {
  report("USDC pair: test could not run", false, String(e?.shortMessage || e?.message || e).split("\n")[0]);
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll Elysium Tail checks passed.");
process.exit(failed ? 1 : 0);
