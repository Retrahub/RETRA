// RETRA: end-to-end test of Tail (copying a callout's position inside RETRA), without real money.
// Uses the app's own code (app/tail-math.js, app/lp-tx.js, app/swap-tx.js).
//   1. Rules: which pools may be tailed. Fake tokens, unknown hooks and high fees must be refused.
//   2. "Max": a wallet with only USDG must be able to buy the missing stock and still have enough.
//   3. Transactions, run with eth_simulateV1 on Robinhood Chain mainnet state. A made-up address gets test ETH inside
//      the simulation only. For RETRA's own pool and a normal pool of each stock, and four kinds of range (full,
//      ±10%, entirely above and entirely below the price): approve the exact amount, allow the PositionManager, add
//      the liquidity, withdraw. The position must get the planned liquidity, take no more than the shown maximum, be
//      worth the chosen size, and come back out. A maximum that is too low must be refused.
// Exit code 0 = all passed, 1 = something failed. Runs weekly and on changes (.github/workflows/swap-tests.yml).
// Usage: node tools/tail-sim.mjs [SYMBOL ...]     (default: AAPL NVDA TSLA)
// Uses viem from api/node_modules (run `npm install` in api/ first). Reads only public chain data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viemUrl = pathToFileURL(path.join(root, "api/node_modules/viem/_esm/index.js")).href;
const { createPublicClient, decodeFunctionResult, defineChain, encodeAbiParameters, encodeFunctionData, fallback, formatUnits, http, parseAbi, parseAbiParameters, parseEther, parseUnits } = await import(viemUrl);

// The app's modules, copied next to each other with the CDN import pointed at the local viem.
const dir = mkdtempSync(path.join(tmpdir(), "retra-tail-sim-"));
for (const f of ["swap-tx", "lp-tx", "tail-math"]) {
  const src = readFileSync(path.join(root, `app/${f}.js`), "utf8");
  writeFileSync(path.join(dir, `${f}.mjs`), src.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/viem@[^"]+\/\+esm/, viemUrl).replace(/"\.\/([a-z-]+)\.js\?v=\d+"/g, '"./$1.mjs"'));
}
const load = (f) => import(pathToFileURL(path.join(dir, `${f}.mjs`)).href);
const [tx, lp, tail] = [await load("swap-tx"), await load("lp-tx"), await load("tail-math")];
rmSync(dir, { recursive: true, force: true });

const POSM = "0x58daec3116aae6d93017baaea7749052e8a04fa7";
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const RPCS = ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"];
const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } }, contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } } });
const client = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u, { timeout: 60000, retryCount: 2 }))) });
const pools = JSON.parse(readFileSync(path.join(root, "app/pools.json"), "utf8"));
const cfg = JSON.parse(readFileSync(path.join(root, "app/retra-pools.json"), "utf8"));
const USDG = pools.usdg.address;
const lists = { usdg: USDG, tokens: pools.tokens, retraPools: cfg.pools };
const ETH = tx.NATIVE;
const ME = "0x000000000000000000000000000000000000bEEF"; // made-up address, funded only inside the simulation
const BUDGET = 20; // USDG
const MAX160 = 2n ** 160n - 1n;

