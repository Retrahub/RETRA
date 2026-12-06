// RETRA contracts: build, test and deploy setup.
// The deployer key lives only in contracts/.env, which is git-ignored, so it never reaches GitHub or GitHub Pages.
// Set it with "npm run key:set" (a wallet you already have) or "npm run key:new" (a new wallet). It is never printed.
// The website never needs a key: visitors sign with their own wallets.
require("@nomicfoundation/hardhat-ethers");
try { process.loadEnvFile(require("path").join(__dirname, ".env")); } catch (e) { /* no .env yet */ }
const key = String(process.env.DEPLOYER_PRIVATE_KEY || "").trim();
const accounts = key ? [key.startsWith("0x") ? key : "0x" + key] : [];

module.exports = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // Uniswap v4 (already live on Robinhood Chain) needs Cancun opcodes, so RETRA's hooks can use them too.
      evmVersion: "cancun"
    }
  },
  networks: {
    // FORK=1 runs the in-memory chain as a copy of Robinhood Chain mainnet (npm run fork:pools). Test accounts only.
    hardhat: process.env.FORK
      ? {
          forking: { url: process.env.FORK_RPC || "https://rpc.mainnet.chain.robinhood.com" },
          chains: { 4663: { hardforkHistory: { cancun: 0 } } }
        }
      : {},
    robinhoodTestnet: { url: "https://rpc.testnet.chain.robinhood.com", chainId: 46630, accounts },
    robinhood: { url: "https://rpc.mainnet.chain.robinhood.com", chainId: 4663, accounts }
  }
};
