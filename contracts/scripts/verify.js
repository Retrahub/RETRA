// Verifies the deployed RetraProof source on Sourcify and on the chain's Blockscout explorer.
//   npm run verify            mainnet (default)
//   npm run verify -- testnet
// Uses Hardhat's own build (artifacts/build-info), trimmed to the files RetraProof is built from, so what is
// published is exactly what was deployed. Run "npm run compile" first if artifacts/ is missing.
const fs = require("fs");
const path = require("path");
const { AbiCoder } = require("ethers");

const NET = process.argv[2] || "mainnet";
const ROOT = path.join(__dirname, "..");
const SOURCE = "contracts/RetraProof.sol";
const NAME = "RetraProof";
const API = "https://sourcify.dev/server";
const EXPLORERS = { 4663: "https://robinhoodchain.blockscout.com", 46630: "https://explorer.testnet.chain.robinhood.com" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Blockscout's own verification (standard JSON input), so the explorer shows the source and a Read/Write tab. */
async function verifyOnBlockscout(dep, stdJsonInput, solcLongVersion) {
  const explorer = EXPLORERS[dep.chainId];
  const address = dep.RetraProof;
  const info = await fetch(`${explorer}/api/v2/smart-contracts/${address}`).then((r) => r.json()).catch(() => ({}));
  if (info.is_verified) return console.log(`Blockscout: already verified (${info.name}).`);

  const args = AbiCoder.defaultAbiCoder()
    .encode(["address", "address", "address", "uint256"], [dep.usdg, dep.owner, dep.treasury, BigInt(dep.maxBounty) * 1_000_000n])
    .slice(2);
  const form = new FormData();
  form.append("compiler_version", `v${solcLongVersion}`);
  form.append("contract_name", NAME);
  form.append("license_type", "mit");
  form.append("autodetect_constructor_args", "false");
  form.append("constructor_args", args);
  form.append("files[0]", new Blob([JSON.stringify(stdJsonInput)], { type: "application/json" }), "RetraProof.standard-input.json");
  // Keep a copy for verifying by hand in the explorer (Verify & publish → Solidity (Standard JSON input)).
  const dir = path.join(ROOT, "verify");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `RetraProof.${NET}.standard-input.json`);
  fs.writeFileSync(file, JSON.stringify(stdJsonInput));

  const res = await fetch(`${explorer}/api/v2/smart-contracts/${address}/verification/via/standard-input`, { method: "POST", body: form });
  const text = await res.text();
  if (res.status === 403) {
    console.log("Blockscout: blocked scripted requests (Cloudflare). Verify by hand instead:");
    console.log(`  ${explorer}/address/${address}/contract-verification`);
    console.log(`  License MIT · Method: Solidity (Standard JSON input) · Compiler v${solcLongVersion} · Contract name ${NAME}`);
    console.log(`  File: ${file}`);
    console.log(`  Constructor args (if not detected): ${args}`);
    return;
  }
  if (!res.ok) throw new Error(`Blockscout submit failed: ${res.status} ${text.slice(0, 300)}`);
  console.log("Blockscout: submitted,", text.slice(0, 200));

  for (let i = 0; i < 30; i++) {
    await sleep(4000);
    const s = await fetch(`${explorer}/api/v2/smart-contracts/${address}`).then((r) => r.json()).catch(() => ({}));
    if (s.is_verified) return console.log(`Blockscout: verified (${s.name}). ${explorer}/address/${address}?tab=contract`);
  }
  console.log(`Blockscout: still processing; check ${explorer}/address/${address}?tab=contract`);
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
  const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", `${NET}.json`), "utf8"));
  const { chainId, RetraProof: address } = dep;
  console.log(`Verifying ${NAME} at ${address} on chain ${chainId}`);

  const { build, metadata } = buildFor(SOURCE, NAME);
  const used = Object.keys(metadata.sources);
  const sources = Object.fromEntries(used.map((k) => [k, build.input.sources[k]]));
  const stdJsonInput = { language: build.input.language, sources, settings: build.input.settings };
  console.log(`Compiler ${build.solcLongVersion}, ${used.length} source files`);

  const check = await fetch(`${API}/v2/contract/${chainId}/${address}`).then((r) => r.json()).catch(() => null);
  if (check && check.match) {
    console.log(`Sourcify: already verified (${check.match}).`);
    return verifyOnBlockscout(dep, stdJsonInput, build.solcLongVersion);
  }

  const res = await fetch(`${API}/v2/verify/${chainId}/${address}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ stdJsonInput, compilerVersion: build.solcLongVersion, contractIdentifier: `${SOURCE}:${NAME}` }),
  });
  const job = await res.json();
  if (!res.ok) throw new Error(`Submit failed: ${res.status} ${JSON.stringify(job).slice(0, 400)}`);
  console.log("Submitted, job", job.verificationId);

  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    const s = await fetch(`${API}/v2/verify/${job.verificationId}`).then((r) => r.json());
    if (s.isJobCompleted) {
      if (s.error) throw new Error(`Verification failed: ${JSON.stringify(s.error).slice(0, 400)}`);
      console.log(`Sourcify: verified, ${s.contract && s.contract.match}. https://repo.sourcify.dev/${chainId}/${address}`);
      return verifyOnBlockscout(dep, stdJsonInput, build.solcLongVersion);
    }
  }
  console.log("Still running; check later at", `${API}/v2/contract/${chainId}/${address}`);
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
