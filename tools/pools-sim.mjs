// RETRA: end-to-end test of the RETRA Pools (add liquidity, swap through it, withdraw), without real money.
// Builds the same transactions as the Pools tab (app/lp-tx.js) and the Swap tab (app/swap-tx.js) and runs them with
// eth_simulateV1 on Robinhood Chain mainnet state: a made-up address gets 2 ETH by state override (nothing is signed
// and no funds move). For every RETRA pool, two simulated blocks (one buys, one sells), each:
//   - setup: ETH → USDG, USDG → stock in a normal Uniswap pool, Permit2 approvals for the router and the PositionManager
//   - when the pool is (almost) empty and its price is off: set the price to Chainlink's first, with the two small transactions
//     the Pools tab uses (lpTx.syncPlan: a tiny position, then a ~0.10 USDG swap); it must end within 0.3% of Chainlink
//   - add liquidity: ±10% range around the pool price, 50 USDG side, exactly as the Pools tab plans it; the position
//     must get the planned liquidity and use no more than the allowed maximum of each token
//   - one swap of about 5 USDG through the RETRA pool (Universal Router). Whether it may go through is predicted with
//     the formula the Pools tab shows as "Largest swap after this" (lpTx.bandRoom) and the hook's rules: it must pass
//     when there is clear room, and must be refused by the hook when there is clearly none (near the limit: not judged)
//   - withdraw everything: both tokens must come back, worth at least 98% of what went in
// Exit code 0 = all passed, 1 = something failed. GitHub Actions runs it weekly with the swap tests
// (.github/workflows/swap-tests.yml) and on changes to the Pools code or pool list.
// Usage: node tools/pools-sim.mjs [SYMBOL ...]     (default: every pool in app/retra-pools.json)
// Uses viem from api/node_modules (run `npm install` in api/ first). Reads only public chain data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viemUrl = pathToFileURL(path.join(root, "api/node_modules/viem/_esm/index.js")).href;
const { createPublicClient, decodeErrorResult, decodeFunctionResult, defineChain, encodeAbiParameters, encodeFunctionData, fallback, formatUnits, http, parseAbi, parseAbiParameters, parseEther, parseUnits } = await import(viemUrl);

