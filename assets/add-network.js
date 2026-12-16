/*
 * RETRA: adds Robinhood Chain to the visitor's wallet, or switches to it. Used by the home page and the guide.
 * <button data-add-network="idOfTheMessageElement">
 */
(() => {
  "use strict";
  const CHAIN = {
    chainId: "0x1237", // 4663
    chainName: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"],
    blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
  };
  async function ensureChain() {
    const eth = window.ethereum;
    if (!eth) throw new Error("nowallet");
    await eth.request({ method: "eth_requestAccounts" });
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.chainId }] });
    } catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not been added|unknown chain/i.test(e.message || ""))) {
        await eth.request({ method: "wallet_addEthereumChain", params: [CHAIN] });
      } else throw e;
    }
  }
  function errorText(e) {
    if (e && e.message === "nowallet")
      return "No wallet found in this browser. On a phone, open RETRA inside your wallet app; on a computer, install a wallet first.";
    if (e && e.code === 4001) return "You cancelled the request in your wallet.";
    if (e && e.code === -32002) return "Your wallet already has a request open. Open the wallet to finish or cancel it.";
    return "The wallet did not accept the request: " + ((e && (e.shortMessage || e.message)) || "unknown error");
  }
  document.querySelectorAll("[data-add-network]").forEach((btn) => {
    const out = document.getElementById(btn.dataset.addNetwork);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      out.textContent = "Check your wallet…";
      try {
        await ensureChain();
        out.textContent = "✓ Your wallet is on Robinhood Chain.";
      } catch (e) {
        out.textContent = errorText(e);
      } finally {
        btn.disabled = false;
      }
    });
  });
  window.RETRA_NETWORK = { ensureChain, errorText };
})();
