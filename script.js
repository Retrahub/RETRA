/* RETRA home page: what the pools' hook is doing now (assets/sessions.js), latest callout, links from config.js */
(() => {
  "use strict";
  document.documentElement.classList.add("js");

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const CFG = window.RETRA_CONFIG || {};

  /* ---------- links (config.js; the $RETRA address is in assets/mobile-nav.js) ---------- */
  const links = CFG.links || {};
  $$("[data-link]").forEach((a) => {
    const url = String(links[a.dataset.link] || "").trim();
    if (!url) {
      // community links without a URL are hidden; others keep the address in the page
      if (a.hasAttribute("data-optional")) a.hidden = true;
      return;
    }
    a.href = url;
    if (/^https?:\/\//i.test(url)) {
      a.target = "_blank";
      a.rel = "noopener";
    }
  });
  const socialCol = $("#socialCol");
  if (socialCol) socialCol.hidden = !$$("a[data-optional]", socialCol).some((a) => !a.hidden);

  /* ---------- visitor stats (Cloudflare Web Analytics, cookie-free; off until config.js has a token) ---------- */
  const cfToken = String(CFG.analyticsToken || "").trim();
  if (/^[a-f0-9]{32}$/i.test(cfToken)) {
    const beacon = document.createElement("script");
    beacon.defer = true;
    beacon.src = "https://static.cloudflareinsights.com/beacon.min.js";
    beacon.setAttribute("data-cf-beacon", JSON.stringify({ token: cfToken }));
    document.head.appendChild(beacon);
  }

  $("#year").textContent = new Date().getFullYear();

  /* ---------- reveal on scroll ---------- */
  const io = new IntersectionObserver(
    (entries) =>
      entries.forEach((en) => {
        if (en.isIntersecting) {
          en.target.classList.add("in-view");
          io.unobserve(en.target);
        }
      }),
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
  );
  $$(".reveal").forEach((el) => io.observe(el));

  /* ---------- nav background, reading progress ---------- */
  const nav = $(".nav");
  const bar = $("#progress");
  const onScroll = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    nav.classList.toggle("is-stuck", scrollY > 24);
    bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
  };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll);
  onScroll();

  /* ---------- screens of the app ---------- */
  const tabs = $$('[role="tab"]');
  const showTab = (tab) =>
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const pane = $("#" + t.getAttribute("aria-controls"));
      pane.hidden = !on;
      const video = $("video", pane);
      if (video && !on) video.pause();
    });
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => showTab(t));
    t.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      showTab(next);
      next.focus();
    });
  });

  /* ---------- the hook card ---------- */
  const S = window.RETRA_SESSIONS;
  const TEXT = {
    regular: "New York is open. Lowest fee, largest swaps.",
    pre: "Before the opening bell. The pool charges more and allows half the swap size.",
    post: "After the closing bell. Same rules as pre-market.",
    overnight: "The exchange is shut for the night. The pool still trades, at a higher fee.",
    closed: "Weekend or holiday. Highest fee, smallest swaps.",
  };
  // the clock in the hero shows New York time
  function renderClock(n) {
    $("#charmHour").setAttribute("transform", `rotate(${(n.hh % 12) * 30 + n.mm / 2} 160 92)`);
    $("#charmMin").setAttribute("transform", `rotate(${n.mm * 6} 160 92)`);
    // Clock hands alone repeat every 12 hours and could be read as another time zone.
    $("#charmTime").textContent = `${n.hh % 12 || 12}:${String(n.mm).padStart(2, "0")} ${n.hh < 12 ? "AM" : "PM"}`;
  }
  // fees and limits in the cost cards: the page has the deployed defaults, the contract's values replace them
  const usdg = (v) => `${v} USDG`;
  const FMT = { fee: S.fmtFee, cap: usdg, windowCap: usdg, band: (v) => (v ? `±${v}%` : "any distance") };
  function renderRules() {
    $$("[data-rule]").forEach((el) => {
      const [key, field] = el.dataset.rule.split(".");
      el.textContent = FMT[field](S.RULES[key][field]);
    });
  }
  $("#charmSec").style.animationDelay = `-${(Date.now() / 1000) % 60}s`;
  let picked = null; // hour the visitor dragged to, or null for now
  let pickedKey = null;
  const timeline = S.mountTimeline($("#hkTimeline"), {
    onPick: (hour, key) => {
      picked = hour;
      pickedKey = key;
      renderHook();
    },
  });

  function renderHook() {
    const now = new Date();
    const n = S.nyParts(now);
    renderClock(n);
    const calendar = S.sessionAt(n);
    const chain = S.last();
    // The hook falls back to the closed rules when the Chainlink price is too old, whatever the calendar says.
    const stale = !!chain && chain.stale && calendar !== "closed";
    const isNow = picked === null;
    const key = isNow ? (stale ? "closed" : calendar) : pickedKey;
    const r = S.RULES[key];
    $("#hkClock").textContent = `${picked === null ? "" : "Now "}${S.fmtHour(n.hh + n.mm / 60)}${picked === null ? " in New York" : ""}`;
    $("#hkWhen").textContent = isNow ? "The hook right now" : `The hook at ${S.fmtHour(picked)} in New York`;
    $("#hkBack").hidden = isNow;

    let text = TEXT[key];
    let name = r.name;
    if (isNow && chain && chain.paused) {
      name = "Paused";
      text = "Swaps in RETRA pools are paused. Withdrawing liquidity still works.";
    } else if (isNow && stale) {
      text = "The Chainlink price is too old, so the hook applies its closed-market rules.";
    } else if (isNow) {
      const next = calendar === "regular" ? S.nextChange(now) : S.nextChange(now, "regular");
      if (next) text += calendar === "regular" ? ` Closes in ${S.fmtDuration(next.at - now)}.` : ` Opens in ${S.fmtDuration(next.at - now)}, back to ${S.fmtFee(S.RULES.regular.fee)}.`;
    }
    $("#hkSession").textContent = name;
    $("#hkText").textContent = text;
    $("#hkFee").textContent = S.fmtFee(r.fee);
    $("#hkCap").textContent = `${r.cap} USDG`;
    $("#hkBand").textContent = r.band ? `±${r.band}%` : "Off";
    $("#hkSource").innerHTML = chain
      ? `Read from <a href="https://robinhoodchain.blockscout.com/address/${S.HOOK}" target="_blank" rel="noopener">the contract</a> at block ${chain.block.toLocaleString("en-US")}`
      : "From the exchange calendar";
  }
  renderHook();
  async function refreshHook() {
    if (document.hidden) return;
    try {
      await S.readHook();
      renderRules();
    } catch (e) {
      console.warn("RETRA: the hook can't be read right now, showing the calendar", e);
    }
    timeline.update();
    renderHook();
  }
  refreshHook();
  setInterval(refreshHook, 60000);
  setInterval(() => {
    timeline.update();
    renderHook();
  }, 20000);
  $("#hkBack").addEventListener("click", () => timeline.reset());

  /* ---------- latest callout (live, from the RETRA API) ---------- */
  function timeAgo(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });
    const steps = [[60, "second"], [3600, "minute", 60], [86400, "hour", 3600], [604800, "day", 86400], [Infinity, "week", 604800]];
    for (const [limit, unit, div = 1] of steps) if (Math.abs(s) < limit) return rtf.format(Math.round(s / div), unit);
    return "";
  }
  (async function loadLatest() {
    const p = $("#latestText");
    const api = String(CFG.api || "").replace(/\/+$/, "");
    try {
      const res = await fetch(`${api}/callouts?limit=1`, { signal: AbortSignal.timeout(10000), headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { items } = await res.json();
      const c = items[0];
      if (!c) return; // the text in the page still fits
      const usdgFirst = c.token0.symbol === "USDG";
      const pair = usdgFirst ? `${c.token1.symbol} / ${c.token0.symbol}` : `${c.token0.symbol} / ${c.token1.symbol}`;
      $("#latestTag").textContent = "Latest callout";
      p.textContent = `“${c.text}”`;
      const meta = document.createElement("span");
      meta.className = "latest__meta mono";
      meta.textContent = `${c.address.slice(0, 6)}…${c.address.slice(-4)} · ${pair} · ${timeAgo(c.createdAt)}`;
      p.after(meta);
    } catch (e) {
      console.warn("RETRA: no callouts right now, keeping the text in the page", e);
    }
  })();
})();

