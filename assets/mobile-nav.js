/* On every page: the X link and the $RETRA address (from config.js), copy buttons, the "More" menu and the phone menu (☰). */
(function () {
  // X icon: a real link once config.js has the account; until then it only says "soon".
  var cfg = window.RETRA_CONFIG || {};
  var xUrl = String((cfg.links && cfg.links.x) || "").trim();
  document.querySelectorAll("[data-x]").forEach(function (a) {
    if (/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(xUrl)) {
      a.href = xUrl;
      a.target = "_blank";
      a.rel = "noopener";
    } else {
      a.title = "Our X account is coming soon";
      a.setAttribute("aria-label", "RETRA on X, coming soon");
    }
  });

  // $RETRA. Until config.js has a valid address the pages say it has not launched ([data-token-off]).
  // With an address, every page hides those, writes the "live" text into its [data-token-slot] and shows that one
  // official address. The "live" text is only here, not in the HTML, so no reader can see it before the launch.
  var ca = String(cfg.contractAddress || "").trim();
  var LIVE = {
    home:
      '<p class="lead lead--sm">$RETRA is live on Robinhood Chain. Compare the address before you trade: this is the only official one.</p>' +
      '<div class="cabar cabar--big"><span class="cabar__v mono" data-ca-value></span>' + caButtons() + '</div>' +
      '<div class="cells"><div><h3>One address</h3><p>Any other token called $RETRA is not ours. RETRA never messages you first.</p></div>' +
      '<div><h3>Fair launch</h3><p>Fixed supply, no presale and no owner functions. Check the contract yourself on the explorer.</p></div>' +
      '<div><h3>It can lose all its value</h3><p>RETRA has no income to share with holders, and the app works without the token. Only use money you can afford to lose.</p></div></div>',
    docs: '$RETRA is live on Robinhood Chain. This is its only official address: <code data-ca-value></code>. It can lose all its value, and RETRA works without it.',
    terms: '<strong>The $RETRA token</strong> is live on Robinhood Chain. This is its only official address: <code data-ca-value></code>. It can lose all its value, and RETRA works without it.',
    about: "So there is nothing to share with $RETRA holders.",
  };
  function caButtons() {
    return '<button type="button" class="btn btn--dark btn--xs" data-ca-copy>Copy</button><a class="btn btn--line btn--xs" data-ca-link target="_blank" rel="noopener">Explorer</a>';
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(ca)) {
    document.querySelectorAll("[data-token-off]").forEach(function (el) { el.hidden = true; });
    document.querySelectorAll("[data-token-slot]").forEach(function (el) {
      el.innerHTML = LIVE[el.getAttribute("data-token-slot")] || "";
      el.hidden = false;
    });
    document.querySelectorAll("[data-ca]").forEach(function (bar) { bar.insertAdjacentHTML("beforeend", caButtons()); });
    document.querySelectorAll("[data-ca-value]").forEach(function (el) { el.textContent = ca; });
    document.querySelectorAll("[data-ca-copy]").forEach(function (el) { el.setAttribute("data-copy-addr", ca); });
    document.querySelectorAll("[data-ca-link]").forEach(function (el) { el.href = "https://robinhoodchain.blockscout.com/token/" + ca; });
  }

  // Copy buttons: <button data-copy-addr="0x…">
  document.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-copy-addr]");
    if (!btn) return;
    var text = btn.getAttribute("data-copy-addr");
    var label = btn.getAttribute("data-label") || btn.textContent;
    btn.setAttribute("data-label", label);
    function say(t) { btn.textContent = t; setTimeout(function () { btn.textContent = label; }, 1800); }
    if (!navigator.clipboard) return window.prompt("Copy this address:", text);
    navigator.clipboard.writeText(text).then(function () { say("Copied"); }, function () { window.prompt("Copy this address:", text); });
  });

  // "More" in the header of a wide screen
  var more = document.querySelector(".nav-more");
  if (more) {
    var moreBtn = more.querySelector("button");
    var openMore = function (open) {
      more.classList.toggle("is-open", open);
      moreBtn.setAttribute("aria-expanded", String(open));
    };
    moreBtn.addEventListener("click", function () { openMore(!more.classList.contains("is-open")); });
    document.addEventListener("click", function (e) {
      if (!more.contains(e.target) || e.target.closest("a")) openMore(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && more.classList.contains("is-open")) { openMore(false); moreBtn.focus(); }
    });
    more.addEventListener("focusout", function (e) {
      if (e.relatedTarget && !more.contains(e.relatedTarget)) openMore(false);
    });
  }

  // The header gets a background once the page is scrolled (the home page's script.js does this itself).
  var nav = document.querySelector("header.nav");
  function stick() { nav.classList.toggle("is-stuck", window.scrollY > 24); }
  if (nav) { stick(); window.addEventListener("scroll", stick, { passive: true }); }

  var toggle = document.getElementById("navToggle");
  var links = document.getElementById("navLinks");
  if (!toggle || !links) return;
  var tabs = document.querySelector(".tabs"); // only in the app

  function setOpen(open) {
    links.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    if (open && tabs) {
      var current = tabs.querySelector('[aria-selected="true"]');
      links.querySelectorAll('a[href^="#"]').forEach(function (a) {
        a.classList.toggle("is-here", !!current && a.getAttribute("href") === current.getAttribute("href"));
      });
    }
  }

  toggle.addEventListener("click", function () { setOpen(!links.classList.contains("open")); });
  links.addEventListener("click", function (e) {
    var a = e.target.closest("a[href]");
    if (!a) return;
    setOpen(false);
    // In the app the tabs sit below the intro: bring the chosen one into view.
    if (tabs && a.getAttribute("href").charAt(0) === "#") {
      setTimeout(function () {
        tabs.scrollIntoView({ block: "start", behavior: "instant" });
        var current = tabs.querySelector('[aria-selected="true"]');
        if (current) tabs.scrollLeft = current.offsetLeft - tabs.offsetLeft - 16;
      }, 60);
    }
  });
  document.addEventListener("click", function (e) {
    if (links.classList.contains("open") && !links.contains(e.target) && !toggle.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && links.classList.contains("open")) { setOpen(false); toggle.focus(); }
  });
})();
