// Tests for RetraSessionHook (RETRA Pools) against the real Uniswap v4 PoolManager (from @uniswap/v4-core's build).
// Run: npm test
const assert = require("node:assert/strict");
const path = require("path");
const { ethers, network } = require("hardhat");
const { CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE, HOOK_FLAGS, ALL_HOOK_MASK, mineSalt, deployData } = require("../scripts/lib/hook-miner");

const V4_OUT = path.join(__dirname, "..", "node_modules", "@uniswap", "v4-core", "out");
const v4 = (name) => {
  const j = require(path.join(V4_OUT, `${name}.sol`, `${name}.json`));
  return { abi: j.abi, bytecode: j.bytecode.object };
};

const S = { Closed: 0n, Overnight: 1n, PreMarket: 2n, Regular: 3n, AfterHours: 4n };
const SESSION_NAMES = ["Closed", "Overnight", "PreMarket", "Regular", "AfterHours"];
const MIN_SQRT = 4295128739n + 1n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970342n - 1n;
const Q96 = 1n << 96n;
const FULL_LOWER = -887270;
const FULL_UPPER = 887270;
const USDG = (n) => BigInt(Math.round(n * 1e6));
const PRICE = 345_00000000n; // $345, 8 decimals

/** UTC seconds for a New York wall-clock time; off = -5 (EST) or -4 (EDT). */
const et = (y, mo, d, h, mi = 0, off = -5) => Date.UTC(y, mo - 1, d, h - off, mi) / 1000;
const dayNum = (y, mo, d) => Date.UTC(y, mo - 1, d) / 86400000;

// NYSE calendar used by the tests (and by the deploy script): full holidays and 13:00 early closes.
const HOLIDAYS = [
  [2026, 12, 25], [2027, 1, 1], [2027, 1, 18], [2027, 2, 15], [2027, 3, 26], [2027, 5, 31], [2027, 6, 18],
  [2027, 7, 5], [2027, 9, 6], [2027, 11, 25], [2027, 12, 24],
];
const EARLY = [[2026, 12, 24], [2027, 11, 26]];

/** Reference session using the platform's own America/New_York rules (Intl), to check the on-chain clock. */
function refSession(t, kinds) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value])
  );
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000;
  const tradingDay = Math.floor((local + 4 * 3600) / 86400);
  const wd = (tradingDay + 4) % 7;
  const kind = kinds.get(tradingDay) || 0;
  if (wd === 0 || wd === 6 || kind === 1) return S.Closed;
  const tod = local % 86400;
  if (tod >= 20 * 3600 || tod < 4 * 3600) return S.Overnight;
  if (tod < 9.5 * 3600) return S.PreMarket;
  if (tod < (kind === 2 ? 13 : 16) * 3600) return S.Regular;
  return S.AfterHours;
}

async function setNext(ts) {
  await network.provider.send("evm_setNextBlockTimestamp", [ts]);
}
async function mineAt(ts) {
  await network.provider.send("evm_mine", [ts]);
}

/** Passes if the call reverts and the revert data contains the hook error's selector (also inside Uniswap's WrappedError). */
async function expectHookError(promise, iface, name) {
  const sel = iface.getError(name).selector.slice(2).toLowerCase();
  try {
    await promise;
  } catch (e) {
    const blob = [e.data, e.error && e.error.data, e.info && e.info.error && e.info.error.data, e.message, e.shortMessage]
      .filter(Boolean).join(" ").toLowerCase();
    assert.ok(blob.includes(sel) || blob.includes(`'${name.toLowerCase()}`), `expected ${name} (${sel}), got: ${e.message}`);
    return;
  }
  assert.fail(`expected revert ${name}`);
}

async function reverts(promise, name) {
  await assert.rejects(promise, (e) => {
    assert.match(String(e.message), new RegExp(`custom error '${name}`), `expected ${name}, got: ${e.message}`);
    return true;
  });
}

