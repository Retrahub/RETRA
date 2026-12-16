// Records the short demo on the landing page (assets/demo.mp4 + assets/demo.webp) from the real site: no mock-ups.
//   node tools/demo.mjs [https://retrahub.app]
// Uses the Edge that comes with Windows, headless, with no wallet. Nothing is signed or sent. Edge also does the
// encoding (MediaRecorder), so no ffmpeg is needed.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = (process.argv[2] || "https://retrahub.app").replace(/\/$/, "");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.resolve(import.meta.dirname, "../assets");
const PORT = 9334;
const W = 1000, H = 640, SCALE = 1.28; // a small window, so the text stays readable on a phone
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = mkdtempSync(path.join(tmpdir(), "retra-demo-"));
const edge = spawn(EDGE, ["--headless=new", "--hide-scrollbars", "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const waiting = new Map();
  const on = {};
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method) return on[d.method]?.(d.params);
    const w = waiting.get(d.id);
    waiting.delete(d.id);
    if (w) d.error ? w.no(new Error(d.error.message)) : w.ok(d.result);
  };
  const send = (method, params = {}) => new Promise((ok, no) => (waiting.set(++id, { ok, no }), ws.send(JSON.stringify({ id, method, params }))));
  const js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { ws, send, js, on };
}

// A cursor and a caption drawn over the page: the only things in the video that aren't the site itself.
const OVERLAY = `(() => {
  const root = document.createElement("div");
  root.innerHTML = '<div id="dCur" style="position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px;border-radius:50%;background:rgba(23,137,79,.25);border:2px solid #0e7040;z-index:9999;pointer-events:none;transition:transform .7s cubic-bezier(.3,.7,.2,1)"></div>' +
    '<div id="dCap" style="position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:90%;padding:12px 22px;border-radius:12px;background:#0d1510;color:#f4f7f2;font:600 21px/1.3 Hanken Grotesk,sans-serif;z-index:9998;text-align:center;white-space:nowrap"></div>';
  document.body.append(root);
  document.documentElement.style.scrollBehavior = "auto";
  const cur = document.getElementById("dCur"), cap = document.getElementById("dCap");
  cap.hidden = true;
  let x = ${W} * .7, y = ${H} * .3;
  cur.style.transform = "translate(" + x + "px," + y + "px)";
  window.demo = {
    say(t) { cap.textContent = t; cap.hidden = !t; },
    jump(px, py) { cur.style.transition = "none"; demo.move(px, py); cur.offsetWidth; cur.style.transition = ""; },
    move(px, py) { x = px; y = py; cur.style.transform = "translate(" + x + "px," + y + "px)"; },
    to(sel) { const r = document.querySelector(sel).getBoundingClientRect(); demo.move(r.x + Math.min(r.width / 2, 90), r.y + r.height / 2); },
    async scrollTo(sel, top, ms = 900) {
      const el = document.querySelector(sel), from = scrollY, to = Math.max(0, from + el.getBoundingClientRect().top - top), t0 = performance.now();
      await new Promise((done) => requestAnimationFrame(function f(t) {
        const k = Math.min(1, (t - t0) / ms), e = k < .5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
        scrollTo(0, from + (to - from) * e);
        k < 1 ? requestAnimationFrame(f) : done();
      }));
    },
    async hour(from, to, ms) {
      const i = document.querySelector(".daybar__input"), t0 = performance.now();
      await new Promise((done) => requestAnimationFrame(function f(t) {
        const k = Math.min(1, (t - t0) / ms), h = from + (to - from) * k, r = i.getBoundingClientRect();
        i.value = String(Math.round(h * 4)); i.dispatchEvent(new Event("input", { bubbles: true }));
        demo.jump(r.x + (h / 24) * r.width, r.y + r.height * .6);
        k < 1 ? requestAnimationFrame(f) : done();
      }));
    },
    async type(sel, text) {
      const i = document.querySelector(sel); i.focus(); i.value = "";
      for (const c of text) { i.value += c; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 160)); }
    },
  };
})()`;

