/* RETRA landing page: market clock, route quote demo, latest callout, language */
(() => {
  "use strict";
  document.documentElement.classList.add("js");

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const SVG = "http://www.w3.org/2000/svg";

  /* ---------- settings (config.js) + language state (i18n.js) ---------- */
  const CFG = window.RETRA_CONFIG || {};
  const I18N = window.RETRA_I18N || {};
  const UI_EN = {
    baseFee: "base fee",
    caMissing: "Contract address not announced yet",
    caCopied: "Contract address copied",
    prefilled: "Prefilled ✓",
    tailToast: "Demo: range prefilled. Review the size and sign in the app",
    tba: "To be announced",
    next: (name, dur) => `Next: ${name} in ${dur}`,
    best: "Best",
    split: (a, b, pa, pb, more) => `Split ${pa}% ${a} + ${pb}% ${b}: ${more} AAPL more than the best single pool.`,
    noSplit: "One pool is enough at this size.",
    latestNone: "No callouts yet. Be the first:",
    latestCta: "Open Callouts →",
    latestMore: "See the feed →",
    latestErr: "The feed can't be reached right now.",
  };
  let lang = "en";
  const langHooks = [];
  const onLang = (fn) => langHooks.push(fn);
  const ui = (k, ...a) => {
    const v = (lang === "id" && I18N.ui && I18N.ui[k]) || UI_EN[k];
    return typeof v === "function" ? v(...a) : v;
  };
  const localize = (group, key, base) =>
    lang === "id" && I18N[group] && I18N[group][key] ? { ...base, ...I18N[group][key] } : base;
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  /* ---------- toast ---------- */
  const toastEl = $("#toast");
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2400);
  }

  /* ---------- nav ---------- */
  const navToggle = $("#navToggle");
  const navLinks = $("#navLinks");
  navToggle.addEventListener("click", () => {
    const open = navLinks.classList.toggle("open");
    navToggle.setAttribute("aria-expanded", String(open));
  });
  $$("a", navLinks).forEach((a) =>
    a.addEventListener("click", () => {
      navLinks.classList.remove("open");
      navToggle.setAttribute("aria-expanded", "false");
    })
  );

  /* ---------- links + contract address (config.js) ---------- */
  const links = CFG.links || {};
  $$("[data-link]").forEach((a) => {
    const url = String(links[a.dataset.link] || "").trim();
    if (!url) return; // keep the on-page anchor as a placeholder
    a.href = url;
    if (/^https?:\/\//i.test(url)) {
      a.target = "_blank";
      a.rel = "noopener";
    }
  });
  const appUrl = String(links.app || "app/");

  const ca = String(CFG.contractAddress || "").trim();
  $("#caText").textContent = ca ? `${ca.slice(0, 6)}…${ca.slice(-4)}` : "TBA";
  onLang(() => ($("#tokenCa").textContent = ca || ui("tba")));
  $$("[data-copy-ca]").forEach((btn) =>
    btn.addEventListener("click", () => {
      if (!ca) return toast(ui("caMissing"));
      if (!navigator.clipboard) return toast(ca);
      navigator.clipboard.writeText(ca).then(() => toast(ui("caCopied")), () => toast(ca));
    })
  );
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

  // Runs fn once when el scrolls into view; if it is already on screen it keeps its resting state.
  function whenEntering(el, fn) {
    if (reduceMotion || !el) return;
    let first = true;
    const obs = new IntersectionObserver((entries) => {
      const en = entries[entries.length - 1];
      if (first) {
        first = false;
        if (en.isIntersecting) obs.disconnect();
        return;
      }
      if (en.isIntersecting) {
        obs.disconnect();
        fn();
      }
    });
    obs.observe(el);
  }

  /* =========================================================
     New York market sessions
     ========================================================= */
  const SESSIONS = {
    pre: { name: "Pre-market", fee: 0.3, flow: "Tighter", price: "Live external check", data: "Supported PRE feed · < 120 s", note: "Thinner books pay more. Per-swap and rolling caps tighten to protect LPs." },
    regular: { name: "Regular", fee: 0.05, flow: "Standard", price: "Live external check", data: "Verified regular feed · < 60 s", note: "Deepest liquidity, cheapest fee, standard limits." },
    post: { name: "After-hours", fee: 0.3, flow: "Tighter", price: "Live external check", data: "Supported POST feed · < 120 s", note: "Same rules as pre-market: higher fee, tighter caps." },
    overnight: { name: "Overnight", fee: 0.5, flow: "Tight", price: "Own market or checked", data: "Overnight feed · < 120 s", note: "Market-price pools keep trading. Checked pools step aside if the feed goes stale." },
    closed: { name: "Scheduled close", fee: 1.0, flow: "Finite budget", price: "Historical anchor", data: "Calendar-proven close", note: "One fixed budget per closure. It does not refill until a verified reopen." },
  };
  // NYSE full-day holidays (simplified calendar)
  const HOLIDAYS = new Set([
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
    "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
    "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  ]);
  const nyFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  });
  function nyParts(date) {
    const parts = nyFmt.formatToParts(date);
    const get = (t) => (parts.find((p) => p.type === t) || {}).value;
    const hh = Number(get("hour")) % 24;
    const mm = Number(get("minute"));
    return { date: `${get("year")}-${get("month")}-${get("day")}`, wd: get("weekday"), hh, mm, t: hh + mm / 60 };
  }
  function sessionAt(n) {
    if (HOLIDAYS.has(n.date) || n.wd === "Sat") return "closed";
    if (n.wd === "Sun" && n.t < 20) return "closed";
    if (n.wd === "Fri" && n.t >= 20) return "closed";
    if (n.t < 4) return "overnight";
    if (n.t < 9.5) return "pre";
    if (n.t < 16) return "regular";
    if (n.t < 20) return "post";
    return "overnight";
  }
  // Next session change, found by walking forward in quarter hours (New York offsets are whole hours).
  function nextChange(now) {
    const cur = sessionAt(nyParts(now));
    let t = new Date(Math.ceil(now.getTime() / 9e5) * 9e5);
    for (let i = 0; i < 4 * 24 * 6; i++) {
      const s = sessionAt(nyParts(t));
      if (s !== cur) return { session: s, at: t };
      t = new Date(t.getTime() + 9e5);
    }
    return null;
  }
  function fmtDuration(ms) {
    const mins = Math.max(1, Math.round(ms / 60000));
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    const U = lang === "id" ? { d: " hari", h: " jam", m: " mnt" } : { d: "d", h: "h", m: "m" };
    if (d) return `${d}${U.d} ${h}${U.h}`;
    if (h) return `${h}${U.h} ${m}${U.m}`;
    return `${m}${U.m}`;
  }
  const fmtFee = (f) => f.toFixed(2) + "%";

  /* ---------- clock ring ---------- */
  const ring = $("#clockRing");
  const C = 120;
  const R = 92;
  const polar = (h, r) => {
    const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  };
  function el(name, attrs) {
    const e = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  }
  let ringHand;
  (function drawRing() {
    if (!ring) return;
    ring.appendChild(el("circle", { cx: C, cy: C, r: R, class: "ring-track" }));
    const arcs = [
      [0, 4, "night"], [4, 9.5, "ext"], [9.5, 16, "regular"], [16, 20, "ext"], [20, 24, "night"],
    ];
    for (const [a, b, kind] of arcs) {
      const [x1, y1] = polar(a, R);
      const [x2, y2] = polar(b - 0.0001, R);
      const large = b - a > 12 ? 1 : 0;
      ring.appendChild(el("path", { d: `M ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2}`, class: `ring-arc ring-arc--${kind}` }));
    }
    for (const [h, label] of [[0, "00"], [6, "06"], [12, "12"], [18, "18"], [9.5, "9:30"], [16, "16"]]) {
      const [x, y] = polar(h, R + 21);
      const t = el("text", { x, y, class: "ring-tick", "text-anchor": "middle", "dominant-baseline": "middle" });
      t.textContent = label;
      ring.appendChild(t);
    }
    ringHand = el("g", { class: "ring-hand-g" });
    const [hx1, hy1] = polar(0, R - 13);
    const [hx2, hy2] = polar(0, R + 13);
    const [dx, dy] = polar(0, R);
    ringHand.appendChild(el("circle", { cx: dx, cy: dy, r: 11, class: "ring-dot--halo" }));
    ringHand.appendChild(el("line", { x1: hx1, y1: hy1, x2: hx2, y2: hy2, class: "ring-hand" }));
    ringHand.appendChild(el("circle", { cx: dx, cy: dy, r: 4, class: "ring-dot" }));
    ring.appendChild(ringHand);
  })();

  /* ---------- session panel + hero clock ---------- */
  const sessionBtns = $$(".session");
  let liveSession = null;
  let selectedSession = null;

  function showSession(key) {
    selectedSession = key;
    const s = localize("sessions", key, SESSIONS[key]);
    sessionBtns.forEach((b) => {
      const on = b.dataset.session === key;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    $("#sdFee").textContent = fmtFee(s.fee);
    $("#sdFeeBar").style.width = Math.max(5, s.fee * 100) + "%";
    $("#sdFlow").textContent = s.flow;
    $("#sdPrice").textContent = s.price;
    $("#sdData").textContent = s.data;
    $("#sdNote").textContent = s.note;
  }
  sessionBtns.forEach((b) => b.addEventListener("click", () => showSession(b.dataset.session)));

  function tickClock() {
    const now = new Date();
    const n = nyParts(now);
    const key = sessionAt(n);
    const s = localize("sessions", key, SESSIONS[key]);
    $("#nyClock").textContent = `${String(n.hh).padStart(2, "0")}:${String(n.mm).padStart(2, "0")} ET`;
    $("#heroSession").textContent = s.name;
    $("#heroFee").textContent = ui("baseFee") + " " + fmtFee(s.fee);
    $("#timelineNow").style.left = (n.t / 24) * 100 + "%";
    if (ringHand) ringHand.setAttribute("transform", `rotate(${(n.t / 24) * 360} ${C} ${C})`);
    if (ring) ring.classList.toggle("is-closed", key === "closed");
    const nx = nextChange(now);
    $("#clockNext").textContent = nx ? ui("next", localize("sessions", nx.session, SESSIONS[nx.session]).name, fmtDuration(nx.at - now)) : "";
    if (key !== liveSession) {
      sessionBtns.forEach((b) => b.classList.toggle("is-now", b.dataset.session === key));
      if (liveSession === null) showSession(key);
      liveSession = key;
    }
  }
  tickClock();
  setInterval(tickClock, 20000);
  onLang(() => {
    tickClock();
    if (selectedSession) showSession(selectedSession);
  });

  /* =========================================================
     Swap: illustrative route quote (not live prices)
     ========================================================= */
  const VENUES = [
    { name: "Uniswap v4 · 0.05%", fee: 0.0005, price: 360.3, depth: 40000 },
    { name: "Uniswap v4 · 0.30%", fee: 0.003, price: 360.2, depth: 150000 },
    { name: "Uniswap v3 · 0.30%", fee: 0.003, price: 360.9, depth: 60000 },
  ];
  // AAPL out for `usd` USDG: price, fee and a simple depth-based price impact.
  const outFor = (v, usd) => (usd / v.price) * (1 - v.fee) * (v.depth / (v.depth + usd));
  let amount = 1000;

  function renderQuote() {
    const rows = $("#quoteRows");
    if (!rows) return;
    const outs = VENUES.map((v) => ({ v, out: outFor(v, amount) }));
    const max = Math.max(...outs.map((o) => o.out));
    rows.innerHTML = outs
      .map(({ v, out }) => {
        const best = out === max;
        return `<li class="qrow${best ? " qrow--best" : ""}">
          <span class="qrow__name">${esc(v.name)}${best ? ` <span class="tag tag--swap">${esc(ui("best"))}</span>` : ""}</span>
          <span class="qrow__out">${out.toFixed(4)} AAPL</span>
          <span class="qrow__bar"><span style="width:${((out / max) * 100).toFixed(1)}%"></span></span>
        </li>`;
      })
      .join("");

    // Can two pools together beat the best single pool?
    const ranked = [...outs].sort((a, b) => b.out - a.out);
    const [A, B] = [ranked[0].v, ranked[1].v];
    let bestSplit = { out: ranked[0].out, pa: 100 };
    for (let pa = 10; pa <= 90; pa += 10) {
      const o = outFor(A, (amount * pa) / 100) + outFor(B, (amount * (100 - pa)) / 100);
      if (o > bestSplit.out) bestSplit = { out: o, pa };
    }
    const gain = bestSplit.out - ranked[0].out;
    $("#quoteSplit").textContent =
      bestSplit.pa < 100 && gain / ranked[0].out > 0.0005
        ? ui("split", A.name, B.name, bestSplit.pa, 100 - bestSplit.pa, gain.toFixed(4))
        : ui("noSplit");
  }
  $$(".quote .seg-toggle button").forEach((b) =>
    b.addEventListener("click", () => {
      $$(".quote .seg-toggle button").forEach((x) => x.classList.toggle("is-active", x === b));
      amount = Number(b.dataset.amount);
      renderQuote();
    })
  );
  renderQuote();
  onLang(renderQuote);

  /* =========================================================
     Latest callout (live, from the RETRA API)
     ========================================================= */
  let latest = { state: "loading", item: null };
  function timeAgo(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
    const steps = [[60, "second"], [3600, "minute", 60], [86400, "hour", 3600], [604800, "day", 86400], [Infinity, "week", 604800]];
    for (const [limit, unit, div = 1] of steps) if (Math.abs(s) < limit) return rtf.format(Math.round(s / div), unit);
    return "";
  }
  function renderLatest() {
    const p = $("#latestText");
    if (!p) return;
    if (latest.state === "loading") return;
    if (latest.state === "error") {
      p.textContent = ui("latestErr");
      return;
    }
    if (!latest.item) {
      p.innerHTML = `${esc(ui("latestNone"))} <a href="${esc(appUrl)}">${esc(ui("latestCta"))}</a>`;
      return;
    }
    const c = latest.item;
    const who = `${c.address.slice(0, 6)}…${c.address.slice(-4)}`;
    p.innerHTML = `“${esc(c.text)}” <span class="muted mono">· ${esc(who)} · ${esc(c.token0.symbol)}/${esc(c.token1.symbol)} · ${esc(
      timeAgo(c.createdAt)
    )}</span> <a href="${esc(appUrl)}#feed">${esc(ui("latestMore"))}</a>`;
  }
  (async function loadLatest() {
    const api = String(CFG.api || "").replace(/\/+$/, "");
    if (!api) {
      latest = { state: "ok", item: null };
      return renderLatest();
    }
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      const res = await fetch(`${api}/callouts?limit=1`, { signal: ctl.signal, headers: { accept: "application/json" } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { items } = await res.json();
      latest = { state: "ok", item: items && items[0] ? items[0] : null };
    } catch (e) {
      latest = { state: "error", item: null };
    }
    renderLatest();
  })();
  onLang(renderLatest);

  /* =========================================================
     Canvas helpers + callout card + opening auction
     ========================================================= */
  const css = getComputedStyle(document.documentElement);
  const COL = {
    text: css.getPropertyValue("--text").trim() || "#f1eee8",
    callouts: css.getPropertyValue("--callouts").trim() || "#a594ff",
    line: css.getPropertyValue("--line-2").trim() || "#33333c",
    dim: css.getPropertyValue("--dim").trim() || "#6b6a72",
  };
  function fitCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }
  function alpha(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function roundBar(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
  }

  (function book() {
    const wrap = $("#bookBars");
    if (!wrap) return;
    const N = 30, lo = 340, hi = 355, clear = 349;
    for (let i = 0; i < N; i++) {
      const p = lo + (i / (N - 1)) * (hi - lo);
      const isBuy = i % 2 === 0;
      const matched = isBuy ? p >= clear - 0.25 : p <= clear + 0.25;
      const dist = Math.abs(p - clear) / (hi - lo);
      const hgt = 28 + (1 - dist) * 60 + ((i * 37) % 11) * 1.4;
      const b = document.createElement("span");
      b.className = `b ${isBuy ? "b--buy" : "b--sell"}${matched ? "" : " b--dim"}`;
      b.style.height = Math.min(100, hgt) + "%";
      b.style.setProperty("--d", i * 18 + "ms");
      wrap.appendChild(b);
    }
    const line = document.createElement("span");
    line.className = "clear";
    line.style.left = ((clear - lo) / (hi - lo)) * 100 + "%";
    wrap.appendChild(line);
    const bookEl = wrap.closest(".book");
    whenEntering(bookEl, () => bookEl.classList.add("animate"));
  })();

  (function calloutCard() {
    const canvas = $("#calloutCanvas");
    if (!canvas) return;
    let dims = fitCanvas(canvas);
    const N = 32, ACTIVE = 22, RANGE = 14;
    const exactStart = 6;
    const shapeStart = ACTIVE - RANGE;
    let offset = exactStart;
    let target = exactStart;
    const pool = Array.from({ length: N }, (_, i) => {
      const d = (i - ACTIVE) / 12;
      return 0.18 + Math.exp(-d * d) * 0.32 + ((i * 53) % 7) * 0.012;
    });

    function draw() {
      const { ctx, w, h } = dims;
      ctx.clearRect(0, 0, w, h);
      const gap = 3;
      const bw = (w - gap * (N - 1)) / N;
      const base = h - 16;
      for (let i = 0; i < N; i++) {
        const bh = pool[i] * (base - 8);
        ctx.fillStyle = alpha(COL.line, 0.9);
        roundBar(ctx, i * (bw + gap), base - bh, bw, bh, 2);
      }
      for (let k = 0; k < RANGE; k++) {
        const d = (k - (RANGE - 1) / 2) / (RANGE / 2);
        const bh = (0.25 + Math.exp(-d * d * 1.6) * 0.65) * (base - 8);
        ctx.fillStyle = alpha(COL.callouts, 0.85);
        roundBar(ctx, (offset + k) * (bw + gap), base - bh, bw, bh, 2);
      }
      const ax = ACTIVE * (bw + gap);
      ctx.fillStyle = COL.text;
      roundBar(ctx, ax, 6, bw, base - 6, 2);
      ctx.fillStyle = alpha(COL.line, 1);
      ctx.fillRect(0, base, w, 1);
      ctx.font = "500 10px 'Geist Mono', monospace";
      ctx.fillStyle = COL.dim;
      ctx.textAlign = "left";
      ctx.fillText("RANGE · 14 BINS", 0, h - 2);
      ctx.textAlign = "right";
      ctx.fillStyle = COL.text;
      ctx.fillText("ACTIVE", ax - 4, 14);
      if (Math.abs(offset - target) > 0.01) {
        offset += (target - offset) * (reduceMotion ? 1 : 0.14);
        requestAnimationFrame(draw);
      } else offset = target;
    }

    const notes = {
      exact: "Prefills the caller's 14 bins. You choose the size and sign.",
      shape: "Same 14-bin curve, re-anchored just under the active bin. You choose the size and sign.",
    };
    let tailMode = "exact";
    const noteFor = (mode) => (lang === "id" && I18N.tail && I18N.tail[mode]) || notes[mode];
    $$(".callout .seg-toggle button").forEach((btn) =>
      btn.addEventListener("click", () => {
        $$(".callout .seg-toggle button").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-selected", String(on));
        });
        tailMode = btn.dataset.tail;
        target = tailMode === "shape" ? shapeStart : exactStart;
        $("#tailNote").textContent = noteFor(tailMode);
        requestAnimationFrame(draw);
      })
    );
    onLang(() => ($("#tailNote").textContent = noteFor(tailMode)));
    const tailBtn = $("#tailBtn");
    tailBtn.addEventListener("click", () => {
      tailBtn.textContent = ui("prefilled");
      toast(ui("tailToast"));
      setTimeout(() => (tailBtn.textContent = "Tail"), 2200);
    });
    window.addEventListener("resize", () => {
      dims = fitCanvas(canvas);
      draw();
    });
    draw();
  })();

  /* =========================================================
     Language (EN / ID)
     Swaps every static text node that has an entry in RETRA_I18N.text,
     then lets each module redraw the text it writes at runtime.
     ========================================================= */
  (function language() {
    const dict = I18N.text || {};
    const norm = (s) => s.replace(/\s+/g, " ").trim();
    const nodes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest("script, style, #quoteRows, #quoteSplit, #latestText, #heroSession, #heroFee, #clockNext, #nyClock")) continue;
      const key = norm(n.nodeValue);
      if (!key || !dict[key]) continue;
      const v = n.nodeValue;
      nodes.push({ n, en: v, id: v.match(/^\s*/)[0] + dict[key] + v.match(/\s*$/)[0] });
    }
    const buttons = $$(".lang button");
    function setLang(next) {
      lang = next === "id" ? "id" : "en";
      document.documentElement.lang = lang;
      nodes.forEach((o) => (o.n.nodeValue = o[lang]));
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
      langHooks.forEach((fn) => fn());
    }
    buttons.forEach((b) =>
      b.addEventListener("click", () => {
        setLang(b.dataset.lang);
        try {
          localStorage.setItem("retra-lang", lang);
        } catch (e) {
          /* storage unavailable: the choice just isn't remembered */
        }
      })
    );
    let initial = null;
    try {
      initial = localStorage.getItem("retra-lang");
    } catch (e) {
      initial = null;
    }
    if (initial !== "en" && initial !== "id") {
      const pref = CFG.defaultLanguage || "auto";
      initial = pref === "auto" ? (/^id\b/i.test(navigator.language || "") ? "id" : "en") : pref;
    }
    setLang(initial);
  })();
})();
