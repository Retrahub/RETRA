// Shows the address of the saved deployer key and its balance on Robinhood Chain testnet and mainnet.
// Never shows the key itself.  npm run key:check
const { NETS, signer, eth } = require("./lib/common");

(async () => {
  for (const n of [NETS.testnet, NETS.mainnet]) {
    const { rpc, wallet } = signer(n);
    if (n === NETS.testnet) console.log(`Key address: ${wallet.address}`);
    let bal;
    try { bal = eth(await rpc.getBalance(wallet.address)); } catch (e) { bal = "network not answering"; }
    console.log(`${n.name.padEnd(36)} ${bal}`);
    rpc.destroy();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
