// Dress rehearsal of the RETRA Pools deployment on a local copy (fork) of Robinhood Chain mainnet: real PoolManager,
// real Chainlink feeds, real stock tokens and the real Uniswap Quoter. Nothing is sent to the real chain.
//   npm run fork:pools
const path = require("path");
const assert = require("node:assert/strict");
const hre = require("hardhat");
const cfg = require("./lib/pools-config");
const { deployPools } = require("./deploy-pools");

const { ethers, network } = hre;
const V4_OUT = path.join(__dirname, "..", "node_modules", "@uniswap", "v4-core", "out");
const v4 = (name) => {
  const j = require(path.join(V4_OUT, `${name}.sol`, `${name}.json`));
  return { abi: j.abi, bytecode: j.bytecode.object };
};
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function decimals() view returns (uint8)"];
const QUOTER_ABI = [
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
];
const SESSION = ["Closed", "Overnight", "PreMarket", "Regular", "AfterHours"];
const MIN_SQRT = 4295128739n + 1n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970342n - 1n;
const Q96 = 1n << 96n;

async function main() {
  if (!process.env.FORK) throw new Error("Run with: npm run fork:pools");
  const [deployer, lp, trader] = await ethers.getSigners();
  // Mine one local block first, so calls run on a local block rather than on the forked (historical) one.
  await network.provider.send("evm_mine");

  console.log("== 1. Deploy (same script as mainnet) ==");
  const { hook, pools } = await deployPools({ confirm: false, record: false });
  assert.equal(pools.length, cfg.TOKENS.length);

  console.log("\n== 2. Status of every pool ==");
  for (const p of pools) {
    const st = await hook.status(p.token);
    console.log(`  ${p.symbol.padEnd(6)} ${SESSION[Number(st.session)].padEnd(10)} stale=${st.priceStale} fee=${Number(st.fee) / 1e4}% start deviation=${st.deviationBps} bps`);
    assert.ok(st.deviationBps <= 1n, `${p.symbol} should start at the Chainlink price`);
  }

  // Fund test wallets from the PoolManager's own balances (fork only).
  await network.provider.send("hardhat_impersonateAccount", [cfg.POOL_MANAGER]);
  await network.provider.send("hardhat_setBalance", [cfg.POOL_MANAGER, "0x56BC75E2D63100000"]);
  const pm = await ethers.getSigner(cfg.POOL_MANAGER);
  const usdg = new ethers.Contract(cfg.USDG, ERC20, pm);
  const aaplPool = pools.find((p) => p.symbol === "AAPL");
  const aapl = new ethers.Contract(aaplPool.token, ERC20, pm);
  const pmAapl = await aapl.balanceOf(cfg.POOL_MANAGER);
  console.log(`\nPoolManager holds ${ethers.formatEther(pmAapl)} AAPL and ${ethers.formatUnits(await usdg.balanceOf(cfg.POOL_MANAGER), 6)} USDG`);
  for (const w of [lp, trader]) {
    await (await usdg.transfer(w.address, 2_000n * 10n ** 6n)).wait();
    await (await aapl.transfer(w.address, pmAapl / 4n)).wait();
  }

  console.log("\n== 3. Add liquidity to the AAPL pool with the real tokens ==");
  const LR = v4("PoolModifyLiquidityTest");
  const lpRouter = await new ethers.ContractFactory(LR.abi, LR.bytecode, deployer).deploy(cfg.POOL_MANAGER);
  const SR = v4("PoolSwapTest");
  const swapRouter = await new ethers.ContractFactory(SR.abi, SR.bytecode, deployer).deploy(cfg.POOL_MANAGER);
  for (const w of [lp, trader]) {
    for (const r of [lpRouter, swapRouter]) {
      await (await usdg.connect(w).approve(await r.getAddress(), ethers.MaxUint256)).wait();
      await (await aapl.connect(w).approve(await r.getAddress(), ethers.MaxUint256)).wait();
    }
  }
  const key = { currency0: aaplPool.currency0, currency1: aaplPool.currency1, fee: aaplPool.fee, tickSpacing: aaplPool.tickSpacing, hooks: aaplPool.hooks };
  const usdgIs0 = key.currency0.toLowerCase() === cfg.USDG.toLowerCase();
  const stateView = new ethers.Contract(cfg.STATE_VIEW, ["function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)", "function getLiquidity(bytes32) view returns (uint128)"], ethers.provider);
  const [sqrtP] = await stateView.getSlot0(aaplPool.poolId);
  const reserve = 1_000n * 10n ** 6n; // 1,000 USDG on the USDG side
  const L = usdgIs0 ? (reserve * sqrtP) / Q96 : (reserve * Q96) / sqrtP;
  const usdgBefore = await usdg.balanceOf(lp.address);
  await (await lpRouter.connect(lp).modifyLiquidity(key, { tickLower: -887270, tickUpper: 887270, liquidityDelta: L, salt: ethers.ZeroHash }, "0x")).wait();
  console.log(`  LP put in ${ethers.formatUnits(usdgBefore - (await usdg.balanceOf(lp.address)), 6)} USDG (+ AAPL). Pool liquidity now ${await stateView.getLiquidity(aaplPool.poolId)}`);

  console.log("\n== 4. Quote through the real Uniswap Quoter (what the RETRA Swap page uses) ==");
  const quoter = new ethers.Contract(cfg.QUOTER, QUOTER_ABI, ethers.provider);
  const q = await quoter.quoteExactInputSingle.staticCall({ poolKey: key, zeroForOne: usdgIs0, exactAmount: 5_000_000n, hookData: "0x" });
  console.log(`  5 USDG -> ${ethers.formatEther(q.amountOut)} AAPL`);
  assert.ok(q.amountOut > 0n);
  await assert.rejects(
    quoter.quoteExactInputSingle.staticCall({ poolKey: key, zeroForOne: usdgIs0, exactAmount: 500_000_000n, hookData: "0x" }),
    "a 500 USDG quote must fail: above the beta per-swap cap"
  );
  console.log("  500 USDG quote refused (above the beta cap), as expected");

  console.log("\n== 5. Swap now (weekend on the fork: closed rules) ==");
  const before = await aapl.balanceOf(trader.address);
  const rc = await (await swapRouter.connect(trader).swap(key, { zeroForOne: usdgIs0, amountSpecified: -5_000_000n, sqrtPriceLimitX96: usdgIs0 ? MIN_SQRT : MAX_SQRT }, { takeClaims: false, settleUsingBurn: false }, "0x")).wait();
  const hookAddr = (await hook.getAddress()).toLowerCase();
  const ev = rc.logs.filter((l) => l.address.toLowerCase() === hookAddr).map((l) => hook.interface.parseLog(l)).find((e) => e.name === "SessionSwap");
  console.log(`  got ${ethers.formatEther((await aapl.balanceOf(trader.address)) - before)} AAPL; session ${SESSION[Number(ev.args.session)]}, fee ${Number(ev.args.fee) / 1e4}%, stale=${ev.args.priceStale}`);

  console.log("\n== 6. Monday 10:00 New York on the fork ==");
  const nextMon = nextWeekdayAt(1, 15, 0, (await ethers.provider.getBlock("latest")).timestamp); // 10:00 EST = 15:00 UTC
  await network.provider.send("evm_setNextBlockTimestamp", [nextMon]);
  await network.provider.send("evm_mine");
  const st = await hook.status(aaplPool.token);
  console.log(`  clock: ${new Date(nextMon * 1000).toISOString()} -> session ${SESSION[Number(st.session)]}, stale=${st.priceStale}, fee ${Number(st.fee) / 1e4}%`);
  console.log("  (The real feeds have not updated since Friday on this fork, so the pool keeps the closed rules until they do.)");

  console.log("\n== 7. Withdraw liquidity ==");
  const usdgMid = await usdg.balanceOf(lp.address);
  await (await lpRouter.connect(lp).modifyLiquidity(key, { tickLower: -887270, tickUpper: 887270, liquidityDelta: -L, salt: ethers.ZeroHash }, "0x")).wait();
  console.log(`  LP got back ${ethers.formatUnits((await usdg.balanceOf(lp.address)) - usdgMid, 6)} USDG (+ AAPL), fees included`);

  console.log("\n== 8. The website's own add/withdraw code (app/lp-tx.js) through the real PositionManager ==");
  await positionManagerRoundTrip({ key, usdgIs0, usdg, aapl, lp, stateView, poolId: aaplPool.poolId });
  console.log("\nAll fork checks passed.");
}