describe("RetraSessionHook (RETRA Pools)", function () {
  this.timeout(120000);
  const T0 = et(2027, 1, 4, 8, 0); // Monday 4 Jan 2027, 08:00 New York (pre-market)
  let f; // fixture
  let snap;

  before(async function () {
    // Other test files move the local chain's clock forward; start from a fresh chain so T0 is in the future.
    await network.provider.send("hardhat_reset");
    const [owner, lp, trader, other] = await ethers.getSigners();
    await setNext(T0);

    const PM = v4("PoolManager");
    const pm = await new ethers.ContractFactory(PM.abi, PM.bytecode, owner).deploy(owner.address);
    const SR = v4("PoolSwapTest");
    const swapRouter = await new ethers.ContractFactory(SR.abi, SR.bytecode, owner).deploy(await pm.getAddress());
    const LR = v4("PoolModifyLiquidityTest");
    const lpRouter = await new ethers.ContractFactory(LR.abi, LR.bytecode, owner).deploy(await pm.getAddress());

    const usdg = await ethers.deployContract("MockERC20", ["Global Dollar", "USDG", 6]);
    const stock = await ethers.deployContract("MockStockToken", ["AAPL"]);
    const feed = await ethers.deployContract("MockV3Aggregator", [8, PRICE]);

    // Deploy the hook at a mined address through the standard CREATE2 proxy, exactly as on mainnet.
    await network.provider.send("hardhat_setCode", [CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE]);
    const Hook = await ethers.getContractFactory("RetraSessionHook");
    const initCode = (await Hook.getDeployTransaction(await pm.getAddress(), await usdg.getAddress(), owner.address)).data;
    const { salt, address } = mineSalt(initCode);
    await (await owner.sendTransaction({ to: CREATE2_DEPLOYER, data: deployData(salt, initCode) })).wait();
    const hook = Hook.attach(address);

    const days = [...HOLIDAYS.map((d) => dayNum(...d)), ...EARLY.map((d) => dayNum(...d))];
    const kinds = [...HOLIDAYS.map(() => 1), ...EARLY.map(() => 2)];
    await hook.setCalendar(days, kinds);

    const rc = await (await hook.createPool(await stock.getAddress(), await feed.getAddress())).wait();
    const created = rc.logs.map((l) => { try { return hook.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "PoolCreated");
    const k = await hook.poolKey(await stock.getAddress());
    const key = { currency0: k.currency0, currency1: k.currency1, fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks };
    const usdgIs0 = key.currency0.toLowerCase() === (await usdg.getAddress()).toLowerCase();

    for (const s of [lp, trader]) {
      await usdg.mint(s.address, USDG(10_000_000));
      await stock.mint(s.address, ethers.parseEther("1000000"));
      for (const r of [swapRouter, lpRouter]) {
        await usdg.connect(s).approve(await r.getAddress(), ethers.MaxUint256);
        await stock.connect(s).approve(await r.getAddress(), ethers.MaxUint256);
      }
    }

    // Full-range liquidity with 100,000 USDG on the USDG side.
    const sqrtP = created.args.sqrtPriceX96;
    const reserve = USDG(100_000);
    const L = usdgIs0 ? (reserve * sqrtP) / Q96 : (reserve * Q96) / sqrtP;
    const lpParams = { tickLower: FULL_LOWER, tickUpper: FULL_UPPER, liquidityDelta: L, salt: ethers.ZeroHash };
    await (await lpRouter.connect(lp).modifyLiquidity(key, lpParams, "0x")).wait();

    f = { owner, lp, trader, other, pm, swapRouter, lpRouter, usdg, stock, feed, hook, key, usdgIs0, L, sqrtP, salt, kinds: new Map(days.map((d, i) => [d, kinds[i]])) };
    snap = await network.provider.send("evm_snapshot");
  });

  beforeEach(async function () {
    await network.provider.send("evm_revert", [snap]);
    snap = await network.provider.send("evm_snapshot");
  });

  /** Swap exact-in. usdgIn buys stock; stockIn sells stock. Returns the SessionSwap event args. */
  async function swap({ usdgIn, stockIn, from = f.trader }) {
    const zeroForOne = usdgIn !== undefined ? f.usdgIs0 : !f.usdgIs0;
    const amount = usdgIn !== undefined ? usdgIn : stockIn;
    const params = { zeroForOne, amountSpecified: -amount, sqrtPriceLimitX96: zeroForOne ? MIN_SQRT : MAX_SQRT };
    const rc = await (await f.swapRouter.connect(from).swap(f.key, params, { takeClaims: false, settleUsingBurn: false }, "0x")).wait();
    const hookAddr = (await f.hook.getAddress()).toLowerCase();
    const ev = rc.logs.filter((l) => l.address.toLowerCase() === hookAddr).map((l) => f.hook.interface.parseLog(l)).find((e) => e.name === "SessionSwap");
    return ev.args;
  }
  function swapTx({ usdgIn, stockIn, from = f.trader }) {
    const zeroForOne = usdgIn !== undefined ? f.usdgIs0 : !f.usdgIs0;
    const amount = usdgIn !== undefined ? usdgIn : stockIn;
    const params = { zeroForOne, amountSpecified: -amount, sqrtPriceLimitX96: zeroForOne ? MIN_SQRT : MAX_SQRT };
    return f.swapRouter.connect(from).swap(f.key, params, { takeClaims: false, settleUsingBurn: false }, "0x");
  }
  /** Sets the chain clock to ts and gives the feed a fresh price there. */
  async function at(ts, price = PRICE) {
    await setNext(ts);
    await (await f.feed.set(price, ts)).wait();
  }
  async function stockBalance(a) {
    return f.stock.balanceOf(a.address);
  }

  describe("New York session clock", function () {
    const cases = [
      // [label, timestamp, expected]
      ["Mon 03:59 overnight", et(2027, 1, 4, 3, 59), S.Overnight],
      ["Mon 04:00 pre-market", et(2027, 1, 4, 4, 0), S.PreMarket],
      ["Mon 09:29 pre-market", et(2027, 1, 4, 9, 29), S.PreMarket],
      ["Mon 09:30 regular", et(2027, 1, 4, 9, 30), S.Regular],
      ["Mon 15:59 regular", et(2027, 1, 4, 15, 59), S.Regular],
      ["Mon 16:00 after-hours", et(2027, 1, 4, 16, 0), S.AfterHours],
      ["Mon 19:59 after-hours", et(2027, 1, 4, 19, 59), S.AfterHours],
      ["Mon 20:00 overnight", et(2027, 1, 4, 20, 0), S.Overnight],
      ["Fri 19:59 after-hours", et(2027, 1, 8, 19, 59), S.AfterHours],
      ["Fri 20:00 closed (weekend)", et(2027, 1, 8, 20, 0), S.Closed],
      ["Sat noon closed", et(2027, 1, 9, 12, 0), S.Closed],
      ["Sun 19:59 closed", et(2027, 1, 10, 19, 59), S.Closed],
      ["Sun 20:00 overnight", et(2027, 1, 10, 20, 0), S.Overnight],
      ["Sun before MLK day 20:00 closed", et(2027, 1, 17, 20, 0), S.Closed],
      ["MLK day 10:00 closed", et(2027, 1, 18, 10, 0), S.Closed],
      ["MLK day 20:00 overnight", et(2027, 1, 18, 20, 0), S.Overnight],
      ["Early close 12:59 regular", et(2027, 11, 26, 12, 59), S.Regular],
      ["Early close 13:00 after-hours", et(2027, 11, 26, 13, 0), S.AfterHours],
      ["Fri before DST 09:30 EST regular", et(2027, 3, 12, 9, 30), S.Regular],
      ["Mon after DST 09:30 EDT regular", et(2027, 3, 15, 9, 30, -4), S.Regular],
      ["Mon after DST 09:29 EDT pre", et(2027, 3, 15, 9, 29, -4), S.PreMarket],
      ["Summer 15:59 EDT regular", et(2027, 7, 7, 15, 59, -4), S.Regular],
      ["Summer 16:00 EDT after", et(2027, 7, 7, 16, 0, -4), S.AfterHours],
      ["Fri before DST end 09:30 EDT", et(2027, 11, 5, 9, 30, -4), S.Regular],
      ["Mon after DST end 09:30 EST", et(2027, 11, 8, 9, 30), S.Regular],
      ["Mon after DST end 09:29 EST", et(2027, 11, 8, 9, 29), S.PreMarket],
    ];
    for (const [label, ts, want] of cases) {
      it(label, async function () {
        const [s] = await f.hook.sessionAt(ts);
        assert.equal(SESSION_NAMES[Number(s)], SESSION_NAMES[Number(want)]);
      });
    }

    it("matches the America/New_York time-zone rules on 600 random times (2026-2030)", async function () {
      const start = Date.UTC(2026, 0, 1) / 1000;
      const span = Date.UTC(2030, 11, 31) / 1000 - start;
      let seed = 42;
      const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
      const times = Array.from({ length: 600 }, () => start + Math.floor(rand() * span));
      // Also every 15 minutes around both 2027 DST switches.
      for (const base of [Date.UTC(2027, 2, 14, 0) / 1000, Date.UTC(2027, 10, 7, 0) / 1000]) {
        for (let m = 0; m < 24 * 60; m += 15) times.push(base + m * 60);
      }
      const got = await Promise.all(times.map((t) => f.hook.sessionAt(t)));
      times.forEach((t, i) => {
        assert.equal(SESSION_NAMES[Number(got[i][0])], SESSION_NAMES[Number(refSession(t, f.kinds))], `t=${t} ${new Date(t * 1000).toISOString()}`);
      });
    });
  });

  describe("pool setup", function () {
    it("sits at an address with exactly its three permission bits", async function () {
      const a = BigInt(await f.hook.getAddress());
      assert.equal(a & ALL_HOOK_MASK, HOOK_FLAGS);
    });

    it("starts the pool at the Chainlink price", async function () {
      await mineAt(T0 + 600);
      const st = await f.hook.status(await f.stock.getAddress());
      assert.ok(st.deviationBps <= 1n, `deviation ${st.deviationBps}`);
    });

    it("uses a dynamic fee and records the pool", async function () {
      assert.equal(f.key.fee, 0x800000n);
      assert.equal((await f.hook.poolIds()).length, 1);
      await reverts(f.hook.createPool(await f.stock.getAddress(), await f.feed.getAddress()), "PoolExists");
    });

    it("lets nobody else create a pool with the hook", async function () {
      await expectHookError(f.pm.connect(f.other).initialize(f.key, f.sqtP ?? f.sqrtP), f.hook.interface, "OnlyRetraCreatesPools");
      const other = await ethers.deployContract("MockStockToken", ["NVDA"]);
      await reverts(f.hook.connect(f.other).createPool(await other.getAddress(), await f.feed.getAddress()), "OwnableUnauthorizedAccount");
    });

    it("refuses a feed older than 7 days or with no price", async function () {
      const t = await ethers.deployContract("MockStockToken", ["TSLA"]);
      const old = await ethers.deployContract("MockV3Aggregator", [8, PRICE]);
      await old.set(PRICE, T0 - 8 * 86400);
      await reverts(f.hook.createPool(await t.getAddress(), await old.getAddress()), "BadFeed");
      await old.set(0, T0);
      await reverts(f.hook.createPool(await t.getAddress(), await old.getAddress()), "BadFeed");
    });
  });

  describe("fees follow the session", function () {
    const cases = [
      ["regular hours: 0.05%", et(2027, 1, 4, 10, 0), S.Regular, 500n],
      ["pre-market: 0.30%", et(2027, 1, 5, 8, 0), S.PreMarket, 3000n],
      ["after-hours: 0.30%", et(2027, 1, 5, 17, 0), S.AfterHours, 3000n],
      ["overnight: 0.50%", et(2027, 1, 5, 23, 0), S.Overnight, 5000n],
      ["weekend: 1.00%", et(2027, 1, 9, 12, 0), S.Closed, 10000n],
      ["holiday: 1.00%", et(2027, 1, 18, 11, 0), S.Closed, 10000n],
    ];
    for (const [label, ts, session, fee] of cases) {
      it(label, async function () {
        await at(ts);
        const ev = await swap({ usdgIn: USDG(10) });
        assert.equal(ev.session, session);
        assert.equal(ev.fee, fee);
        assert.equal(ev.priceStale, false);
        assert.equal(ev.usdgAmount, USDG(10));
      });
    }

    it("charges the fee for real: the same swap gets ~0.95% less when closed than in regular hours", async function () {
      await at(et(2027, 1, 4, 10, 0));
      let before = await stockBalance(f.trader);
      await swap({ usdgIn: USDG(10) });
      const outRegular = (await stockBalance(f.trader)) - before;
      await network.provider.send("evm_revert", [snap]);
      snap = await network.provider.send("evm_snapshot");
      await at(et(2027, 1, 9, 12, 0));
      before = await stockBalance(f.trader);
      await swap({ usdgIn: USDG(10) });
      const outClosed = (await stockBalance(f.trader)) - before;
      const ratio = Number(outClosed * 1_000_000n / outRegular) / 1e6;
      assert.ok(Math.abs(ratio - 0.99 / 0.9995) < 0.0002, `ratio ${ratio}`);
    });

    it("falls back to the closed rules when the price is stale", async function () {
      await setNext(et(2027, 1, 6, 10, 0)); // Wednesday regular hours, feed still from Monday 08:00 (> 26 h)
      const ev = await swap({ usdgIn: USDG(5) });
      assert.equal(ev.session, S.Closed);
      assert.equal(ev.priceStale, true);
      assert.equal(ev.fee, 10000n);
    });

    it("falls back to the closed rules while the token's oracle is paused (corporate action)", async function () {
      await at(et(2027, 1, 4, 10, 0));
      await f.stock.setOraclePaused(true);
      const ev = await swap({ usdgIn: USDG(5) });
      assert.equal(ev.session, S.Closed);
      assert.equal(ev.priceStale, true);
    });

    it("status() shows what a swap would get", async function () {
      await at(et(2027, 1, 4, 10, 0));
      await mineAt(et(2027, 1, 4, 10, 1));
      const st = await f.hook.status(await f.stock.getAddress());
      assert.equal(st.session, S.Regular);
      assert.equal(st.fee, 500n);
      assert.equal(st.priceStale, false);
    });
  });

  describe("caps (beta)", function () {
    it("refuses a swap above the per-swap cap (regular: 50 USDG)", async function () {
      await at(et(2027, 1, 4, 10, 0));
      await expectHookError(swapTx({ usdgIn: USDG(50.000001) }), f.hook.interface, "SwapTooLarge");
      await swap({ usdgIn: USDG(50) });
    });

    it("counts both directions in USDG", async function () {
      await at(et(2027, 1, 4, 10, 0));
      // ~0.2 AAPL is ~69 USDG, above the 50 USDG cap.
      await expectHookError(swapTx({ stockIn: ethers.parseEther("0.2") }), f.hook.interface, "SwapTooLarge");
      await swap({ stockIn: ethers.parseEther("0.1") });
    });

    it("caps the volume per clock hour (regular: 500 USDG) and resets next hour", async function () {
      await at(et(2027, 1, 4, 10, 0));
      for (let i = 0; i < 10; i++) await swap({ usdgIn: USDG(50) });
      await expectHookError(swapTx({ usdgIn: USDG(1) }), f.hook.interface, "SessionCapReached");
      await at(et(2027, 1, 4, 11, 0));
      await swap({ usdgIn: USDG(50) });
    });

    it("gives the closed market one budget per day (100 USDG)", async function () {
      await at(et(2027, 1, 9, 10, 0)); // Saturday
      for (let i = 0; i < 10; i++) await swap({ usdgIn: USDG(10) });
      await setNext(et(2027, 1, 9, 18, 0));
      await expectHookError(swapTx({ usdgIn: USDG(1) }), f.hook.interface, "SessionCapReached");
      await setNext(et(2027, 1, 10, 10, 0)); // Sunday: a new closed day
      await swap({ usdgIn: USDG(10) });
    });
  });

  describe("price check against Chainlink", function () {
    async function noCaps(session) {
      const r = await f.hook.rules(session);
      await f.hook.setRules(session, { fee: r.fee, maxDeviationBps: r.maxDeviationBps, perSwapCap: 0, windowCap: 0 });
    }

    it("refuses a swap that pushes the price more than 2% away in regular hours", async function () {
      await noCaps(S.Regular);
      await at(et(2027, 1, 4, 10, 0));
      await expectHookError(swapTx({ usdgIn: USDG(5000) }), f.hook.interface, "PriceTooFar"); // ~ +10%
      await swap({ usdgIn: USDG(500) }); // ~ +1%: fine
    });

    it("allows a swap that ends outside the band but closer to the Chainlink price", async function () {
      await noCaps(S.Regular);
      await at(et(2027, 1, 4, 10, 0), (PRICE * 12n) / 10n); // real price jumped 20%; pool still at the old price
      const ev = await swap({ usdgIn: USDG(5000) }); // pool +10%, still ~8% under, but closer
      assert.equal(ev.session, S.Regular);
      await expectHookError(swapTx({ stockIn: ethers.parseEther("10") }), f.hook.interface, "PriceTooFar"); // selling pushes it away again
    });

    it("does not check the price while the market is closed (no live price)", async function () {
      await noCaps(S.Closed);
      await at(et(2027, 1, 9, 12, 0));
      const ev = await swap({ usdgIn: USDG(5000) });
      assert.equal(ev.session, S.Closed);
    });
  });

  describe("liquidity is never locked", function () {
    it("can be withdrawn while swaps are paused, even on a closed day", async function () {
      await f.hook.setPaused(true);
      await at(et(2027, 1, 9, 12, 0));
      await expectHookError(swapTx({ usdgIn: USDG(5) }), f.hook.interface, "IsPaused");
      const before = await f.usdg.balanceOf(f.lp.address);
      const params = { tickLower: FULL_LOWER, tickUpper: FULL_UPPER, liquidityDelta: -f.L, salt: ethers.ZeroHash };
      await (await f.lpRouter.connect(f.lp).modifyLiquidity(f.key, params, "0x")).wait();
      const back = (await f.usdg.balanceOf(f.lp.address)) - before;
      assert.ok(back >= USDG(99_999), `got back ${back}`);
    });

    it("an inactive pool refuses swaps but still allows withdrawals", async function () {
      await f.hook.setPoolActive(await f.stock.getAddress(), false);
      await at(et(2027, 1, 4, 10, 0));
      await expectHookError(swapTx({ usdgIn: USDG(5) }), f.hook.interface, "UnknownPool");
      const params = { tickLower: FULL_LOWER, tickUpper: FULL_UPPER, liquidityDelta: -(f.L / 2n), salt: ethers.ZeroHash };
      await (await f.lpRouter.connect(f.lp).modifyLiquidity(f.key, params, "0x")).wait();
    });
  });

  describe("owner", function () {
    it("only the owner changes settings, within limits", async function () {
      const h = f.hook.connect(f.other);
      const r = { fee: 500, maxDeviationBps: 200, perSwapCap: 1, windowCap: 1 };
      await reverts(h.setRules(S.Regular, r), "OwnableUnauthorizedAccount");
      await reverts(h.setPaused(true), "OwnableUnauthorizedAccount");
      await reverts(h.setMaxFeedAge(3600), "OwnableUnauthorizedAccount");
      await reverts(h.setCalendar([1], [1]), "OwnableUnauthorizedAccount");
      await reverts(h.setFeed(await f.stock.getAddress(), await f.feed.getAddress()), "OwnableUnauthorizedAccount");
      await reverts(h.setPoolActive(await f.stock.getAddress(), false), "OwnableUnauthorizedAccount");
      await reverts(f.hook.setRules(S.Regular, { ...r, fee: 30001 }), "BadRules");
      await reverts(f.hook.setRules(S.Regular, { ...r, maxDeviationBps: 5001 }), "BadRules");
      await reverts(f.hook.setMaxFeedAge(3599), "BadFeedAge");
      await reverts(f.hook.setMaxFeedAge(7 * 86400 + 1), "BadFeedAge");
      await reverts(f.hook.setCalendar([1], [3]), "BadCalendar");
      await reverts(f.hook.setCalendar([1, 2], [1]), "BadCalendar");
    });

    it("ownership moves only when the new owner accepts", async function () {
      await f.hook.transferOwnership(f.other.address);
      assert.equal(await f.hook.owner(), f.owner.address);
      await f.hook.connect(f.other).acceptOwnership();
      assert.equal(await f.hook.owner(), f.other.address);
    });

    it("rejects calls that don't come from the PoolManager", async function () {
      const params = { zeroForOne: true, amountSpecified: -1, sqrtPriceLimitX96: MIN_SQRT };
      await reverts(f.hook.beforeSwap(f.owner.address, f.key, params, "0x"), "NotPoolManager");
    });
  });

  // Known limitations from the December 2026 self-review (AUDIT.md). These tests show what can happen today.
  describe("known limitations (self-review)", function () {
    const sqrt = (x) => {
      let a = x;
      let b = (a + 1n) / 2n;
      while (b < a) [a, b] = [b, (b + x / b) / 2n];
      return a;
    };
    /** sqrtPriceX96 this many basis points away from the start price. */
    const priceOff = (bps) => sqrt((f.sqrtP * f.sqrtP * BigInt(10000 + bps)) / 10000n);
    const swapTo = (limit, zeroForOne) =>
      f.swapRouter.connect(f.trader).swap(f.key, { zeroForOne, amountSpecified: -1000000n, sqrtPriceLimitX96: limit }, { takeClaims: false, settleUsingBurn: false }, "0x");
    const withdrawAll = async () => {
      const params = { tickLower: FULL_LOWER, tickUpper: FULL_UPPER, liquidityDelta: -f.L, salt: ethers.ZeroHash };
      await (await f.lpRouter.connect(f.lp).modifyLiquidity(f.key, params, "0x")).wait();
    };
    const deviation = async () => Number((await f.hook.status(await f.stock.getAddress())).deviationBps);

    it("the price of an empty pool can be moved for free while closed, but not in regular hours", async function () {
      await withdrawAll();
      await at(et(2027, 1, 5, 12));
      await expectHookError(swapTo(priceOff(5000), false), f.hook.interface, "PriceTooFar");
      await at(et(2027, 1, 9, 12)); // Saturday
      const before = [await f.usdg.balanceOf(f.trader.address), await stockBalance(f.trader)];
      await (await swapTo(priceOff(5000), false)).wait();
      assert.deepEqual([await f.usdg.balanceOf(f.trader.address), await stockBalance(f.trader)], before);
      assert.ok((await deviation()) > 4900);
    });

    it("one trader can use up an hour's cap for about 0.25 USDG in fees", async function () {
      await at(et(2027, 1, 5, 12));
      const before = await f.usdg.balanceOf(f.trader.address);
      for (let i = 0; i < 5; i++) {
        const had = await stockBalance(f.trader);
        await swap({ usdgIn: USDG(49.9) });
        await swap({ stockIn: (await stockBalance(f.trader)) - had });
      }
      const paid = before - (await f.usdg.balanceOf(f.trader.address));
      assert.ok(paid < USDG(0.3), `paid ${paid}`);
      await expectHookError(swapTx({ usdgIn: USDG(10), from: f.lp }), f.hook.interface, "SessionCapReached");
    });

    it("a swap from outside the band may end outside it on the other side, if slightly closer", async function () {
      await withdrawAll();
      await at(et(2027, 1, 9, 12));
      await (await swapTo(priceOff(1000), false)).wait();
      await at(et(2027, 1, 11, 12));
      const before = await deviation();
      await (await swapTo(priceOff(-950), true)).wait();
      const after = await deviation();
      assert.ok(after > 200 && after < before, `${before} -> ${after}`);
    });
  });

  it("300 random swaps never break a cap or fee, and liquidity still comes out while paused", async function () {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let t = et(2027, 1, 5, 0);
    let ok = 0;
    for (let i = 0; i < 300; i++) {
      t += Math.floor(rnd() * 5000) + 10;
      await at(t, (PRICE * BigInt(9900 + Math.floor(rnd() * 200))) / 10000n);
      const amount = rnd() < 0.5 ? { usdgIn: USDG(1 + rnd() * 60) } : { stockIn: ethers.parseEther((rnd() * 0.18).toFixed(6)) };
      let ev;
      try {
        ev = await swap(amount);
      } catch {
        continue; // refused: the checks below are about the swaps that went through
      }
      ok++;
      const r = await f.hook.rules(ev.session);
      assert.equal(ev.fee, r.fee);
      assert.ok(ev.usdgAmount <= r.perSwapCap);
      assert.ok((await f.hook.flow(await f.hook.poolOf(await f.stock.getAddress()))).used <= r.windowCap);
    }
    assert.ok(ok > 50, `only ${ok} swaps went through`);
    await f.hook.setPaused(true);
    const params = { tickLower: FULL_LOWER, tickUpper: FULL_UPPER, liquidityDelta: -f.L, salt: ethers.ZeroHash };
    await (await f.lpRouter.connect(f.lp).modifyLiquidity(f.key, params, "0x")).wait();
  });
});
