// RETRA: end-to-end swap test on Elysium, without real money. The Elysium twin of tools/swap-sim.mjs.
// Builds the same transactions as the Swap tab (app/swap-tx.js) and runs them with eth_simulateV1 on Elysium's
// current state: a made-up address gets 20 HYPE by state override, nothing is signed and no funds move.
//   exact input and exact output, buying and selling every token in app/pools-elysium.json with HYPE and with
//   USDC (USDC → HYPE → token), plus a minimum set too high and a maximum set too low, which must both revert.
// Exit code 0 = all passed, 1 = something failed. GitHub Actions runs it weekly (.github/workflows/swap-tests.yml).
// Usage: node tools/swap-sim-elysium.mjs        Uses viem from api/node_modules. Reads only public chain data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viemUrl = pathToFileURL(path.join(root, "api/node_modules/viem/_esm/index.js")).href;
const { createPublicClient, defineChain, encodeFunctionData, fallback, formatUnits, http, parseAbi, parseEther, parseUnits } = await import(viemUrl);
const dir = mkdtempSync(path.join(tmpdir(), "retra-swap-sim-"));
const txFile = path.join(dir, "swap-tx.mjs");
writeFileSync(txFile, readFileSync(path.join(root, "app/swap-tx.js"), "utf8").replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/viem@[^"]+\/\+esm/, viemUrl));
const tx = await import(pathToFileURL(txFile).href);
rmSync(dir, { recursive: true, force: true });

// The router the app uses on Elysium, read from its own settings so the two can't drift apart.
const ROUTER = readFileSync(path.join(root, "app/nets.js"), "utf8").match(/router: "(0x[0-9a-fA-F]{40})"/)[1];
const MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const RPCS = ["https://rpc.elysium.kinetiq.xyz", "https://elysium.drpc.org"];
const chain = defineChain({ id: 99901, name: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } }, contracts: { multicall3: { address: MC3 } } });
const client = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u, { timeout: 30000, retryCount: 2, retryDelay: 1500 }))) });
const list = JSON.parse(readFileSync(path.join(root, "app/pools-elysium.json"), "utf8"));
const USDC = list.usdg.address;
const HYPE = tx.NATIVE;
const ME = "0x000000000000000000000000000000000000bEEF";
const SLIP = 100; // 1%
const lc = (a) => a.toLowerCase();
const abi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function quoteExactOutputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountIn, uint256 gasEstimate)",
  "function balanceOf(address) view returns (uint256)",
  "function getEthBalance(address) view returns (uint256)",
]);
const key = ({ currency0, currency1, fee, tickSpacing, hooks }) => ({ currency0, currency1, fee, tickSpacing, hooks });
async function best(pools, inp, amount, out) {
  const functionName = out ? "quoteExactOutputSingle" : "quoteExactInputSingle";
  const res = await client.multicall({ allowFailure: true, contracts: pools.map((p) => ({ address: list.quoter, abi, functionName, args: [{ poolKey: key(p), zeroForOne: lc(p.currency0) === lc(inp), exactAmount: amount, hookData: "0x" }] })) });
  const ok = pools.map((pool, i) => ({ pool, amount: res[i].status === "success" ? res[i].result[0] : 0n })).filter((x) => x.amount > 0n);
  if (!ok.length) throw new Error("no pool quotes");
  return ok.sort((a, b) => (a.amount === b.amount ? 0 : a.amount > b.amount === !out ? -1 : 1))[0];
}
const call = (to, data, value = 0n) => ({ account: ME, to, data, value });
const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
const exp = Math.floor(Date.now() / 1000) + 3600;
const MAX160 = 2n ** 160n - 1n;
const approve = (token) => [call(token, tx.erc20ApproveCalldata(MAX160)), call(tx.PERMIT2, tx.permit2ApproveCalldata(token, MAX160, exp, ROUTER))];

// One exact-input swap along `route`: [[pools, tokenIn], …], then its output token.
async function exactIn(route, out, amount, min) {
  let x = amount;
  const legs = [];
  for (const [i, [pools, tokenIn]] of route.entries()) {
    const b = await best(pools, tokenIn, x);
    legs.push({ pool: b.pool, tokenIn, amountIn: i ? 0n : amount });
    x = b.amount;
  }
  const inp = route[0][1];
  const minimum = min ? min(x) : tx.minOut(x, SLIP);
  return { inp, out, quoted: x, minimum, spend: amount, c: call(ROUTER, tx.buildRouteCalldata({ legs, tokenIn: inp, tokenOut: out, amountOutMinimum: minimum, deadline }), tx.routeValue({ legs, tokenIn: inp })) };
}
async function exactOut(route, out, amount, max) {
  let x = amount;
  const legs = [];
  for (const [pools, tokenIn] of [...route].reverse()) {
    const b = await best(pools, tokenIn, x, true);
    legs.push({ pool: b.pool, tokenIn, amountInMaximum: tx.maxIn(b.amount, SLIP) });
    x = b.amount;
  }
  const inp = route[0][1];
  const most = max ? max(x) : tx.maxIn(x, SLIP);
  return { inp, out, want: amount, most, c: call(ROUTER, tx.buildExactOutCalldata({ legs, tokenIn: inp, tokenOut: out, amountOut: amount, amountInMaximum: most, deadline }), tx.exactOutValue({ tokenIn: inp, amountInMaximum: most })) };
}

