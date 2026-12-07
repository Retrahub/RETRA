// One RETRA address: GitHub Pages serves a copy of the site, so visitors who land there are sent to the main
// address, retrahub.netlify.app, on the same page. Old links keep working. Does nothing on Netlify or locally.
(function () {
  if (location.hostname !== "retrahub.github.io") return;
  var path = location.pathname.replace(/^\/RETRA(?=\/|$)/, "") || "/";
  location.replace("https://retrahub.netlify.app" + path + location.search + location.hash);
})();