let failed = 0;
const report = (name, ok, note = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? ` · ${note}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(what, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e?.shortMessage || e?.message || e);
      if (i >= 5 || !/429|rate|limit|timeout|timed out|fetch failed|ECONN|socket|HTTP request failed/i.test(msg)) throw e;
      console.log(`  ${what}: ${msg.split("\n")[0].slice(0, 80)}; retrying in ${5 * 2 ** i}s`);
      await sleep(5000 * 2 ** i);
    }
  }
}
const lc = (a) => a.toLowerCase();
const keyOf = (p) => ({ currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks });
const enc = (types, values) => encodeAbiParameters(parseAbiParameters(types.join(",")), values);

/* ---------- 1. rules ---------- */
console.log("Rules");
const retraAapl = keyOf(cfg.pools.find((p) => p.symbol === "AAPL"));
const normalAapl = keyOf(pools.tokens.find((t) => t.symbol === "AAPL").pools[0]);
const FAKE = "0x00000000000000000000000000000000000fa4e0";
const rule = (name, key, want) => {
  const r = tail.tailPool(key, lists);
  report(name, (r.ok ? "ok" : r.why) === want, r.ok ? `allowed, ${r.stock.symbol}` : `refused: ${r.why}`);
};
rule("RETRA's own AAPL pool", retraAapl, "ok");
rule("normal AAPL/USDG pool without a hook", normalAapl, "ok");
rule("addresses in lower case", { ...normalAapl, currency0: lc(normalAapl.currency0), currency1: lc(normalAapl.currency1) }, "ok");
rule("unknown token against USDG", { ...normalAapl, currency0: FAKE, currency1: USDG }, "token");
rule("AAPL against ETH", { ...normalAapl, currency0: ETH, currency1: retraAapl.currency1 }, "pair");
rule("USDG against ETH, no stock token", { ...normalAapl, currency0: ETH, currency1: USDG }, "pair");
rule("unknown hook", { ...normalAapl, hooks: FAKE }, "hook");
rule("RETRA's hook with another tick spacing", { ...retraAapl, tickSpacing: 60 }, "hook");
rule("5% fee", { ...normalAapl, fee: 50000 }, "fee");
rule("dynamic fee without a hook", { ...normalAapl, fee: 0x800000 }, "fee");

/* ---------- chain helpers ---------- */
const quoterAbi = parseAbi(["function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)"]);
const svAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
const posmAbi = parseAbi(["function modifyLiquidities(bytes unlockData, uint256 deadline) payable", "function nextTokenId() view returns (uint256)", "function getPositionLiquidity(uint256 tokenId) view returns (uint128)"]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"]);

async function bestIn(list, tokenIn, amount) {
  const res = await retry("quote", () =>
    client.multicall({ allowFailure: true, contracts: list.map((p) => ({ address: pools.quoter, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ poolKey: keyOf(p), zeroForOne: lc(p.currency0) === lc(tokenIn), exactAmount: amount, hookData: "0x" }] })) })
  );
  const ok = list.map((p, i) => ({ pool: p, out: res[i].status === "success" ? res[i].result[0] : 0n })).filter((x) => x.out > 0n);
  return ok.sort((a, b) => (b.out > a.out ? 1 : -1))[0] || null;
}
const call = (to, data, value = 0n) => ({ account: ME, to, data, value });
const simulate = async (calls, blockNumber) => {
  await sleep(300);
  const [b] = await retry("simulate", () => client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("2") }], calls }], validation: false, ...(blockNumber ? { blockNumber } : {}) }));
  return b.calls;
};
const read = (address, abi, functionName, args = []) => call(address, encodeFunctionData({ abi, functionName, args }));

/* ---------- 2 and 3, per pool ---------- */
const eth = parseEther("0.3");
const toUsdg = await bestIn(pools.ethUsdgPools, ETH, eth);

async function testPool(label, pool, poolId, tk) {
  const may = tail.tailPool(keyOf(pool), lists);
  if (!may.ok) return report(`${label}: allowed`, false, may.why);
  const u0 = may.cashIs0;
  const now = Math.floor(Date.now() / 1000);
  const deadline = BigInt(now + 1800);
  const spend = parseUnits("75", 6);
  const toStock = await bestIn(tk.pools, USDG, spend);
  if (!toStock) return console.log(`SKIP  ${label} · no normal pool quotes ${tk.symbol}`);
  const setup = [
    call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toUsdg.pool, amountIn: eth }], tokenIn: ETH, tokenOut: USDG, amountOutMinimum: tx.minOut(toUsdg.out, 100), deadline }), eth),
    call(USDG, tx.erc20ApproveCalldata(spend)),
    call(tx.PERMIT2, tx.permit2ApproveCalldata(USDG, spend, now + 3600)),
    call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toStock.pool, amountIn: spend }], tokenIn: USDG, tokenOut: tk.address, amountOutMinimum: tx.minOut(toStock.out, 100), deadline })),
  ];
  // The price after the purchase: the plan is made at this price, as the app does right before the last signature.
  const first = await simulate([...setup, read(STATE_VIEW, svAbi, "getSlot0", [poolId])]);
  const bad = first.findIndex((c) => c.status !== "success");
  if (bad >= 0) return report(`${label}: setup step ${bad + 1}`, false);
  const [sqrtP, tickNow] = decodeFunctionResult({ abi: svAbi, functionName: "getSlot0", data: first[setup.length].data });
  const tick = Number(tickNow);
  const s = pool.tickSpacing;
  const snap = (t) => Math.round(t / s) * s;
  const edge = Math.floor(887272 / s) * s;
  const ranges = {
    "full range": [-edge, edge],
    "±10%": [snap(tick - 953), snap(tick + 953)],
    "above the price": [snap(tick) + 2 * s, snap(tick) + 12 * s],
    "below the price": [snap(tick) - 12 * s, snap(tick) - 2 * s],
  };
  const worth = (usdg, stock) => Number(usdg + tail.stockToCash({ sqrtPriceX96: sqrtP, cashIs0: u0, amount: stock })) / 1e6;

  for (const [name, [tickLower, tickUpper]] of Object.entries(ranges)) {
    const at = { sqrtPriceX96: sqrtP, cashIs0: u0, tickLower, tickUpper };
    const plan = tail.tailPlan({ ...at, budget: parseUnits(String(BUDGET), 6) });
    if (!plan) {
      report(`${label}, ${name}`, false, "no plan");
      continue;
    }

    // "Max" for a wallet that holds 50 USDG and no stock token.
    const most = tail.mostBudget({ plan, budget: BUDGET, cashBalance: 50_000_000n, stockBalance: 0n, sqrtPriceX96: sqrtP, cashIs0: u0 });
    const big = tail.tailPlan({ ...at, budget: parseUnits(most.toFixed(2), 6) });
    const cost = Number(big.cash.max) / 1e6 + worth(0n, big.stock.max) * 1.005 * 1.03;
    report(`${label}, ${name}: Max with 50 USDG`, cost <= 50 && cost > 47, `${most} USDG, costs up to ${cost.toFixed(2)}`);

    const mint = (over = {}) => call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [lp.mintUnlockData(enc, { key: keyOf(pool), liquidity: plan.liquidity, amount0Max: plan.max0, amount1Max: plan.max1, owner: ME, tickLower, tickUpper, ...over }), deadline] }));
    const approvals = [
      [USDG, plan.cash.max],
      [tk.address, plan.stock.max],
    ]
      .filter(([, max]) => max > 0n)
      .flatMap(([token, max]) => [
        call(token, encodeFunctionData({ abi: erc20, functionName: "approve", args: [tx.PERMIT2, max] })),
        call(tx.PERMIT2, encodeFunctionData({ abi: tx.permit2Abi, functionName: "approve", args: [token, POSM, max, now + 1800] })),
      ]);
    const balances = [read(USDG, erc20, "balanceOf", [ME]), read(tk.address, erc20, "balanceOf", [ME])];
    // The position's number and the simulation must come from the same block: otherwise a position somebody else opens in
    // between takes this number, and the withdrawal is tried on theirs.
    const blockNumber = await retry("block", () => client.getBlockNumber({ cacheTime: 0 }));
    const id = await retry("read", () => client.readContract({ address: POSM, abi: posmAbi, functionName: "nextTokenId", blockNumber }));
    const withdraw = call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [lp.withdrawUnlockData(enc, { key: keyOf(pool), tokenId: id, liquidity: plan.liquidity, amount0Min: 0n, amount1Min: 0n, recipient: ME }), deadline] }));
    const half = { amount0Max: plan.max0 / 2n, amount1Max: plan.max1 / 2n };
    const head = [...setup, ...approvals];
    const c = await simulate([...head, ...balances, mint(half), mint(), read(POSM, posmAbi, "getPositionLiquidity", [id]), ...balances, withdraw, ...balances], blockNumber);
    const n = head.length;
    const stuck = head.findIndex((x, i) => c[i].status !== "success");
    if (stuck >= 0 || c[n + 3].status !== "success" || c[n + 7].status !== "success") {
      report(`${label}, ${name}`, false, stuck >= 0 ? `step ${stuck + 1} failed` : c[n + 3].status !== "success" ? `adding failed: ${String(c[n + 3].data).slice(0, 10)}` : "withdrawing failed");
      continue;
    }
    const bal = (i) => [BigInt(c[i].data), BigInt(c[i + 1].data)];
    const [before, mid, end] = [bal(n), bal(n + 5), bal(n + 8)];
    const spent = [before[0] - mid[0], before[1] - mid[1]];
    const back = [end[0] - mid[0], end[1] - mid[1]];
    const value = worth(...spent);
    const good = {
      liquidity: BigInt(c[n + 4].data) === plan.liquidity,
      maximum: spent[0] <= plan.cash.max && spent[1] <= plan.stock.max,
      size: Math.abs(value / BUDGET - 1) < 0.005,
      back: worth(...back) / value > 0.999,
      "low maximum refused": c[n + 2].status !== "success",
    };
    const wrong = Object.keys(good).filter((k) => !good[k]);
    report(`${label}, ${name}`, !wrong.length, `${wrong.length ? `wrong: ${wrong.join(", ")} · ` : ""}put in ${Number(formatUnits(spent[0], 6)).toFixed(4)} USDG + ${Number(formatUnits(spent[1], tk.decimals)).toFixed(6)} ${tk.symbol} = ${value.toFixed(3)} USDG, gas ${c[n + 3].gasUsed}`);
  }
}

const symbols = process.argv.slice(2).length ? process.argv.slice(2) : ["AAPL", "NVDA", "TSLA"];
for (const sym of symbols) {
  console.log(`\n${sym}`);
  const tk = pools.tokens.find((t) => t.symbol === sym);
  const own = cfg.pools.find((p) => p.symbol === sym);
  try {
    if (own) await testPool(`${sym} RETRA pool`, own, own.poolId, tk);
    for (const p of tk.pools.slice(0, 2)) await testPool(`${sym} normal pool ${p.fee / 10000}%`, p, p.id, tk);
  } catch (e) {
    report(`${sym}: test could not run`, false, String(e?.shortMessage || e?.message || e).split("\n")[0]);
  }
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll Tail checks passed.");
process.exit(failed ? 1 : 0);
