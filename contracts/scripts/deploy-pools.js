// Deploys RETRA Pools on Robinhood Chain mainnet with the deployer key from contracts/.env:
//   1. the RetraSessionHook at a mined address (through the standard CREATE2 proxy),
//   2. the NYSE calendar (holidays and early closes),
//   3. one stock/USDG pool per stock token, each starting at its Chainlink price.
// Run it yourself: npm run deploy:pools  (asks you to type yes). Safe to run again: it skips what already exists.
// Writes contracts/deployments/mainnet.json (RetraPools) and app/retra-pools.json (read by the website).
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ask } = require("./lib/common");
const cfg = require("./lib/pools-config");
const { CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE, mineSalt, deployData } = require("./lib/hook-miner");

const { ethers } = hre;
const ROOT = path.join(__dirname, "..");
const EXPLORER = "https://robinhoodchain.blockscout.com";
const FEED_ABI = ["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function description() view returns (string)"];

async function deployPools({ confirm = true, record = true, log = console.log } = {}) {
  const fork = hre.network.name === "hardhat";
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (!fork && chainId !== 4663) throw new Error(`Use --network robinhood (mainnet, 4663); this is chain ${chainId}.`);
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error('No deployer key. Run "npm run key:set" first.');
  const balance = await ethers.provider.getBalance(deployer.address);
  log(`Network:    ${fork ? "local fork of Robinhood Chain" : "Robinhood Chain mainnet (4663)"}`);
  log(`Deployer:   ${deployer.address} (${ethers.formatEther(balance)} ETH)`);
  if (balance === 0n) throw new Error("The deployer has no ETH for gas.");

  if ((await ethers.provider.getCode(CREATE2_DEPLOYER)).toLowerCase() !== CREATE2_DEPLOYER_CODE.toLowerCase()) {
    throw new Error(`The CREATE2 proxy at ${CREATE2_DEPLOYER} is missing or different.`);
  }
  if ((await ethers.provider.getCode(cfg.POOL_MANAGER)) === "0x") throw new Error("Uniswap v4 PoolManager not found.");

  const Hook = await ethers.getContractFactory("RetraSessionHook");
  const initCode = (await Hook.getDeployTransaction(cfg.POOL_MANAGER, cfg.USDG, deployer.address)).data;
  const { salt, address, tries } = mineSalt(initCode);
  const exists = (await ethers.provider.getCode(address)) !== "0x";
  const hook = Hook.attach(address);
  log(`Hook:       ${address} ${exists ? "(already deployed)" : `(new; salt found after ${tries} tries)`}`);

  // Check every feed before sending anything.
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const todo = [];
  for (const t of cfg.TOKENS) {
    const feed = new ethers.Contract(t.feed, FEED_ABI, ethers.provider);
    const [, answer, , updatedAt] = await feed.latestRoundData();
    const ageH = ((now - Number(updatedAt)) / 3600).toFixed(1);
    if (answer <= 0n || now - Number(updatedAt) > 7 * 86400) throw new Error(`${t.symbol}: feed has no recent price (age ${ageH} h).`);
    const has = exists && (await hook.poolOf(t.token)) !== ethers.ZeroHash;
    log(`  ${t.symbol.padEnd(6)} $${(Number(answer) / 1e8).toFixed(2).padStart(9)}  feed age ${ageH.padStart(5)} h  ${has ? "pool exists" : "pool to create"}`);
    if (!has) todo.push(t);
  }
  const calendarSet = exists && (await hook.calendar(cfg.CALENDAR.days[0])) !== 0n;
  log(`Calendar:   ${calendarSet ? "set" : `to set (${cfg.HOLIDAYS.length} holidays, ${cfg.EARLY_CLOSES.length} early closes)`}`);
  log(`Beta rules: fee 0.05% regular / 0.30% pre & after / 0.50% overnight / 1.00% closed; per swap max 50/25/25/10 USDG`);

  const work = !exists || !calendarSet || todo.length > 0;
  if (work && confirm && !fork) {
    if (!process.stdin.isTTY) throw new Error("Mainnet deploys must be confirmed in your own terminal.");
    const a = await ask(`This deploys an UNAUDITED hook and ${todo.length} pools on Robinhood Chain mainnet (gas only, no funds). Type yes to continue: `);
    if (a.toLowerCase() !== "yes") {
      log("Cancelled. Nothing was sent.");
      return null;
    }
  }

  let deployBlock = null;
  if (!exists) {
    const tx = await deployer.sendTransaction({ to: CREATE2_DEPLOYER, data: deployData(salt, initCode) });
    const rc = await tx.wait();
    deployBlock = rc.blockNumber;
    if ((await ethers.provider.getCode(address)) === "0x") throw new Error("Hook deployment failed.");
    log(`Deployed:   ${fork ? address : `${EXPLORER}/address/${address}`}`);
  }
  if (!calendarSet) {
    await (await hook.setCalendar(cfg.CALENDAR.days, cfg.CALENDAR.kinds)).wait();
    log("Calendar set.");
  }
  for (const t of todo) {
    const rc = await (await hook.createPool(t.token, t.feed)).wait();
    log(`  ${t.symbol.padEnd(6)} pool created (tx ${rc.hash.slice(0, 10)}…)`);
  }

  const pools = [];
  for (const t of cfg.TOKENS) {
    const k = await hook.poolKey(t.token);
    const id = await hook.poolOf(t.token);
    pools.push({
      symbol: t.symbol,
      name: t.name,
      token: t.token,
      decimals: 18,
      feed: t.feed,
      poolId: id,
      currency0: k.currency0,
      currency1: k.currency1,
      fee: Number(k.fee),
      tickSpacing: Number(k.tickSpacing),
      hooks: k.hooks,
    });
  }
  const info = {
    network: "mainnet",
    chainId: 4663,
    hook: address,
    salt,
    version: Number(await hook.VERSION()),
    owner: await hook.owner(),
    poolManager: cfg.POOL_MANAGER,
    usdg: cfg.USDG,
    deployBlock,
    updatedAt: new Date().toISOString(),
    pools,
  };

  if (record && !fork) {
    const depFile = path.join(ROOT, "deployments", "mainnet.json");
    const dep = fs.existsSync(depFile) ? JSON.parse(fs.readFileSync(depFile, "utf8")) : {};
    dep.RetraPools = { ...info, deployBlock: deployBlock ?? (dep.RetraPools && dep.RetraPools.deployBlock) ?? null };
    fs.writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
    const appFile = path.join(ROOT, "..", "app", "retra-pools.json");
    fs.writeFileSync(appFile, JSON.stringify({ ...dep.RetraPools }, null, 2) + "\n");
    log(`Saved:      ${depFile}`);
    log(`Saved:      ${appFile}`);
  }
  return { hook, address, pools, info };
}

module.exports = { deployPools };

if (require.main === module) {
  deployPools().catch((e) => {
    console.error(e.shortMessage || e.message);
    process.exitCode = 1;
  });
}
