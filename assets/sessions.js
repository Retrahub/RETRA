/*
 * RETRA market hours, shared by the home page and the app's Swap tab (window.RETRA_SESSIONS).
 *   - the New York exchange sessions, with the same rules as the RETRA Pools hook (RetraSessionHook.sessionAt)
 *   - readHook(): what the hook applies right now, read from Robinhood Chain with plain eth_call requests
 *   - mountTimeline(): today's fee for every hour as a step chart; drag it to see any hour
 * RETRA pools trade around the clock: the session changes the fee, the caps and the price band. Never write that they
 * only work while New York is open.
 */
(function () {
  "use strict";

  // Defaults from the deployed hook; readHook() replaces them with the values stored on-chain.
  // order = the hook's enum: Closed 0, Overnight 1, PreMarket 2, Regular 3, AfterHours 4.
  var KEYS = ["closed", "overnight", "pre", "regular", "post"];
  var RULES = {
    pre: { name: "Pre-market", short: "Pre", fee: 0.3, cap: 25, windowCap: 250, band: 3 },
    regular: { name: "Regular hours", short: "Open", fee: 0.05, cap: 50, windowCap: 500, band: 2 },
    post: { name: "After-hours", short: "After", fee: 0.3, cap: 25, windowCap: 250, band: 3 },
    overnight: { name: "Overnight", short: "Night", fee: 0.5, cap: 25, windowCap: 250, band: 5 },
    closed: { name: "Closed", short: "Closed", fee: 1, cap: 10, windowCap: 100, band: 0 },
  };
  var HOOK = "0x5EAA678171BC8852A8b7F70999224E36e63A20c0";
  var AAPL = "af3d76f1834a1d425780943c99ea8a608f8a93f9";
  var RPCS = ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"];

  /* ---------- calendar ---------- */
  // NYSE full-day holidays and 13:00 closes, as in the hook's on-chain calendar.
  var HOLIDAYS = [
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
    "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
    "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  ];
  var EARLY_CLOSES = ["2026-12-24", "2027-11-26"];
  var nyFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  });
  function nyParts(date) {
    var get = {};
    nyFmt.formatToParts(date).forEach(function (p) { get[p.type] = p.value; });
    var hh = Number(get.hour) % 24;
    var mm = Number(get.minute);
    return { date: get.year + "-" + get.month + "-" + get.day, wd: get.weekday, hh: hh, mm: mm, t: hh + mm / 60 };
  }
  // A trading day runs from 20:00 New York time the evening before to 20:00 on the day, so the evening before a
  // weekend or holiday is already closed.
  function sessionAt(n) {
    var p = n.date.split("-").map(Number);
    var day = new Date(Date.UTC(p[0], p[1] - 1, p[2] + (n.t >= 20 ? 1 : 0)));
    var iso = day.toISOString().slice(0, 10);
    var wd = day.getUTCDay();
    if (wd === 0 || wd === 6 || HOLIDAYS.indexOf(iso) >= 0) return "closed";
    if (n.t >= 20 || n.t < 4) return "overnight";
    if (n.t < 9.5) return "pre";
    if (n.t < (EARLY_CLOSES.indexOf(iso) >= 0 ? 13 : 16)) return "regular";
    return "post";
  }
  var QUARTER = 9e5;
  /** The next moment a session starts: any other session, or the one named in `want`. */
  function nextChange(now, want) {
    var cur = sessionAt(nyParts(now));
    var t = Math.ceil((now.getTime() + 1) / QUARTER) * QUARTER; // New York offsets are whole hours
    var prev = cur;
    for (var i = 0; i < 4 * 24 * 7; i++, t += QUARTER) {
      var s = sessionAt(nyParts(new Date(t)));
      if (s !== prev && (!want || s === want)) return { session: s, at: new Date(t) };
      prev = s;
    }
    return null;
  }
  /** Today's sessions in New York: [{ from, to, session }] in hours. */
  function dayPlan(now) {
    var date = nyParts(now).date;
    var out = [];
    for (var q = 0; q < 96; q++) {
      var s = sessionAt({ date: date, t: q / 4 });
      var last = out[out.length - 1];
      if (last && last.session === s) last.to = (q + 1) / 4;
      else out.push({ from: q / 4, to: (q + 1) / 4, session: s });
    }
    return out;
  }

  /* ---------- formatting ---------- */
  function fmtDuration(ms) {
    var mins = Math.max(1, Math.round(ms / 60000));
    var d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    if (d) return d + "d " + h + "h";
    if (h) return h + "h " + m + "m";
    return m + "m";
  }
  function fmtFee(f) { return f.toFixed(2) + "%"; }
  function pad(n) { return String(n).padStart(2, "0"); }
  function fmtHour(t) { return pad(Math.floor(t) % 24) + ":" + pad(Math.round((t % 1) * 60)); }

  /* ---------- the hook, live ---------- */
  function word(n) { return n.toString(16).padStart(64, "0"); }
  function words(hex) { return (hex.slice(2).match(/.{64}/g) || []).map(function (w) { return BigInt("0x" + w); }); }
  var lastRead = null;
  /**
   * What the hook applies now: { session, stale, paused, block } and RULES updated from the chain.
   * Read for the AAPL pool; every RETRA pool shares the rules, only the price feed differs. Rejects when no RPC answers.
   */
  async function readHook() {
    var datas = ["0x645b8b1b" + AAPL.padStart(64, "0"), "0x5c975abb"] // status(address), paused()
      .concat(KEYS.map(function (k, i) { return "0x098a7937" + word(i); })); // rules(uint8)
    var body = datas.map(function (data, id) {
      return { jsonrpc: "2.0", id: id, method: "eth_call", params: [{ to: HOOK, data: data }, "latest"] };
    });
    body.push({ jsonrpc: "2.0", id: datas.length, method: "eth_blockNumber", params: [] });
    var err;
    for (var i = 0; i < RPCS.length; i++) {
      var ctl = new AbortController();
      var timer = setTimeout(function () { ctl.abort(); }, 8000);
      try {
        var res = await fetch(RPCS[i], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
        var list = await res.json();
        var by = {};
        list.forEach(function (x) { by[x.id] = x.result; });
        var st = words(by[0]);
        if (st.length < 6) throw new Error("bad answer");
        KEYS.forEach(function (k, n) {
          var r = words(by[2 + n]);
          if (r.length < 4) throw new Error("bad answer");
          RULES[k].fee = Number(r[0]) / 1e4;
          RULES[k].band = Number(r[1]) / 100;
          RULES[k].cap = Number(r[2]) / 1e6;
          RULES[k].windowCap = Number(r[3]) / 1e6;
        });
        lastRead = { session: KEYS[Number(st[0])], stale: st[1] === 1n, paused: words(by[1])[0] === 1n, block: Number(by[datas.length]), at: Date.now() };
        return lastRead;
      } catch (e) {
        err = e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw err;
  }

  /* ---------- timeline ---------- */
  /**
   * Today's LP fee hour by hour. The bars are as tall as the fee, so regular hours are the valley.
   * opts.onPick(hour|null, sessionKey): the visitor dragged to an hour, or went back to now (null).
   * Returns { update(), reset() }.
   */
  function mountTimeline(root, opts) {
    opts = opts || {};
    root.classList.add("daybar");
    root.innerHTML =
      '<div class="daybar__plot"><div class="daybar__segs" aria-hidden="true"></div>' +
      '<span class="daybar__now" aria-hidden="true"><i>now</i></span><span class="daybar__at" aria-hidden="true" hidden></span>' +
      '<input class="daybar__input" type="range" min="0" max="95" step="1" aria-label="Hour in New York: shows the fee the hook charges then" /></div>' +
      '<div class="daybar__ticks mono" aria-hidden="true"></div>';
    var segs = root.querySelector(".daybar__segs");
    var nowEl = root.querySelector(".daybar__now");
    var atEl = root.querySelector(".daybar__at");
    var input = root.querySelector(".daybar__input");
    var ticks = root.querySelector(".daybar__ticks");
    var picked = null;

    function draw() {
      var now = new Date();
      var n = nyParts(now);
      var plan = dayPlan(now);
      var max = Math.max.apply(null, plan.map(function (p) { return RULES[p.session].fee; }).concat(0.5));
      segs.innerHTML = plan.map(function (p) {
        var r = RULES[p.session];
        var here = (picked === null ? n.t : picked) >= p.from && (picked === null ? n.t : picked) < p.to;
        return '<span class="dseg dseg--' + p.session + (here ? " is-here" : "") + '" style="left:' + (p.from / 24) * 100 + "%;width:" + ((p.to - p.from) / 24) * 100 + '%">' +
          '<span class="dseg__label"><b>' + fmtFee(r.fee) + '</b><span class="dseg__long">' + r.name + '</span><span class="dseg__short">' + r.short + "</span></span>" +
          '<span class="dseg__fill" style="height:' + Math.max(7, (r.fee / max) * 100) + '%"></span></span>';
      }).join("");
      var edges = [0].concat(plan.map(function (p) { return p.to; }));
      ticks.innerHTML = edges.map(function (h, i) {
        return "<span" + (i === 0 ? ' class="is-first"' : h === 24 ? ' class="is-last"' : "") + ' style="left:' + (h / 24) * 100 + '%">' + (h === 24 ? "24:00" : fmtHour(h)) + "</span>";
      }).join("");
      nowEl.style.left = (n.t / 24) * 100 + "%";
      nowEl.classList.toggle("is-end", n.t > 22);
      atEl.hidden = picked === null;
      if (picked !== null) atEl.style.left = (picked / 24) * 100 + "%";
      else input.value = String(Math.floor(n.t * 4));
      var key = sessionAt({ date: n.date, t: picked === null ? n.t : picked });
      input.setAttribute("aria-valuetext", fmtHour(Number(input.value) / 4) + " New York time, " + RULES[key].name + ", fee " + fmtFee(RULES[key].fee));
      return key;
    }
    input.addEventListener("input", function () {
      picked = Number(input.value) / 4;
      var key = draw();
      if (opts.onPick) opts.onPick(picked, key);
    });
    draw();
    return {
      update: draw,
      reset: function () {
        picked = null;
        var key = draw();
        if (opts.onPick) opts.onPick(null, key);
      },
    };
  }

  window.RETRA_SESSIONS = {
    RULES: RULES, HOOK: HOOK,
    nyParts: nyParts, sessionAt: sessionAt, nextChange: nextChange, dayPlan: dayPlan,
    fmtDuration: fmtDuration, fmtFee: fmtFee, fmtHour: fmtHour,
    readHook: readHook, last: function () { return lastRead; },
    mountTimeline: mountTimeline,
  };
})();