try {
  let list;
  for (let i = 0; i < 40 && !list?.length; i++) {
    await sleep(250);
    list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.filter((t) => t.type === "page")).catch(() => null);
  }
  if (!list?.length) throw new Error("Edge did not start.");
  const page = await connect(list[0].webSocketDebuggerUrl);
  const { send, js, on } = page;

  // Frames with the time they belong to. Loading between the scenes is cut out.
  const frames = [];
  let recording = false, clock = 0, resumed = 0;
  on["Page.screencastFrame"] = (p) => {
    send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
    if (recording) frames.push({ t: clock + (Date.now() - resumed), data: p.data });
  };
  const play = () => ((resumed = Date.now()), (recording = true));
  const cut = () => ((clock += Date.now() - resumed), (recording = false));

  await send("Page.enable");
  // Do Not Track: these visits are not counted as visitors.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, "doNotTrack", { get: () => "1" });` });
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });

  async function open(where, ready) {
    await send("Page.navigate", { url: `${BASE}/${where}` });
    for (let i = 0; ; i++) {
      await sleep(400);
      if (await js(`(() => { try { return document.readyState === "complete" && Boolean(${ready}); } catch (e) { return false; } })()`)) break;
      if (i > 90) throw new Error(`${where}: the live data did not load.`);
    }
    await js(OVERLAY);
    await sleep(900);
  }
  const shot = async () => (await send("Page.captureScreenshot", { format: "webp", quality: 84 })).data;

  await open("?demo=1", `/Read from/.test(document.querySelector("#hkSource").textContent)`);
  await send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: Math.round(W * SCALE), maxHeight: Math.round(H * SCALE) });
  play();
  await sleep(1300);
  await js(`demo.scrollTo(".hookcard", 84)`);
  await js(`demo.say("The pool fee follows New York market hours")`);
  await sleep(700);
  await js(`demo.hour(2, 12, 2600)`);
  await sleep(900);
  const poster = await shot();
  await js(`demo.hour(12, 22, 2200)`);
  await sleep(900);
  cut();

  await open("app/?demo=1#swap", `document.querySelector("#swapAmount") && /AAPL/.test(document.querySelector("#viewSwap").innerText)`);
  await js(`scrollTo(0, document.querySelector("#viewSwap .swap").getBoundingClientRect().top + scrollY - 84)`);
  await js(`demo.say("Swap: every clean pool, side by side")`);
  play();
  await sleep(700);
  await js(`demo.to("#swapAmount")`);
  await sleep(800);
  await js(`demo.type("#swapAmount", "250")`);
  await sleep(3600);
  await js(`demo.say("Checked against the real stock price")`);
  await js(`demo.scrollTo("#swapFair", 300).then(() => demo.to("#swapFair"))`);
  await sleep(2400);
  cut();

  await open("callouts/?demo=1", `/Transaction/.test(document.querySelector("#list").innerText) && document.querySelector("#board table")`);
  await js(`scrollTo(0, document.querySelector("#list").getBoundingClientRect().top + scrollY - 84)`);
  await js(`demo.say("Every callout shows the transaction behind it")`);
  play();
  await sleep(1200);
  await js(`demo.to(".trail__step a")`);
  await sleep(2600);
  await js(`demo.say("RETRA. Beta. Start small.")`);
  await sleep(2200);
  cut();
  await send("Page.stopScreencast");
  if (frames.length < 40) throw new Error(`Only ${frames.length} frames were captured.`);

  // Encode: play the frames on a canvas and record it.
  await send("Emulation.clearDeviceMetricsOverride");
  await send("Page.navigate", { url: "about:blank" });
  await sleep(500);
  await js(`window.F = []; 1`);
  for (let i = 0; i < frames.length; i += 12) await js(`F.push(...${JSON.stringify(frames.slice(i, i + 12))}); F.length`);
  const video = await js(`(async () => {
    const type = ["video/mp4;codecs=avc1.4d002a", "video/mp4;codecs=avc1.42E01F", "video/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error("This Edge can't record mp4.");
    const pics = await Promise.all(F.map(async (f) => ({ t: f.t, bmp: await createImageBitmap(await (await fetch("data:image/jpeg;base64," + f.data)).blob()) })));
    const c = document.createElement("canvas");
    c.width = pics[0].bmp.width & ~1; c.height = pics[0].bmp.height & ~1;
    const g = c.getContext("2d");
    g.drawImage(pics[0].bmp, 0, 0);
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: type, videoBitsPerSecond: 1400000 });
    const parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start();
    const t0 = performance.now(), end = ${clock};
    await new Promise((done) => (function tick() {
      const t = performance.now() - t0;
      let k = 0;
      while (k + 1 < pics.length && pics[k + 1].t <= t) k++;
      g.drawImage(pics[k].bmp, 0, 0);
      t < end ? setTimeout(tick, 1000 / 30) : done();
    })());
    rec.stop();
    await stopped;
    const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
    return { type, w: c.width, h: c.height, data: btoa(s) };
  })()`);
  writeFileSync(path.join(OUT, "demo.mp4"), Buffer.from(video.data, "base64"));
  writeFileSync(path.join(OUT, "demo.webp"), Buffer.from(poster, "base64"));
  console.log(`demo.mp4: ${video.w} x ${video.h}, ${(clock / 1000).toFixed(1)} s, ${frames.length} frames, ${video.type}, ${Math.round(statSync(path.join(OUT, "demo.mp4")).size / 1024)} KB`);
  page.ws.close();
} finally {
  edge.kill();
  await sleep(800);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (e) {
    /* Edge may still hold a file; Windows clears the temp folder later */
  }
}