// The app's own builders: swap-tx.js with its CDN import pointed at the local viem; lp-tx.js has no imports.
const dir = mkdtempSync(path.join(tmpdir(), "retra-pools-sim-"));
const txFile = path.join(dir, "swap-tx.mjs");
writeFileSync(txFile, readFileSync(path.join(root, "app/swap-tx.js"), "utf8").replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/viem@[^"]+\/\+esm/, viemUrl));
const tx = await import(pathToFileURL(txFile).href);
rmSync(dir, { recursive: true, force: true });
const lp = await import(pathToFileURL(path.join(root, "app/lp-tx.js")).href);

const MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const POSM = "0x58daec3116aae6d93017baaea7749052e8a04fa7"; // Uniswap v4 PositionManager (app/chain.js)
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const RPCS = ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"];
const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } }, contracts: { multicall3: { address: MC3 } } });
const client = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u, { timeout: 60000, retryCount: 2 }))) });
const pools = JSON.parse(readFileSync(path.join(root, "app/pools.json"), "utf8"));
const cfg = JSON.parse(readFileSync(path.join(root, "app/retra-pools.json"), "utf8"));
const USDG = cfg.usdg;
const ETH = tx.NATIVE;
const ME = "0x000000000000000000000000000000000000bEEF"; // made-up address, funded only inside the simulation
const SLIP = 100; // 1%, as the app
const RANGE = 10; // ±10%, the Pools tab default
const LP_USDG = "50"; // USDG side of the test position
const SWAP_USDG = 5; // size of the test swaps, in USDG
const MAX160 = 2n ** 160n - 1n;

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
const quoterAbi = parseAbi(["function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)"]);
const hookAbi = parseAbi([
  "function rules(uint8 session) view returns ((uint24 fee, uint16 maxDeviationBps, uint64 perSwapCap, uint64 windowCap))",
  "function status(address stock) view returns (uint8 session, bool priceStale, uint24 fee, uint256 oraclePriceX128, uint256 poolPriceX128, uint256 deviationBps)",
  "function paused() view returns (bool)",
]);
const svAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)", "function getLiquidity(bytes32 poolId) view returns (uint128)", "function getTickBitmap(bytes32 poolId, int16 tick) view returns (uint256)", "function getTickLiquidity(bytes32 poolId, int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet)"]);
const posmAbi = parseAbi(["function modifyLiquidities(bytes unlockData, uint256 deadline) payable", "function nextTokenId() view returns (uint256)", "function getPositionLiquidity(uint256 tokenId) view returns (uint128)"]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const errAbi = parseAbi([
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
  "error PriceTooFar(uint256 deviationBps, uint256 maxBps)",
  "error SwapTooLarge(uint256 usdgAmount, uint256 cap)",
  "error SessionCapReached(uint256 used, uint256 cap)",
  "error IsPaused()",
  "error NotApproved(address caller)",
  "error MaximumAmountExceeded(uint128 maximumAmount, uint128 amountRequested)",
  "error V4TooLittleReceived(uint256 minAmountOutReceived, uint256 amountReceived)",
]);

// Readable revert reason; a hook error inside Uniswap's WrappedError is unwrapped. Returns { name, text }.
function why(c) {
  const data = c.data && c.data !== "0x" ? c.data : null;
  if (!data) return { name: "", text: String(c.error?.shortMessage || c.error?.message || "reverted").replace(/\s+/g, " ").slice(0, 160) };
  for (const abi of [errAbi, tx.routerAbi]) {
    try {
      const d = decodeErrorResult({ abi, data });
      if (d.errorName === "WrappedError") {
        try {
          const inner = decodeErrorResult({ abi: errAbi, data: d.args[2] });
          return { name: inner.errorName, text: `hook: ${inner.errorName}(${(inner.args || []).map(String).join(", ")})` };
        } catch (e) {
          return { name: "WrappedError", text: `WrappedError from ${d.args[0]} (${String(d.args[2]).slice(0, 10)})` };
        }
      }
      return { name: d.errorName, text: `${d.errorName}(${(d.args || []).map(String).join(", ")})` };
    } catch (e) {
      /* next list */
    }
  }
  return { name: "", text: `revert ${data.slice(0, 10)}` };
}

async function bestIn(list, tokenIn, amount) {
  if (!list || !list.length) return null;
  const res = await retry("quote", () =>
    client.multicall({ allowFailure: true, contracts: list.map((p) => ({ address: pools.quoter, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ poolKey: keyOf(p), zeroForOne: lc(p.currency0) === lc(tokenIn), exactAmount: amount, hookData: "0x" }] })) })
  );
  const ok = list.map((p, i) => ({ pool: p, out: res[i].status === "success" ? res[i].result[0] : 0n })).filter((x) => x.out > 0n);
  return ok.sort((a, b) => (b.out > a.out ? 1 : b.out < a.out ? -1 : 0))[0] || null;
}