/* $RETRA on the home page: once config.js has the address, read supply, holders and price.
   Blockscout first; if it is down, the supply comes straight from the chain. Anything that fails stays hidden. */
(() => {
  "use strict";
  const ca = String((window.RETRA_CONFIG || {}).contractAddress || "").trim();
  const box = document.getElementById("tokStats");
  if (!box || !/^0x[0-9a-fA-F]{40}$/.test(ca)) return;
  const RPC = ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"];
  const num = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const big = (v) => (v >= 1e7 ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v) : num.format(v));

  const show = (id, text) => {
    const row = document.getElementById(id);
    if (!row || !text) return;
    row.querySelector("dd").textContent = text;
    row.hidden = false;
    box.hidden = false;
  };
  const units = (raw, dec) => {
    const v = BigInt(raw), d = 10n ** BigInt(dec);
    return Number(v / d) + Number(v % d) / Number(d);
  };
  const price = (p) => {
    const v = Number(p);
    if (!(v > 0)) return "";
    return "$" + (v >= 1 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.toPrecision(3));
  };
  const call = async (data) => {
    for (const url of RPC) {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: ca, data }, "latest"] }),
          signal: AbortSignal.timeout(6000),
        });
        const j = await r.json();
        if (j.result && j.result !== "0x") return j.result;
      } catch {}
    }
    return null;
  };

  (async () => {
    try {
      const r = await fetch(`https://robinhoodchain.blockscout.com/api/v2/tokens/${ca}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const t = await r.json();
        if (t.total_supply && t.decimals != null) show("tokSupply", big(units(t.total_supply, t.decimals)));
        const holders = t.holders_count ?? t.holders;
        if (holders != null && Number(holders) > 0) show("tokHolders", num.format(Number(holders)));
        show("tokPrice", price(t.exchange_rate));
      }
    } catch {}
    if (document.getElementById("tokSupply").hidden) {
      const [supply, dec] = await Promise.all([call("0x18160ddd"), call("0x313ce567")]);
      if (supply && dec) show("tokSupply", big(units(supply, Number(BigInt(dec)))));
    }
  })();
})();
