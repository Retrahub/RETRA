/* RETRA beginner guide: open-in-wallet links, add network, add tokens */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const CHAIN = {
    chainId: "0x1237", // 4663
    chainName: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"],
    blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
  };
  const W = window.RETRA_WALLET_LINKS;
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  /* ---------- open RETRA's Swap inside a wallet app (phones) ---------- */
  const swapUrl = new URL("../app/#swap", location.href).href;
  const linksBox = $("#walletLinks");
  if (W && linksBox) {
    linksBox.innerHTML = W.links(swapUrl)
      .map((l) => `<a class="btn btn--ghost" href="${esc(l.href)}" rel="noopener">Open in ${esc(l.name)}</a>`)
      .join("");
  }

  /* ---------- add / switch to Robinhood Chain ---------- */
  const say = (el, text) => el && (el.textContent = text);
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
      return "No wallet found in this browser. On a phone, use the “Open in …” buttons in step 1.";
    if (e && e.code === 4001) return "You cancelled the request in your wallet.";
    return "The wallet did not accept the request: " + ((e && (e.shortMessage || e.message)) || "unknown error");
  }
  const addBtn = $("#addChainBtn");
  addBtn.addEventListener("click", async () => {
    addBtn.disabled = true;
    say($("#addChainMsg"), "Check your wallet…");
    try {
      await ensureChain();
      say($("#addChainMsg"), "✓ Your wallet is on Robinhood Chain.");
    } catch (e) {
      say($("#addChainMsg"), errorText(e));
    } finally {
      addBtn.disabled = false;
    }
  });

  /* ---------- token list (same list the Swap tab uses) ---------- */
  const list = $("#tokenList");
  const tokenMsg = $("#tokenMsg");
  fetch("../app/pools.json?v=6")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then((data) => {
      const tokens = [{ symbol: data.usdg.symbol, name: "USD stablecoin", address: data.usdg.address, decimals: data.usdg.decimals }]
        .concat(data.tokens.map((t) => ({ symbol: t.symbol, name: t.name, address: t.address, decimals: t.decimals })));
      list.innerHTML = tokens
        .map(
          (t, i) => `<div class="token-item">
            <div><b>${esc(t.symbol)}</b><small>${esc(t.name)} · ${esc(t.address.slice(0, 6))}…${esc(t.address.slice(-4))}</small></div>
            <span>
              <button type="button" class="btn btn--ghost btn--sm" data-copy="${i}" title="Copy the token address">Copy</button>
              <button type="button" class="btn btn--ghost btn--sm" data-add="${i}" title="Add to your wallet">Add</button>
            </span>
          </div>`
        )
        .join("");
      list.addEventListener("click", async (ev) => {
        const btn = ev.target.closest("button");
        if (!btn) return;
        const t = tokens[Number(btn.dataset.copy ?? btn.dataset.add)];
        if (!t) return;
        if (btn.dataset.copy !== undefined) {
          try {
            await navigator.clipboard.writeText(t.address);
            say(tokenMsg, `Copied the ${t.symbol} address: ${t.address}`);
          } catch (e) {
            say(tokenMsg, `${t.symbol} address: ${t.address}`);
          }
          return;
        }
        btn.disabled = true;
        try {
          await ensureChain();
          const added = await window.ethereum.request({
            method: "wallet_watchAsset",
            params: { type: "ERC20", options: { address: t.address, symbol: t.symbol, decimals: t.decimals } },
          });
          say(tokenMsg, added === false ? `${t.symbol} was not added.` : `✓ ${t.symbol} is in your wallet's token list.`);
        } catch (e) {
          say(tokenMsg, errorText(e));
        } finally {
          btn.disabled = false;
        }
      });
    })
    .catch(() => say(tokenMsg, "The token list could not be loaded. Refresh the page to try again."));
})();