async function testPool(rp, shared) {
  const sym = rp.symbol;
  const out = [];
  const add = (name, ok, note, extra = {}) => out.push({ name: `${sym}: ${name}`, ok, note, ...extra });
  const tk = pools.tokens.find((t) => t.symbol === sym);
  if (!tk) return [{ name: `${sym}: not in pools.json`, ok: false }];
  const u0 = lc(rp.currency0) === lc(USDG);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const call = (to, data, value = 0n) => ({ account: ME, to, data, value });
  const fmt = (x, d) => Number(formatUnits(x, d)).toLocaleString("en-US", { maximumFractionDigits: 6 });

  // Live state: price, liquidity, the hook's view of this pool and its rules now.
  const [slot, poolL, st] = await retry("read", () =>
    client.multicall({
      allowFailure: false,
      contracts: [
        { address: STATE_VIEW, abi: svAbi, functionName: "getSlot0", args: [rp.poolId] },
        { address: STATE_VIEW, abi: svAbi, functionName: "getLiquidity", args: [rp.poolId] },
        { address: cfg.hook, abi: hookAbi, functionName: "status", args: [rp.token] },
      ],
    })
  );
  let [sqrtP, tick] = slot;
  let activeL = poolL;
  const rule = shared.rules[Number(st[0])];

  // Expected outcome of a ~5 USDG swap each way, from the same formula the Pools tab shows.
  const expect = (dir) => {
    if (shared.paused) return { want: "fail", because: "hook paused", errors: ["IsPaused"] };
    const cap = Number(rule.perSwapCap) / 1e6;
    if (cap > 0 && SWAP_USDG > cap * 1.05) return { want: "fail", because: `over the ${cap} USDG per-swap cap`, errors: ["SwapTooLarge"] };
    if (st[1] || !(st[3] > 0n) || !Number(rule.maxDeviationBps)) return { want: "pass", because: "no price band now" };
    const room = lp.bandRoom({ sqrtPriceX96: sqrtP, liquidity: activeL + liquidity, usdgIs0: u0, oracleX128: st[3], maxDeviationBps: rule.maxDeviationBps, ...rng })[dir] / 1e6;
    const r = `room ≈ ${room.toFixed(2)} USDG`;
    if (room >= SWAP_USDG * 1.15) return { want: "pass", because: r };
    if (room <= SWAP_USDG * 0.85) return { want: "fail", because: r, errors: ["PriceTooFar"] };
    return { want: "either", because: `${r}, too close to judge` };
  };

  // Setup: USDG and stock in the wallet, approvals as the app makes them.
  const toUsdg = shared.toUsdg;
  const buyUsdg = parseUnits("75", 6);
  const toStock = await bestIn(tk.pools, USDG, buyUsdg);
  if (!toStock) return [{ name: `${sym}: no normal ${sym}/USDG pool quotes, so the test can't get ${sym}`, ok: true, note: "skipped", skipped: true }];
  const setup = [
    ["ETH → USDG", call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toUsdg.pool, amountIn: shared.eth }], tokenIn: ETH, tokenOut: USDG, amountOutMinimum: tx.minOut(toUsdg.out, SLIP), deadline }), shared.eth)],
    ["approve USDG for Permit2", call(USDG, tx.erc20ApproveCalldata(MAX160))],
    ["Permit2: USDG for the router", call(tx.PERMIT2, tx.permit2ApproveCalldata(USDG, MAX160, exp))],
    [`USDG → ${sym} (normal pool)`, call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toStock.pool, amountIn: buyUsdg }], tokenIn: USDG, tokenOut: rp.token, amountOutMinimum: tx.minOut(toStock.out, SLIP), deadline }))],
    [`approve ${sym} for Permit2`, call(rp.token, tx.erc20ApproveCalldata(MAX160))],
    [`Permit2: ${sym} for the router`, call(tx.PERMIT2, tx.permit2ApproveCalldata(rp.token, MAX160, exp))],
    ["Permit2: USDG for the PositionManager", call(tx.PERMIT2, encodeFunctionData({ abi: tx.permit2Abi, functionName: "approve", args: [USDG, POSM, MAX160, exp] }))],
    [`Permit2: ${sym} for the PositionManager`, call(tx.PERMIT2, encodeFunctionData({ abi: tx.permit2Abi, functionName: "approve", args: [rp.token, POSM, MAX160, exp] }))],
  ];
  // An (almost) empty pool with an old price: set the price first, exactly as the Pools tab does, and plan at the new price.
  let sync = null;
  if (!shared.paused && !st[1] && st[3] > 0n) {
    const words = lp.syncWords({ tick, oracleX128: st[3], spacing: rp.tickSpacing });
    const sv = (functionName, x) => ({ address: STATE_VIEW, abi: svAbi, functionName, args: [rp.poolId, x] });
    const maps = await retry("read", () => client.multicall({ allowFailure: false, contracts: words.map((w) => sv("getTickBitmap", w)) }));
    const found = words.flatMap((w, i) => lp.ticksInWord(w, maps[i], rp.tickSpacing));
    const liq = found.length ? await retry("read", () => client.multicall({ allowFailure: false, contracts: found.map((x) => sv("getTickLiquidity", x)) })) : [];
    const nets = found.map((x, i) => ({ tick: x, net: liq[i][1] }));
    sync = lp.syncPlan({ sqrtPriceX96: sqrtP, tick, liquidity: poolL, nets, oracleX128: st[3], usdgIs0: u0, spacing: rp.tickSpacing, feePips: st[2] });
    if (sync && sync.tooDeep) sync = null; // real liquidity: its price is for traders to correct
  }
  if (sync) {
    const [tokenIn, tokenOut] = sync.zeroForOne ? [rp.currency0, rp.currency1] : [rp.currency1, rp.currency0];
    const steps = [
      ...(sync.ready ? [] : [["set the price, part 1 (tiny position)", call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [lp.mintUnlockData(enc, { key: keyOf(rp), liquidity: sync.liquidity, amount0Max: sync.amount0Max, amount1Max: sync.amount1Max, owner: ME, ...sync.ticks }), deadline] }))]]),
      ["set the price, part 2 (small swap)", call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: rp, amountIn: sync.swapIn }], tokenIn, tokenOut, amountOutMinimum: sync.swapMin, deadline }))],
    ];
    const look = [
      call(STATE_VIEW, encodeFunctionData({ abi: svAbi, functionName: "getSlot0", args: [rp.poolId] })),
      call(STATE_VIEW, encodeFunctionData({ abi: svAbi, functionName: "getLiquidity", args: [rp.poolId] })),
      call(cfg.hook, encodeFunctionData({ abi: hookAbi, functionName: "status", args: [rp.token] })),
    ];
    const all = [...setup, ...steps];
    const [b] = await retry("simulate", () => client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("2") }], calls: [...all.map((x) => x[1]), ...look] }], validation: false }));
    const bad = all.findIndex((x, i) => b.calls[i].status !== "success");
    if (bad >= 0) {
      const normalPool = bad === 3;
      add(`set the price: "${all[bad][0]}"`, normalPool, `failed: ${why(b.calls[bad]).text}${normalPool ? " (outside RETRA)" : ""}`, normalPool ? { skipped: true } : {});
      return out;
    }
    const at = all.length;
    [sqrtP, tick] = decodeFunctionResult({ abi: svAbi, functionName: "getSlot0", data: b.calls[at].data });
    activeL = decodeFunctionResult({ abi: svAbi, functionName: "getLiquidity", data: b.calls[at + 1].data });
    const after = decodeFunctionResult({ abi: hookAbi, functionName: "status", data: b.calls[at + 2].data })[5];
    add("set the pool's price to Chainlink's", after <= 30n && activeL > 0n, `${(Number(st[5]) / 100).toFixed(2)}% off → ${(Number(after) / 100).toFixed(2)}% off, swap of ${fmt(sync.swapIn, sync.zeroForOne === u0 ? 6 : rp.decimals)} ${sync.zeroForOne === u0 ? "USDG" : sym}${poolL > 0n ? ", pool already had a little liquidity" : ""}`, { gas: steps.reduce((sum, x, i) => sum + b.calls[setup.length + i].gasUsed, 0n) });
    setup.push(...steps);
  }

  // The Pools tab's plan for a ±10% position with 50 USDG (app/pools.js plan()).
  const ticks = lp.rangeTicks({ tick, pct: RANGE, spacing: rp.tickSpacing });
  const rng = { sqrtLower: lp.sqrtAtTick(ticks.tickLower), sqrtUpper: lp.sqrtAtTick(ticks.tickUpper) };
  const usdgIn = parseUnits(LP_USDG, 6);
  const liquidity = lp.liquidityForUsdg({ sqrtPriceX96: sqrtP, usdgIs0: u0, usdgAmount: usdgIn, ...rng });
  const need = lp.amountsForLiquidity({ sqrtPriceX96: sqrtP, liquidity, ...rng });
  const max0 = lp.withSlippage(need.amount0, SLIP, true);
  const max1 = lp.withSlippage(need.amount1, SLIP, true);
  const maxU = u0 ? max0 : max1;
  const maxS = u0 ? max1 : max0;
  const needS = u0 ? need.amount1 : need.amount0;
  const price = lp.usdgPerStock({ sqrtPriceX96: sqrtP, usdgIs0: u0, stockDecimals: rp.decimals }); // USDG per stock

  const mint = call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [lp.mintUnlockData(enc, { key: keyOf(rp), liquidity, amount0Max: max0, amount1Max: max1, owner: ME, ...ticks }), deadline] }));
  const swapUsdg = parseUnits(String(SWAP_USDG), 6);
  const swapStock = (needS * swapUsdg) / usdgIn; // about 5 USDG worth of stock at the pool price
  const swaps = {
    buy: call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: rp, amountIn: swapUsdg }], tokenIn: USDG, tokenOut: rp.token, amountOutMinimum: 1n, deadline })),
    sell: call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: rp, amountIn: swapStock }], tokenIn: rp.token, tokenOut: USDG, amountOutMinimum: 1n, deadline })),
  };
  const reads = [call(USDG, encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [ME] })), call(rp.token, encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [ME] }))];
  const bal = (b, i) => ({ u: BigInt(b.calls[i].data), s: BigInt(b.calls[i + 1].data) });
  const value = (x) => Number(formatUnits(x.u, 6)) + Number(formatUnits(x.s, rp.decimals)) * price;

  let mintReported = false;
  for (const dir of ["buy", "sell"]) {
    const ex = expect(dir);
    // The position id is the PositionManager's next id, read inside the block; if someone minted in between, retry.
    let id = await retry("read", () => client.readContract({ address: POSM, abi: posmAbi, functionName: "nextTokenId" }));
    if (sync && !sync.ready) id += 1n; // the tiny position takes the first one
    let block;
    let at;
    for (let attempt = 0; attempt < 3; attempt++) {
      const withdraw = call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "modifyLiquidities", args: [lp.withdrawUnlockData(enc, { key: keyOf(rp), tokenId: id, liquidity, amount0Min: 0n, amount1Min: 0n, recipient: ME }), deadline] }));
      const calls = [...setup.map((x) => x[1])];
      at = { idRead: calls.length };
      calls.push(call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "nextTokenId" })));
      at.b0 = calls.length; calls.push(...reads);
      at.mint = calls.length; calls.push(mint);
      at.posL = calls.length; calls.push(call(POSM, encodeFunctionData({ abi: posmAbi, functionName: "getPositionLiquidity", args: [id] })));
      at.b1 = calls.length; calls.push(...reads);
      at.swap = calls.length; calls.push(swaps[dir]);
      at.b2 = calls.length; calls.push(...reads);
      at.withdraw = calls.length; calls.push(withdraw);
      at.b3 = calls.length; calls.push(...reads);
      try {
        [block] = await retry("simulate", () => client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("2") }], calls }], validation: false }));
      } catch (e) {
        add(`${dir} test`, false, `simulation failed: ${String(e?.shortMessage || e?.message || e).split("\n")[0]}`);
        block = null;
        break;
      }
      const realId = block.calls[at.idRead].status === "success" ? BigInt(block.calls[at.idRead].data) : id;
      if (realId === id) break;
      id = realId;
      block = null;
    }
    if (!block) {
      if (!out.some((r) => r.name.endsWith(`${dir} test`))) add(`${dir} test`, false, "the position id kept changing (other mints on the chain); try again");
      continue;
    }
    await sleep(300);

    const badSetup = setup.findIndex((x, i) => block.calls[i].status !== "success");
    if (badSetup >= 0) {
      const normalPool = badSetup === 3;
      add(`${dir} test setup`, normalPool, `"${setup[badSetup][0]}" failed: ${why(block.calls[badSetup]).text}${normalPool ? " (outside RETRA)" : ""}`, normalPool ? { skipped: true } : {});
      continue;
    }
    // Add liquidity.
    const m = block.calls[at.mint];
    const b0 = bal(block, at.b0);
    const b1 = bal(block, at.b1);
    if (m.status !== "success") {
      add(`add ±${RANGE}% liquidity (${dir} test)`, false, why(m).text);
      continue;
    }
    const spentU = b0.u - b1.u;
    const spentS = b0.s - b1.s;
    const posL = BigInt(block.calls[at.posL].data);
    if (!mintReported) {
      const okMint = posL === liquidity && spentU > 0n && spentU <= maxU && spentS > 0n && spentS <= maxS;
      add(`add ±${RANGE}% liquidity, ${LP_USDG} USDG side`, okMint, `put in ${fmt(spentU, 6)} USDG (max ${fmt(maxU, 6)}) + ${fmt(spentS, rp.decimals)} ${sym} (max ${fmt(maxS, rp.decimals)}), position liquidity ${posL === liquidity ? "as planned" : `${posL} ≠ planned ${liquidity}`}`, { gas: m.gasUsed });
      mintReported = true;
    }
    // Swap through the RETRA pool.
    const s = block.calls[at.swap];
    const b2 = bal(block, at.b2);
    const label = dir === "buy" ? `buy ${sym} with ${SWAP_USDG} USDG in the RETRA pool` : `sell ~${SWAP_USDG} USDG of ${sym} in the RETRA pool`;
    if (s.status === "success") {
      const got = dir === "buy" ? `got ${fmt(b2.s - b1.s, rp.decimals)} ${sym}` : `got ${fmt(b2.u - b1.u, 6)} USDG`;
      add(label, ex.want !== "fail", `went through (${got}); expected ${ex.want} · ${ex.because}`, { gas: s.gasUsed });
    } else {
      const w = why(s);
      const okFail = ex.want === "either" || (ex.want === "fail" && (!ex.errors || ex.errors.includes(w.name)));
      add(label, okFail, `refused: ${w.text}; expected ${ex.want} · ${ex.because}`);
    }
    // Withdraw.
    const wd = block.calls[at.withdraw];
    const b3 = bal(block, at.b3);
    if (wd.status !== "success") {
      add(`withdraw all (${dir} test)`, false, why(wd).text);
      continue;
    }
    const back = { u: b3.u - b2.u, s: b3.s - b2.s };
    const ratio = value(back) / value({ u: spentU, s: spentS });
    add(`withdraw all (${dir} test)`, back.u >= 0n && back.s >= 0n && back.u + back.s > 0n && ratio >= 0.98, `got back ${fmt(back.u, 6)} USDG + ${fmt(back.s, rp.decimals)} ${sym}, ${(ratio * 100).toFixed(2)}% of the value put in`, { gas: wd.gasUsed });
  }
  return out;
}

