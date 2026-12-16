// RETRA: end-to-end swap test, without real money.
// Builds the same transactions as the Swap tab (app/swap-tx.js) and runs them with eth_simulateV1 on
// Robinhood Chain mainnet state: a made-up address gets 2 ETH by state override (nothing is signed and no
// funds move), then in one simulated block it:
//   - swaps ETH → USDG, approves USDG and the stock token through Permit2 (as the app does)
//   - exact input:  USDG → stock (best pool, and split over two pools), ETH → stock (direct and via USDG),
//                   stock → ETH (direct and via USDG), stock → USDG
//   - exact output: "get exactly" a stock amount for USDG and for ETH (direct and via USDG, unused ETH must
//                   come back), an ETH amount for stock (direct and via USDG), a USDG amount for stock
//   - checks that a minimum set too high and a maximum set too low both revert
// Every swap must succeed and pay at least the quoted minimum (or exactly the asked amount).
// Exit code 0 = all passed, 1 = something failed. GitHub Actions runs it weekly
// (.github/workflows/swap-tests.yml) and on changes to the swap code or pool list.
// Usage: node tools/swap-sim.mjs [SYMBOL ...]     (default: AAPL NVDA TSLA)
// Uses viem from api/node_modules (run `npm install` in api/ first). Reads only public chain data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viemUrl = pathToFileURL(path.join(root, "api/node_modules/viem/_esm/index.js")).href;
const { createPublicClient, decodeErrorResult, defineChain, encodeFunctionData, fallback, formatUnits, http, parseAbi, parseEther, parseUnits } = await import(viemUrl);

// Load the app's own transaction builder, with its CDN import pointed at the local viem.
const dir = mkdtempSync(path.join(tmpdir(), "retra-swap-sim-"));
const txFile = path.join(dir, "swap-tx.mjs");
writeFileSync(txFile, readFileSync(path.join(root, "app/swap-tx.js"), "utf8").replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/viem@[^"]+\/\+esm/, viemUrl));
const tx = await import(pathToFileURL(txFile).href);
rmSync(dir, { recursive: true, force: true });

const MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const RPCS = ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"];
const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } }, contracts: { multicall3: { address: MC3 } } });
const client = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u, { timeout: 60000, retryCount: 2 }))) });
const pools = JSON.parse(readFileSync(path.join(root, "app/pools.json"), "utf8"));
const { usdg } = pools;
const ETH = tx.NATIVE;
const ME = "0x000000000000000000000000000000000000bEEF"; // made-up address, funded only inside the simulation
const SLIP = 100; // 1%: quotes are taken before the block, and earlier swaps in it move the prices a little

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(what, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e?.shortMessage || e?.message || e);
      if (i >= 5 || !/429|rate|limit|timeout|timed out|fetch failed|ECONN|socket/i.test(msg)) throw e;
      console.log(`  ${what}: ${msg.slice(0, 80)}; retrying in ${5 * 2 ** i}s`);
      await sleep(5000 * 2 ** i);
    }
  }
}

const key = (p) => ({ currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: p.hooks });
const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function quoteExactOutputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountIn, uint256 gasEstimate)",
]);
const lc = (a) => a.toLowerCase();
// Best pool for an exact input (most out) or an exact output (least in). null when no pool quotes.
async function bestIn(list, tokenIn, amount) {
  if (!list || !list.length) return null;
  const res = await retry("quote", () =>
    client.multicall({ allowFailure: true, contracts: list.map((p) => ({ address: pools.quoter, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ poolKey: key(p), zeroForOne: lc(p.currency0) === lc(tokenIn), exactAmount: amount, hookData: "0x" }] })) })
  );
  const ok = list.map((p, i) => ({ pool: p, out: res[i].status === "success" ? res[i].result[0] : 0n })).filter((x) => x.out > 0n);
  return ok.sort((a, b) => (b.out > a.out ? 1 : b.out < a.out ? -1 : 0))[0] || null;
}
async function bestOut(list, tokenOut, amount) {
  if (!list || !list.length) return null;
  const res = await retry("quote", () =>
    client.multicall({ allowFailure: true, contracts: list.map((p) => ({ address: pools.quoter, abi: quoterAbi, functionName: "quoteExactOutputSingle", args: [{ poolKey: key(p), zeroForOne: lc(p.currency1) === lc(tokenOut), exactAmount: amount, hookData: "0x" }] })) })
  );
  const ok = list.map((p, i) => ({ pool: p, in: res[i].status === "success" ? res[i].result[0] : 0n })).filter((x) => x.in > 0n);
  return ok.sort((a, b) => (a.in > b.in ? 1 : a.in < b.in ? -1 : 0))[0] || null;
}

