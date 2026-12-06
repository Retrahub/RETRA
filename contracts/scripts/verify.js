// Verifies deployed RETRA contracts on Sourcify and on the chain's Blockscout explorer.
//   npm run verify                    RetraProof on mainnet (default)
//   npm run verify -- mainnet pools   the RETRA Pools hook (RetraSessionHook) on mainnet
//   npm run verify -- testnet         RetraProof on testnet
// Uses Hardhat's own build (artifacts/build-info), trimmed to the files the contract is built from, so what is
// published is exactly what was deployed. Run "npm run compile" first if artifacts/ is missing.
const fs = require("fs");
const path = require("path");
const { AbiCoder } = require("ethers");

const NET = process.argv[2] || "mainnet";
const WHICH = (process.argv[3] || "proof").toLowerCase();
const ROOT = path.join(__dirname, "..");
const API = "https://sourcify.dev/server";
const EXPLORERS = { 4663: "https://robinhoodchain.blockscout.com", 46630: "https://explorer.testnet.chain.robinhood.com" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coder = AbiCoder.defaultAbiCoder();

/** What to verify: source file, contract name, address and constructor arguments, from the deployment record. */
const TARGETS = {
  proof: (dep) => ({
    source: "contracts/RetraProof.sol",
    name: "RetraProof",
    address: dep.RetraProof,
    args: coder.encode(["address", "address", "address", "uint256"], [dep.usdg, dep.owner, dep.treasury, BigInt(dep.maxBounty) * 1_000_000n]),
  }),
  pools: (dep) => {
    const p = dep.RetraPools;
    if (!p) throw new Error(`No RetraPools in deployments/${NET}.json.`);
    // The deployer was the owner passed to the constructor; ownership may have moved since, so read it from the record.
    const owner = p.constructorOwner || p.owner;
    return {
      source: "contracts/pools/RetraSessionHook.sol",
      name: "RetraSessionHook",
      address: p.hook,
      args: coder.encode(["address", "address", "address"], [p.poolManager, p.usdg, owner]),
    };
  },
};

/** Blockscout's own verification (standard JSON input), so the explorer shows the source and a Read/Write tab. */
async function verifyOnBlockscout(dep, t, stdJsonInput, solcLongVersion) {
  const explorer = EXPLORERS[dep.chainId];
  const args = t.args.slice(2);
  // Keep a copy for verifying by hand in the explorer (Verify & publish → Solidity (Standard JSON input)).
  const dir = path.join(ROOT, "verify");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${t.name}.${NET}.standard-input.json`);
  fs.writeFileSync(file, JSON.stringify(stdJsonInput));

  const info = await fetch(`${explorer}/api/v2/smart-contracts/${t.address}`).then((r) => r.json()).catch(() => ({}));
  if (info.is_verified) return console.log(`Blockscout: already verified (${info.name}).`);

  const form = new FormData();
  form.append("compiler_version", `v${solcLongVersion}`);
  form.append("contract_name", t.name);
  form.append("license_type", "mit");
  form.append("autodetect_constructor_args", "false");
  form.append("constructor_args", args);
  form.append("files[0]", new Blob([JSON.stringify(stdJsonInput)], { type: "application/json" }), path.basename(file));
  const res = await fetch(`${explorer}/api/v2/smart-contracts/${t.address}/verification/via/standard-input`, { method: "POST", body: form });
  const text = await res.text();
  if (res.status === 403) {
    console.log("Blockscout: blocked scripted requests (Cloudflare). Verify by hand instead:");
    console.log(`  ${explorer}/address/${t.address}/contract-verification`);
    console.log(`  License MIT · Method: Solidity (Standard JSON input) · Compiler v${solcLongVersion} · Contract name ${t.name}`);
    console.log(`  File: ${file}`);
    console.log(`  Constructor args (if not detected): ${args}`);
    return;
  }
  if (!res.ok) throw new Error(`Blockscout submit failed: ${res.status} ${text.slice(0, 300)}`);
  console.log("Blockscout: submitted,", text.slice(0, 200));

  for (let i = 0; i < 30; i++) {
    await sleep(4000);
    const s = await fetch(`${explorer}/api/v2/smart-contracts/${t.address}`).then((r) => r.json()).catch(() => ({}));
    if (s.is_verified) return console.log(`Blockscout: verified (${s.name}). ${explorer}/address/${t.address}?tab=contract`);
  }
  console.log(`Blockscout: still processing; check ${explorer}/address/${t.address}?tab=contract`);
}

function buildFor(source, name) {
  const dir = path.join(ROOT, "artifacts", "build-info");
  if (!fs.existsSync(dir)) throw new Error('No build yet. Run "npm run compile" first.');
  for (const f of fs.readdirSync(dir)) {
    const b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const c = b.output && b.output.contracts && b.output.contracts[source] && b.output.contracts[source][name];
    if (c) return { build: b, metadata: JSON.parse(c.metadata) };
  }
  throw new Error(`${source}:${name} is not in artifacts/build-info. Run "npm run compile".`);
}

(async () => {
  if (!TARGETS[WHICH]) throw new Error(`Unknown contract "${WHICH}". Use proof or pools.`);
  const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", `${NET}.json`), "utf8"));
  const t = TARGETS[WHICH](dep);
  const { chainId } = dep;
  console.log(`Verifying ${t.name} at ${t.address} on chain ${chainId}`);

  const { build, metadata } = buildFor(t.source, t.name);
  const used = Object.keys(metadata.sources);
  const sources = Object.fromEntries(used.map((k) => [k, build.input.sources[k]]));
  const stdJsonInput = { language: build.input.language, sources, settings: build.input.settings };
  console.log(`Compiler ${build.solcLongVersion}, ${used.length} source files`);

  const check = await fetch(`${API}/v2/contract/${chainId}/${t.address}`).then((r) => r.json()).catch(() => null);
  if (check && check.match) {
    console.log(`Sourcify: already verified (${check.match}).`);
    return verifyOnBlockscout(dep, t, stdJsonInput, build.solcLongVersion);
  }

  const res = await fetch(`${API}/v2/verify/${chainId}/${t.address}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ stdJsonInput, compilerVersion: build.solcLongVersion, contractIdentifier: `${t.source}:${t.name}` }),
  });
  const job = await res.json();
  if (!res.ok) throw new Error(`Submit failed: ${res.status} ${JSON.stringify(job).slice(0, 400)}`);
  console.log("Submitted, job", job.verificationId);

  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    const s = await fetch(`${API}/v2/verify/${job.verificationId}`).then((r) => r.json());
    if (s.isJobCompleted) {
      if (s.error) throw new Error(`Verification failed: ${JSON.stringify(s.error).slice(0, 400)}`);
      console.log(`Sourcify: verified, ${s.contract && s.contract.match}. https://repo.sourcify.dev/${chainId}/${t.address}`);
      return verifyOnBlockscout(dep, t, stdJsonInput, build.solcLongVersion);
    }
  }
  console.log("Still running; check later at", `${API}/v2/contract/${chainId}/${t.address}`);
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