// Shared state: rules per session, pause flag, and the ETH → USDG setup quote.
const [rules, paused] = await retry("read", () =>
  Promise.all([
    client.multicall({ allowFailure: false, contracts: [0, 1, 2, 3, 4].map((i) => ({ address: cfg.hook, abi: hookAbi, functionName: "rules", args: [i] })) }),
    client.readContract({ address: cfg.hook, abi: hookAbi, functionName: "paused" }),
  ])
);
const eth = parseEther("0.3");
const toUsdg = await bestIn(pools.ethUsdgPools, ETH, eth);
const shared = { rules, paused, eth, toUsdg };
const wanted = process.argv.slice(2).map((s) => s.toUpperCase());
const list = wanted.length ? cfg.pools.filter((p) => wanted.includes(p.symbol)) : cfg.pools;
console.log(`RETRA Pools test · ${list.length} pool(s) · hook ${cfg.hook}${paused ? " (paused)" : ""} · ±${RANGE}% range, ${LP_USDG} USDG side, ${SWAP_USDG} USDG swaps`);
let failed = 0;
if (!toUsdg) {
  console.log("FAIL  no USDG/ETH pool quotes, so no test can get USDG");
  failed++;
} else {
  for (const p of list) {
    let results;
    try {
      results = await testPool(p, shared);
    } catch (e) {
      results = [{ name: `${p.symbol}: test could not run`, ok: false, note: String(e?.shortMessage || e?.message || e).split("\n")[0] }];
    }
    for (const r of results) {
      if (!r.ok) failed++;
      console.log(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.name}${r.note ? ` · ${r.note}` : ""}${r.gas ? ` · gas ${r.gas}` : ""}`);
    }
    await sleep(800);
  }
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll Pools checks passed.");
process.exit(failed ? 1 : 0);
