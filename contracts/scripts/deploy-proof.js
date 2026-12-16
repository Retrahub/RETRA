// Deploys RetraProof (USDG bounty escrow) with the deployer key from contracts/.env.
//   npm run deploy:testnet   Robinhood Chain Testnet: also deploys a worthless test USDG (tUSDG, with a faucet)
//   npm run deploy:mainnet   Robinhood Chain mainnet: real USDG, asks you to type yes
// The deployer becomes owner and fee treasury (fee starts at 0). Hand ownership to a Safe later.
// Optional: RETRA_MAX_BOUNTY=100 sets the per-bounty cap in whole USDG.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ask } = require("./lib/common");

const { ethers } = hre;
const USDG_MAINNET = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // USDG (Paxos) on Robinhood Chain, 6 decimals
const NETS = {
  4663: { key: "mainnet", explorer: "https://robinhoodchain.blockscout.com", defaultCap: 100 },
  46630: { key: "testnet", explorer: "https://explorer.testnet.chain.robinhood.com", defaultCap: 10_000 },
  31337: { key: "local", explorer: null, defaultCap: 10_000 },
};
const DEPLOY_DIR = path.join(__dirname, "..", "deployments");

function link(n, kind, value) {
  return n.explorer ? `${n.explorer}/${kind}/${value}` : value;
}

async function main() {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const n = NETS[chainId];
  if (!n) throw new Error(`Unknown chain ${chainId}. Use --network robinhoodTestnet or robinhood.`);

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error('No deployer key. Run "npm run key:set" first.');
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Network:   ${hre.network.name} (chain ${chainId})`);
  console.log(`Deployer:  ${deployer.address}  (${ethers.formatEther(balance)} ETH)`);
  if (balance === 0n) throw new Error("The deployer has no ETH for gas on this network.");

  const cap = Number(process.env.RETRA_MAX_BOUNTY || n.defaultCap);
  if (!(cap > 0)) throw new Error("RETRA_MAX_BOUNTY must be a positive number of USDG.");
  const maxBounty = ethers.parseUnits(String(cap), 6);

  // The settlement token.
  let usdgAddress;
  if (n.key === "mainnet") {
    const usdg = await ethers.getContractAt(
      ["function symbol() view returns (string)", "function decimals() view returns (uint8)"],
      USDG_MAINNET
    );
    const [symbol, decimals] = await Promise.all([usdg.symbol(), usdg.decimals()]);
    if (symbol !== "USDG" || Number(decimals) !== 6) throw new Error(`Unexpected token at ${USDG_MAINNET}: ${symbol}, ${decimals} decimals.`);
    usdgAddress = USDG_MAINNET;
    console.log(`USDG:      ${usdgAddress} (checked: ${symbol}, ${decimals} decimals)`);
  } else {
    const t = await ethers.deployContract("TestUSDG");
    await t.waitForDeployment();
    usdgAddress = await t.getAddress();
    console.log(`tUSDG:     ${usdgAddress} (test token, anyone can call faucet())`);
  }

  console.log(`Owner:     ${deployer.address} (also the fee treasury; fee starts at 0%)`);
  console.log(`Cap:       ${cap} USDG per bounty`);

  if (n.key === "mainnet") {
    if (!process.stdin.isTTY) throw new Error("Mainnet deploys must be confirmed in your own terminal.");
    const a = await ask("This deploys an UNAUDITED contract to Robinhood Chain mainnet with real ETH for gas. Type yes to continue: ");
    if (a.toLowerCase() !== "yes") {
      console.log("Cancelled. Nothing was sent.");
      return;
    }
  }

  const proof = await ethers.deployContract("RetraProof", [usdgAddress, deployer.address, deployer.address, maxBounty]);
  const receipt = await proof.deploymentTransaction().wait();
  const address = await proof.getAddress();
  console.log(`RetraProof: ${link(n, "address", address)}`);
  console.log(`Tx:         ${link(n, "tx", receipt.hash)}`);

  if (n.key === "local") return; // nothing to record for the in-memory chain

  const record = {
    network: n.key,
    chainId,
    RetraProof: address,
    version: Number(await proof.VERSION()),
    usdg: usdgAddress,
    testToken: n.key !== "mainnet",
    owner: deployer.address,
    treasury: deployer.address,
    maxBounty: cap,
    deployedAt: new Date().toISOString(),
    block: receipt.blockNumber,
    tx: receipt.hash,
  };
  fs.mkdirSync(DEPLOY_DIR, { recursive: true });
  const file = path.join(DEPLOY_DIR, `${n.key}.json`);
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  console.log(`Saved:      ${file}`);
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exitCode = 1;
});
