/*
 * RETRA: "open this page inside a wallet app" links for phones.
 * Mobile browsers (Chrome, Safari) have no wallet built in, so a phone user opens RETRA
 * in the browser that lives inside their wallet app instead. Used by app/ and guide/.
 */
(function () {
  "use strict";
  // Full page URL → deep links that open it in each wallet's built-in browser.
  function links(url) {
    const u = String(url || location.href);
    const noProto = u.replace(/^https?:\/\//i, "");
    return [
      {
        id: "okx",
        name: "OKX Wallet",
        href: "https://www.okx.com/download?deeplink=" + encodeURIComponent("okx://wallet/dapp/url?dappUrl=" + encodeURIComponent(u)),
      },
      { id: "metamask", name: "MetaMask", href: "https://metamask.app.link/dapp/" + noProto },
    ];
  }
  const isMobile = () =>
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "") ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent || ""));
  const hasWallet = () => typeof window.ethereum !== "undefined";
  window.RETRA_WALLET_LINKS = { links, isMobile, hasWallet };
})();