async function testToken(tk) {
  const T = tk.address;
  const hub = list.ethUsdgPools;
  const name = { [HYPE]: "HYPE", [USDC]: "USDC", [T]: tk.symbol };
  const dec = { [HYPE]: 18, [USDC]: 6, [T]: tk.decimals };
  const fmt = (x, a) => `${Number(formatUnits(x, dec[a])).toLocaleString("en-US", { maximumFractionDigits: 6 })} ${name[a]}`;
  // Setup inside the simulation: buy some of each token with HYPE, then the app's two approvals.
  const getUsdc = await exactIn([[hub, HYPE]], USDC, parseEther("2"));
  const getStock = await exactIn([[tk.ethPools, HYPE]], T, parseEther("2"));
  const setup = { [HYPE]: [], [USDC]: [getUsdc.c, ...approve(USDC)], [T]: [getStock.c, ...approve(T)] };
  const part = getStock.minimum / 4n;
  const usdc = parseUnits("40", 6);
  const tests = [
    ["HYPE → token", await exactIn([[tk.ethPools, HYPE]], T, parseEther("0.5"))],
    ["token → HYPE", await exactIn([[tk.ethPools, T]], HYPE, part)],
    ["USDC → HYPE → token", await exactIn([[hub, USDC], [tk.ethPools, HYPE]], T, usdc)],
    ["token → HYPE → USDC", await exactIn([[tk.ethPools, T], [hub, HYPE]], USDC, part)],
    ["HYPE → exact token", await exactOut([[tk.ethPools, HYPE]], T, part)],
    ["token → exact HYPE", await exactOut([[tk.ethPools, T]], HYPE, parseEther("0.3"))],
    ["USDC → HYPE → exact token", await exactOut([[hub, USDC], [tk.ethPools, HYPE]], T, part)],
    ["token → HYPE → exact USDC", await exactOut([[tk.ethPools, T], [hub, HYPE]], USDC, parseUnits("15", 6))],
    ["minimum set too high must revert", { ...(await exactIn([[tk.ethPools, HYPE]], T, parseEther("0.5"), (q) => q * 2n)), mustFail: true }],
    ["maximum set too low must revert", { ...(await exactOut([[tk.ethPools, HYPE]], T, part, (q) => q / 2n)), mustFail: true }],
  ];
  const reads = [call(MC3, encodeFunctionData({ abi, functionName: "getEthBalance", args: [ME] })), ...[USDC, T].map((a) => call(a, encodeFunctionData({ abi, functionName: "balanceOf", args: [ME] })))];
  let bad = 0;
  for (const [label, s] of tests) {
    const before = setup[s.inp];
    const [block] = await client.simulateBlocks({ blocks: [{ stateOverrides: [{ address: ME, balance: parseEther("20") }], calls: [...before, ...reads, s.c, ...reads] }], validation: false });
    const n = before.length;
    const broken = block.calls.slice(0, n).findIndex((c) => c.status !== "success");
    const at = (i) => ({ [HYPE]: BigInt(block.calls[i].data), [USDC]: BigInt(block.calls[i + 1].data), [T]: BigInt(block.calls[i + 2].data) });
    const main = block.calls[n + 3];
    let ok = false;
    let note = "";
    if (broken >= 0) note = `setup step ${broken + 1} failed`;
    else if (s.mustFail) [ok, note] = [main.status !== "success", main.status === "success" ? "it went through" : "reverted as it should"];
    else if (main.status !== "success") note = `reverted ${String(main.data).slice(0, 10)}`;
    else {
      const [a, b] = [at(n), at(n + 4)];
      const paid = a[s.inp] - b[s.inp];
      const got = b[s.out] - a[s.out];
      ok = s.want ? got >= s.want && paid > 0n && paid <= s.most : paid === s.spend && got >= s.minimum;
      note = `paid ${fmt(paid, s.inp)}, got ${fmt(got, s.out)} · gas ${main.gasUsed}`;
    }
    if (!ok) bad++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${tk.symbol}: ${label} · ${note}`);
  }
  return bad;
}

console.log(`RETRA swap test on Elysium · pools from ${list.generatedAt} · router ${ROUTER}`);
let failed = 0;
for (const tk of list.tokens.filter((x) => x.ethPools.length)) {
  try {
    failed += await testToken(tk);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${tk.symbol}: test could not run · ${String(e?.shortMessage || e?.message || e).split("\n")[0]}`);
  }
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll Elysium swap checks passed.");
process.exit(failed ? 1 : 0);
