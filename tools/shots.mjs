// Takes the real app screenshots shown on the landing page (assets/shots/*.webp), from the live site.
//   node tools/shots.mjs [https://retrahub.app]
// Uses the Edge that comes with Windows, headless, with no wallet. Nothing is signed or sent.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = (process.argv[2] || "https://retrahub.app").replace(/\/$/, "");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.resolve(import.meta.dirname, "../assets/shots");
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ready: JS that is true once the live data is on the page. area: JS that returns the rectangle to keep.
const rect = (sel, maxH) => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: Math.min(r.height, ${maxH}) }; })()`;
const SHOTS = [
  { name: "pools", width: 1180, hash: "#pools", ready: `document.querySelectorAll("#viewPools .ptable tr").length > 8`, area: rect(".pools__top", 900) },
  { name: "callout", width: 600, hash: "#feed", ready: `!!document.querySelector("#feedList article .cc__checks")`, area: rect("#feedList article", 900) },
  { name: "swap", width: 1180, hash: "#swap", ready: `/AAPL/.test(document.querySelector("#viewSwap").innerText) && !!document.querySelector("#viewSwap .swap [class*=best], #viewSwap .tag--swap")`, area: rect("#viewSwap .swap", 620) },
];

const profile = mkdtempSync(path.join(tmpdir(), "retra-shots-"));
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    target = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
  }
  if (!target) throw new Error("Edge did not start.");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (waiting.has(d.id)) (waiting.get(d.id)(d), waiting.delete(d.id));
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      waiting.set(++id, (d) => (d.error ? no(new Error(`${method}: ${d.error.message}`)) : ok(d.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

  mkdirSync(OUT, { recursive: true });
  // Do Not Track: these visits are not counted as visitors.
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, "doNotTrack", { get: () => "1" });` });
  for (const s of SHOTS) {
    await send("Emulation.setDeviceMetricsOverride", { width: s.width, height: 1600, deviceScaleFactor: 1.5, mobile: false });
    await send("Page.navigate", { url: `${BASE}/app/?shot=${s.name}${s.hash}` });
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++) (await sleep(500), (ok = await js(`(() => { try { return Boolean(${s.ready}); } catch (e) { return false; } })()`)));
    if (!ok) throw new Error(`${s.name}: the live data did not load.`);
    await sleep(2500);
    const clip = await js(s.area);
    const { data } = await send("Page.captureScreenshot", { format: "webp", quality: 86, captureBeyondViewport: true, clip: { ...clip, scale: 1 } });
    const file = path.join(OUT, `${s.name}.webp`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(`${s.name}: ${Math.round(clip.width * 1.5)} x ${Math.round(clip.height * 1.5)}, ${Math.round((data.length * 3) / 4 / 1024)} KB`);
  }
  ws.close();
} finally {
  edge.kill();
  await sleep(800);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (e) {
    /* Edge may still hold a file; Windows clears the temp folder later */
  }
}
