// Finds a CREATE2 salt that puts the RETRA hook at an address whose low 14 bits match its Uniswap v4 permissions
// (beforeInitialize, beforeSwap, afterSwap). Used by the tests and by the deploy script.
const { getCreate2Address, keccak256, toBeHex, zeroPadValue, concat } = require("ethers");

// The standard deterministic deployment proxy (same address on most EVM chains, present on Robinhood Chain).
const CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
// Its runtime code (69 bytes), for local test chains that don't have it.
const CREATE2_DEPLOYER_CODE =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

const BEFORE_INITIALIZE = 1n << 13n;
const BEFORE_SWAP = 1n << 7n;
const AFTER_SWAP = 1n << 6n;
const HOOK_FLAGS = BEFORE_INITIALIZE | BEFORE_SWAP | AFTER_SWAP;
const ALL_HOOK_MASK = (1n << 14n) - 1n;

function mineSalt(initCode, { deployer = CREATE2_DEPLOYER, flags = HOOK_FLAGS, start = 0n, max = 5_000_000n } = {}) {
  const codeHash = keccak256(initCode);
  for (let i = start; i < start + max; i++) {
    const salt = zeroPadValue(toBeHex(i), 32);
    const address = getCreate2Address(deployer, salt, codeHash);
    if ((BigInt(address) & ALL_HOOK_MASK) === flags) return { salt, address, tries: Number(i - start) + 1 };
  }
  throw new Error("No salt found in range; try another start.");
}

/** Calldata for the deterministic deployment proxy: salt followed by the init code. */
function deployData(salt, initCode) {
  return concat([salt, initCode]);
}

module.exports = { CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE, HOOK_FLAGS, ALL_HOOK_MASK, mineSalt, deployData };