/** Mint and withdraw a full-range position exactly the way the Pools page does it: Permit2 + modifyLiquidities. */
async function positionManagerRoundTrip({ key, usdgIs0, usdg, aapl, lp, stateView, poolId }) {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "app", "lp-tx.js"), "utf8");
  const lpTx = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const enc = (types, values) => coder.encode(types, values);
  const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
  const permit2 = new ethers.Contract(PERMIT2, ["function approve(address token, address spender, uint160 amount, uint48 expiration)"], lp);
  const posm = new ethers.Contract(
    cfg.POSITION_MANAGER,
    [
      "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
      "function nextTokenId() view returns (uint256)",
      "function getPositionLiquidity(uint256 tokenId) view returns (uint128)",
      "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address,address,uint24,int24,address) poolKey, uint256 info)",
      "function ownerOf(uint256 tokenId) view returns (address)",
    ],
    lp
  );
  const [sqrtP] = await stateView.getSlot0(poolId);
  const liquidity = lpTx.liquidityForUsdg({ sqrtPriceX96: sqrtP, usdgIs0, usdgAmount: 300_000_000n }); // 300 USDG side
  const need = lpTx.amountsForLiquidity({ sqrtPriceX96: sqrtP, liquidity });
  const usdgNeed = usdgIs0 ? need.amount0 : need.amount1;
  console.log(`  needs ${ethers.formatUnits(usdgNeed, 6)} USDG + ${ethers.formatEther(usdgIs0 ? need.amount1 : need.amount0)} AAPL; pool price ${lpTx.usdgPerStock({ sqrtPriceX96: sqrtP, usdgIs0 }).toFixed(2)} USDG/AAPL`);
  assert.ok(usdgNeed >= 299_000_000n && usdgNeed <= 301_000_000n, "USDG side should be about 300");

  const exp = Math.floor(Date.now() / 1000) + 3600 * 24 * 30;
  for (const tk of [usdg, aapl]) {
    await (await tk.connect(lp).approve(PERMIT2, ethers.MaxUint256)).wait();
    await (await permit2.approve(await tk.getAddress(), cfg.POSITION_MANAGER, (1n << 160n) - 1n, exp)).wait();
  }
  const tokenId = await posm.nextTokenId();
  const mintData = lpTx.mintUnlockData(enc, {
    key,
    liquidity,
    amount0Max: lpTx.withSlippage(need.amount0, 100, true),
    amount1Max: lpTx.withSlippage(need.amount1, 100, true),
    owner: lp.address,
  });
  const deadline = (await ethers.provider.getBlock("latest")).timestamp + 1200;
  const u0 = await usdg.balanceOf(lp.address);
  await (await posm.modifyLiquidities(mintData, deadline)).wait();
  assert.equal(await posm.ownerOf(tokenId), lp.address);
  assert.equal(await posm.getPositionLiquidity(tokenId), liquidity);
  const [pk] = await posm.getPoolAndPositionInfo(tokenId);
  assert.equal(pk[4].toLowerCase(), key.hooks.toLowerCase());
  console.log(`  minted position #${tokenId} in the RETRA AAPL pool, paid ${ethers.formatUnits(u0 - (await usdg.balanceOf(lp.address)), 6)} USDG`);

  const u1 = await usdg.balanceOf(lp.address);
  const a1 = await aapl.balanceOf(lp.address);
  const wData = lpTx.withdrawUnlockData(enc, { key, tokenId, liquidity, amount0Min: 0n, amount1Min: 0n, recipient: lp.address });
  await (await posm.modifyLiquidities(wData, deadline + 60)).wait();
  assert.equal(await posm.getPositionLiquidity(tokenId), 0n);
  console.log(`  withdrew it: got back ${ethers.formatUnits((await usdg.balanceOf(lp.address)) - u1, 6)} USDG + ${ethers.formatEther((await aapl.balanceOf(lp.address)) - a1)} AAPL`);
}

/** Next given weekday (1 = Monday) at hh:mm UTC after time t. */
function nextWeekdayAt(weekday, hh, mm, t) {
  const d = new Date(t * 1000);
  d.setUTCHours(hh, mm, 0, 0);
  while (d.getUTCDay() !== weekday || d.getTime() / 1000 <= t) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime() / 1000;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