// Readable revert reason: the router's own error name and arguments when it can be decoded.
const extraErrors = parseAbi(["error NotEnoughLiquidity(bytes32 poolId)", "error InsufficientETH()", "error InsufficientBalance()", "error InsufficientToken()", "error DeltaNotNegative(address currency)"]);
function why(c) {
  const data = c.data && c.data !== "0x" ? c.data : null;
  if (data) {
    for (const abi of [tx.routerAbi, extraErrors]) {
      try {
        const d = decodeErrorResult({ abi, data });
        return `${d.errorName}(${(d.args || []).map(String).join(", ")})`;
      } catch (e) {
        /* try the next list */
      }
    }
    return `revert ${data.slice(0, 10)}`;
  }
  return String(c.error?.shortMessage || c.error?.message || "reverted").replace(/\s+/g, " ").slice(0, 200);
}

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const mcAbi = parseAbi(["function getEthBalance(address) view returns (uint256)"]);
const MAX160 = 2n ** 160n - 1n;

async function testToken(symbol) {
  const tk = pools.tokens.find((t) => t.symbol === symbol);
  if (!tk) return [{ name: `${symbol}: not in pools.json`, ok: false }];
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
  const fmt = (x, d) => Number(formatUnits(x, d)).toLocaleString("en-US", { maximumFractionDigits: 6 });
  const D = { eth: 18, usdg: usdg.decimals, stock: tk.decimals };
  const ADDR = { eth: ETH, usdg: usdg.address, stock: tk.address };
  const NAME = { eth: "ETH", usdg: "USDG", stock: symbol };
  const steps = []; // { name, call, in, out, expectIn, maxIn, minOut, exactOut, mustFail }
  const skipped = [];
  const swap = (s) => steps.push({ ...s, call: { account: ME, to: tx.UNIVERSAL_ROUTER, data: s.data, value: s.value || 0n } });

  // Exact input (same builder as the app: buildRouteCalldata)
  const exactIn = async (name, from, to, amount, route) => {
    let legs, quoted;
    if (route === "split") {
      const list = from === "usdg" ? tk.pools : null;
      const a = amount / 2n;
      const res = await Promise.all(list.slice(0, 2).map((p, i) => bestIn([p], ADDR[from], i === 0 ? a : amount - a)));
      if (list.length < 2 || res.some((r) => !r)) return skipped.push(`${name} (needs two working pools)`);
      legs = [{ pool: res[0].pool, amountIn: a }, { pool: res[1].pool, amountIn: amount - a }];
      quoted = res[0].out + res[1].out;
    } else if (route === "hop") {
      const first = from === "eth" ? pools.ethUsdgPools : tk.pools;
      const second = from === "eth" ? tk.pools : pools.ethUsdgPools;
      const a = await bestIn(first, ADDR[from], amount);
      const b = a && (await bestIn(second, usdg.address, a.out));
      if (!b) return skipped.push(`${name} (no route)`);
      legs = [{ pool: a.pool, amountIn: amount }, { pool: b.pool, tokenIn: usdg.address, amountIn: 0n }];
      quoted = b.out;
    } else {
      const list = from === "eth" && to === "usdg" ? pools.ethUsdgPools : from === "eth" || to === "eth" ? tk.ethPools : tk.pools;
      const a = await bestIn(list, ADDR[from], amount);
      if (!a) return skipped.push(`${name} (no pool)`);
      legs = [{ pool: a.pool, amountIn: amount }];
      quoted = a.out;
    }
    const minimum = tx.minOut(quoted, SLIP);
    const data = tx.buildRouteCalldata({ legs, tokenIn: ADDR[from], tokenOut: ADDR[to], amountOutMinimum: minimum, deadline });
    swap({ name, in: from, out: to, data, value: tx.routeValue({ legs, tokenIn: ADDR[from] }), expectIn: amount, minOut: minimum, quoted });
    return { legs, quoted };
  };

  // Exact output (same builder as the app: buildExactOutCalldata)
  const exactOut = async (name, from, to, amount, route, { tooLowMax = false } = {}) => {
    let legs, quotedIn;
    if (route === "hop") {
      // Runs from the output side: first the pool that delivers `to`, then the one that takes `from`.
      const last = to === "eth" ? pools.ethUsdgPools : tk.pools;
      const first = to === "eth" ? tk.pools : pools.ethUsdgPools;
      const a = await bestOut(last, ADDR[to], amount);
      const b = a && (await bestOut(first, usdg.address, a.in));
      if (!b) return skipped.push(`${name} (no route)`);
      legs = [{ pool: a.pool, tokenIn: usdg.address, amountInMaximum: tx.maxIn(a.in, SLIP) }, { pool: b.pool, tokenIn: ADDR[from] }];
      quotedIn = b.in;
    } else {
      const list = from === "eth" || to === "eth" ? tk.ethPools : tk.pools;
      const a = await bestOut(list, ADDR[to], amount);
      if (!a) return skipped.push(`${name} (no pool)`);
      legs = [{ pool: a.pool, tokenIn: ADDR[from] }];
      quotedIn = a.in;
    }
    const max = tooLowMax ? quotedIn / 2n : tx.maxIn(quotedIn, SLIP);
    const data = tx.buildExactOutCalldata({ legs, tokenIn: ADDR[from], tokenOut: ADDR[to], amountOut: amount, amountInMaximum: max, deadline });
    swap({ name, in: from, out: to, data, value: tx.exactOutValue({ tokenIn: ADDR[from], amountInMaximum: max }), exactOut: amount, maxIn: max, quotedIn, mustFail: tooLowMax });
  };

  // 1. Setup, run before each test in its own simulated block (so one test's price impact never moves
  //    another test's pool): ETH → USDG, then USDG → stock, each followed by the app's two approvals.
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const call = (to, data, value = 0n) => ({ account: ME, to, data, value });
  const toUsdg = await bestIn(pools.ethUsdgPools, ETH, parseEther("0.3"));
  if (!toUsdg) return [{ name: `${symbol}: no USDG/ETH pool quotes`, ok: false }];
  const toStock = await bestIn(tk.pools, usdg.address, parseUnits("100", usdg.decimals));
  if (!toStock) return [{ name: `${symbol}: no USDG/${symbol} pool quotes`, ok: false }];
  const setupUsdg = [
    ["ETH → USDG", call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toUsdg.pool, amountIn: parseEther("0.3") }], tokenIn: ETH, tokenOut: usdg.address, amountOutMinimum: tx.minOut(toUsdg.out, SLIP), deadline }), parseEther("0.3"))],
    ["approve USDG for Permit2", call(usdg.address, tx.erc20ApproveCalldata(MAX160))],
    ["Permit2: allow router for USDG", call(tx.PERMIT2, tx.permit2ApproveCalldata(usdg.address, MAX160, exp))],
  ];
  const setupStock = [
    ...setupUsdg,
    [`USDG → ${symbol}`, call(tx.UNIVERSAL_ROUTER, tx.buildRouteCalldata({ legs: [{ pool: toStock.pool, amountIn: parseUnits("100", usdg.decimals) }], tokenIn: usdg.address, tokenOut: tk.address, amountOutMinimum: tx.minOut(toStock.out, SLIP), deadline }))],
    [`approve ${symbol} for Permit2`, call(tk.address, tx.erc20ApproveCalldata(MAX160))],
    [`Permit2: allow router for ${symbol}`, call(tx.PERMIT2, tx.permit2ApproveCalldata(tk.address, MAX160, exp))],
  ];
  const setupFor = { eth: [], usdg: setupUsdg, stock: setupStock };
  await exactIn("ETH → USDG (exact in)", "eth", "usdg", parseEther("0.3"), "single");

  // 2. Buys, exact input.
  const usdg50 = parseUnits("50", usdg.decimals);
  const single = await exactIn(`USDG → ${symbol} (exact in)`, "usdg", "stock", usdg50, "single");
  await exactIn(`USDG → ${symbol} split over 2 pools`, "usdg", "stock", usdg50, "split");
  const eth002 = parseEther("0.02");
  await exactIn(`ETH → ${symbol} direct (exact in)`, "eth", "stock", eth002, "single");
  await exactIn(`ETH → USDG → ${symbol} (exact in)`, "eth", "stock", eth002, "hop");

  // 3. Buys, exact output: "get exactly" about $20 of the stock.
  const x = single && single.quoted ? single.quoted / 3n : parseUnits("0.05", tk.decimals);
  await exactOut(`USDG → exactly ${fmt(x, tk.decimals)} ${symbol}`, "usdg", "stock", x, "single");
  await exactOut(`ETH → exactly ${fmt(x, tk.decimals)} ${symbol} direct`, "eth", "stock", x, "single");
  await exactOut(`ETH → USDG → exactly ${fmt(x, tk.decimals)} ${symbol}`, "eth", "stock", x, "hop");

  // 4. Sells, exact input: small parts of what the buys above give at least.
  const part = single && single.quoted ? tx.minOut(single.quoted, SLIP) / 5n : parseUnits("0.02", tk.decimals);
  await exactIn(`${symbol} → ETH direct (exact in)`, "stock", "eth", part, "single");
  await exactIn(`${symbol} → USDG → ETH (exact in)`, "stock", "eth", part, "hop");
  await exactIn(`${symbol} → USDG (exact in)`, "stock", "usdg", part, "single");

  // 5. Sells, exact output.
  const eth0005 = parseEther("0.005");
  await exactOut(`${symbol} → exactly 0.005 ETH direct`, "stock", "eth", eth0005, "single");
  await exactOut(`${symbol} → USDG → exactly 0.005 ETH`, "stock", "eth", eth0005, "hop");
  await exactOut(`${symbol} → exactly 10 USDG`, "stock", "usdg", parseUnits("10", usdg.decimals), "single");

  // 6. Protections: these two must revert.
  const tooHigh = await (async () => {
    const a = await bestIn(tk.pools, usdg.address, usdg50);
    if (!a) return null;
    const data = tx.buildRouteCalldata({ legs: [{ pool: a.pool, amountIn: usdg50 }], tokenIn: usdg.address, tokenOut: tk.address, amountOutMinimum: a.out * 2n, deadline });
    return { name: "minimum set too high must revert", in: "usdg", out: "stock", data, mustFail: true };
  })();
  if (tooHigh) swap(tooHigh);
  await exactOut("maximum set too low must revert", "usdg", "stock", x, "single", { tooLowMax: true });

  // Each test: [setup…, balances, the swap, balances] in one simulated block from current chain state.
  const reads = [
    call(MC3, encodeFunctionData({ abi: mcAbi, functionName: "getEthBalance", args: [ME] })),
    call(usdg.address, encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [ME] })),
    call(tk.address, encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [ME] })),
  ];
  const results = [];
  for (const s of steps) {
    const setup = setupFor[s.in] || [];
    const calls = [...setup.map((x) => x[1]), ...reads, s.call, ...reads];
    let block;
    try {
      [block] = await retry("simulate", () =>
        client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("2") }], calls }], validation: false })
      );
    } catch (e) {
      results.push({ name: `${symbol}: ${s.name}`, ok: false, note: `simulation failed: ${String(e?.shortMessage || e?.message || e).split("\n")[0]}` });
      continue;
    }
    await sleep(300);
    const badSetup = setup.findIndex((x, i) => block.calls[i].status !== "success");
    if (badSetup >= 0) {
      results.push({ name: `${symbol}: ${s.name}`, ok: false, note: `setup "${setup[badSetup][0]}" failed: ${why(block.calls[badSetup])}` });
      continue;
    }
    const at = setup.length;
    const bal = (i) => ({ eth: BigInt(block.calls[i].data), usdg: BigInt(block.calls[i + 1].data), stock: BigInt(block.calls[i + 2].data) });
    const before = bal(at);
    const c = block.calls[at + 3];
    const after = bal(at + 4);
    const delta = { eth: after.eth - before.eth, usdg: after.usdg - before.usdg, stock: after.stock - before.stock };
    const err = c.status === "success" ? "" : why(c);
    if (s.mustFail) {
      results.push({ name: `${symbol}: ${s.name}`, ok: c.status !== "success", note: c.status === "success" ? "it went through" : `reverted as it should: ${err}` });
      continue;
    }
    if (c.status !== "success") {
      results.push({ name: `${symbol}: ${s.name}`, ok: false, note: err });
      continue;
    }
    const paid = -delta[s.in];
    const got = delta[s.out];
    let ok;
    let note;
    if (s.exactOut !== undefined) {
      ok = got >= s.exactOut && paid > 0n && paid <= s.maxIn;
      note = `paid ${fmt(paid, D[s.in])} ${NAME[s.in]} (max ${fmt(s.maxIn, D[s.in])}), got ${fmt(got, D[s.out])} ${NAME[s.out]}`;
    } else {
      ok = paid === s.expectIn && got >= s.minOut;
      note = `paid ${fmt(paid, D[s.in])} ${NAME[s.in]}, got ${fmt(got, D[s.out])} ${NAME[s.out]} (min ${fmt(s.minOut, D[s.out])})`;
    }
    results.push({ name: `${symbol}: ${s.name}`, ok, note, gas: c.gasUsed });
  }
  for (const s of skipped) results.push({ name: `${symbol}: ${s}`, ok: true, note: "skipped", skipped: true });
  return results;
}

const symbols = process.argv.slice(2).length ? process.argv.slice(2) : ["AAPL", "NVDA", "TSLA"];
console.log(`RETRA swap test · pools.json from ${pools.generatedAt} · router ${tx.UNIVERSAL_ROUTER}`);
let failed = 0;
for (const sym of symbols) {
  let results;
  try {
    results = await testToken(sym);
  } catch (e) {
    results = [{ name: `${sym}: test could not run`, ok: false, note: String(e?.shortMessage || e?.message || e).split("\n")[0] }];
  }
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.name}${r.note ? ` · ${r.note}` : ""}${r.gas ? ` · gas ${r.gas}` : ""}`);
  }
  await sleep(1000);
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll swap checks passed.");
process.exit(failed ? 1 : 0);
