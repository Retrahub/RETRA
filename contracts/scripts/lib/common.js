// Shared helpers for the owner's command-line scripts (key, and later deploy).
// The private key lives only in contracts/.env (git-ignored, so never pushed and never served by GitHub Pages)
// and is never printed.
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { JsonRpcProvider, Network, Wallet, formatEther } = require("ethers");

const ROOT = path.join(__dirname, "..", "..");            // contracts/
const ENV_FILE = path.join(ROOT, ".env");
const KEY_NAME = "DEPLOYER_PRIVATE_KEY";

const NETS = {
  testnet: { key: "testnet", id: 46630, name: "Robinhood Chain Testnet", rpc: "https://rpc.testnet.chain.robinhood.com", explorer: "https://explorer.testnet.chain.robinhood.com" },
  mainnet: { key: "mainnet", id: 4663, name: "Robinhood Chain (mainnet, real ETH)", rpc: "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com", main: true }
};

function loadEnv() { try { process.loadEnvFile(ENV_FILE); } catch (e) { /* no .env yet */ } }

function provider(n) { return new JsonRpcProvider(n.rpc, Network.from(n.id), { staticNetwork: true }); }

/** The deployer wallet on network n, from contracts/.env. */
function signer(n) {
  const rpc = provider(n);
  loadEnv();
  const key = String(process.env[KEY_NAME] || "").trim();
  if (!key) throw new Error(`No private key yet. Run "npm run key:set" (use a wallet you already have) or "npm run key:new" (make a new one).`);
  let wallet;
  try { wallet = new Wallet(key.startsWith("0x") ? key : "0x" + key, rpc); } catch (e) { throw new Error(`${KEY_NAME} in contracts/.env is not a valid private key. Run "npm run key:set" again.`); }
  return { rpc, wallet };
}

/** Writes or replaces DEPLOYER_PRIVATE_KEY in contracts/.env, keeping any other lines. */
function saveKey(privateKey) {
  let text = "";
  try { text = fs.readFileSync(ENV_FILE, "utf8"); } catch (e) { /* new file */ }
  const line = `${KEY_NAME}=${privateKey}`;
  const re = new RegExp(`^\\s*${KEY_NAME}\\s*=.*$`, "m");
  text = re.test(text) ? text.replace(re, line) : (text && !text.endsWith("\n") ? text + "\n" : text) + line + "\n";
  fs.writeFileSync(ENV_FILE, text, { mode: 0o600 });
}
function hasKey() { loadEnv(); return !!String(process.env[KEY_NAME] || "").trim(); }

/** The key scripts only run in the owner's own terminal, never from a tool or a pipe. */
function needTerminal(what) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(`${what} must be run by you, in your own terminal (PowerShell or the Terminal panel), not by a tool or a pipe.`);
    process.exit(1);
  }
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => { rl.close(); resolve(a.trim()); });
  });
}

/** Asks without echoing what is typed (for the private key). */
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let shown = false;
    rl._writeToOutput = function (s) { if (!shown) { rl.output.write(s); shown = true; } else if (s === "\r\n" || s === "\n" || s === "\r") rl.output.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write("\n"); resolve(a.trim()); });
  });
}

function eth(wei) { return formatEther(wei) + " ETH"; }

module.exports = { NETS, ENV_FILE, KEY_NAME, loadEnv, provider, signer, saveKey, hasKey, needTerminal, ask, askHidden, eth };
