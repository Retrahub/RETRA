// Loaded in the <head> of every RETRA page.
// 1. One RETRA address: https://retrahub.app. The older addresses (retrahub.netlify.app, and GitHub Pages' copy at
//    retrahub.github.io/RETRA/) send visitors to the main address, on the same page. Old links keep working.
// 2. Never run inside another site's frame, so nobody can lay a fake page over RETRA's buttons.
// 3. Page errors are reported to the same server, without wallet addresses, so broken things get noticed.
// 4. A cookie-free page view for RETRA's own visitor counter (see terms/#privacy): only the page path is sent, only
//    on the live site, and not when the browser asks not to be tracked (Do Not Track / Global Privacy Control).
(function () {
  var HOST = "retrahub.app";
  var h = location.hostname;
  if (h === "retrahub.github.io" || h === "retrahub.netlify.app" || h === "www.retrahub.app") {
    var page = h === "retrahub.github.io" ? location.pathname.replace(/^\/RETRA(?=\/|$)/i, "") || "/" : location.pathname;
    location.replace("https://" + HOST + page + location.search + location.hash);
    return;
  }
  if (location.hostname !== HOST) return;
  if (window.top !== window.self) {
    document.documentElement.style.display = "none";
    try {
      window.top.location = location.href;
    } catch (e) {
      /* the other site blocks it: the page simply stays hidden */
    }
    return;
  }
  if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true) return;
  var API = "https://retra-api.retra-api.workers.dev";
  function send(path, data) {
    try {
      if (navigator.sendBeacon) navigator.sendBeacon(API + path, JSON.stringify(data));
    } catch (e) {
      /* a lost count doesn't matter */
    }
  }
  send("/hit", { p: location.pathname });

  var told = {};
  var left = 5; // per page view
  function report(text, where) {
    text = String(text || "");
    // Only RETRA's own code: wallet extensions throw errors into every page they run on.
    if (!text || (where && where.indexOf(location.origin) === -1) || /extension:\/\//.test(String(where))) return;
    text = text.replace(/0x[0-9a-f]{6,}/gi, "0x…").replace(/\d{6,}/g, "#").slice(0, 160);
    if (told[text] || !left--) return;
    told[text] = true;
    send("/err", { p: location.pathname, m: text });
  }
  addEventListener("error", function (e) {
    if (e.message && e.filename) report(e.message + " @ " + e.filename.replace(location.origin, "").split("?")[0] + ":" + e.lineno, e.filename);
  });
  addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    if (r && r.stack && r.code !== 4001) report("Promise: " + (r.shortMessage || r.message), r.stack);
  });
})();
