// Loaded in the <head> of every RETRA page.
// 1. One RETRA address: GitHub Pages serves a copy of the site, so visitors who land there are sent to the main
//    address, retrahub.netlify.app, on the same page. Old links keep working.
// 2. A cookie-free page view for RETRA's own visitor counter (see terms/#privacy): only the page path is sent, only
//    on the live site, and not when the browser asks not to be tracked (Do Not Track / Global Privacy Control).
(function () {
  if (location.hostname === "retrahub.github.io") {
    var path = location.pathname.replace(/^\/RETRA(?=\/|$)/, "") || "/";
    location.replace("https://retrahub.netlify.app" + path + location.search + location.hash);
    return;
  }
  if (location.hostname !== "retrahub.netlify.app") return;
  if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true) return;
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon("https://retra-api.retra-api.workers.dev/hit", JSON.stringify({ p: location.pathname }));
    }
  } catch (e) {
    /* a lost page view doesn't matter */
  }
})();
