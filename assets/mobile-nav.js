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
  // With an address, every page hides those, shows [data-token-on], writes the "live" text into its [data-token-slot],
  // points [data-buy] at the token's Pons page (it trades on its Pons bonding curve, then on Uniswap v4 through Pons) and shows that one official address. The "live" text is only here, not in the HTML, so no reader can see it before the launch.
  var ca = String(cfg.contractAddress || "").trim();
  var LIVE = {
    docs: '$RETRA is live on Robinhood Chain. This is its only official address there: <code data-ca-value></code>. RETRA works without it.',
    terms: '<strong>The $RETRA token</strong> is live on Robinhood Chain. This is its only official address there: <code data-ca-value></code>. It can lose all its value, and RETRA works without it.',
  };
  function caButtons(kind) {
    return '<button type="button" class="btn btn--dark btn--xs" data-' + kind + '-copy>Copy</button><a class="btn btn--line btn--xs" data-' + kind + '-link target="_blank" rel="noopener">Explorer</a>';
  }
  // Writes one chain's address into its bars: [data-<kind>] gets the buttons, [data-<kind>-value] the address.
  function showAddress(kind, addr, explorer) {
    document.querySelectorAll("[data-" + kind + "]").forEach(function (bar) { bar.insertAdjacentHTML("beforeend", caButtons(kind)); });
    document.querySelectorAll("[data-" + kind + "-value]").forEach(function (el) { el.textContent = addr; });
    document.querySelectorAll("[data-" + kind + "-copy]").forEach(function (el) { el.setAttribute("data-copy-addr", addr); });
    document.querySelectorAll("[data-" + kind + "-link]").forEach(function (el) { el.href = explorer + addr; });
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(ca)) {
    document.querySelectorAll("[data-token-off]").forEach(function (el) { el.hidden = true; });
    document.querySelectorAll("[data-token-slot]").forEach(function (el) {
      el.innerHTML = LIVE[el.getAttribute("data-token-slot")] || "";
      el.hidden = false;
    });
    document.querySelectorAll("[data-token-on]").forEach(function (el) { el.hidden = false; });
    document.querySelectorAll("[data-buy]").forEach(function (el) {
      el.href = "https://ponsfamily.com/launchpad/" + ca.toLowerCase();
    });
    showAddress("ca", ca, "https://robinhoodchain.blockscout.com/token/");
  }

  // $RETRA on Elysium, a second token on a second chain. Same idea: [data-ely-off] until config.js has its address, [data-ely-on] after.
  var ely = String(cfg.contractAddressElysium || "").trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(ely)) {
    document.querySelectorAll("[data-ely-off]").forEach(function (el) { el.hidden = true; });
    document.querySelectorAll("[data-ely-on]").forEach(function (el) { el.hidden = false; });
    showAddress("ely", ely, "https://elysium.kinetiq.xyz/address/");
    var elyBuy = String(cfg.buyUrlElysium || "").trim();
    if (/^https:\/\//i.test(elyBuy)) {
      document.querySelectorAll("[data-ely-buy]").forEach(function (el) { el.href = elyBuy; el.hidden = false; });
    }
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
