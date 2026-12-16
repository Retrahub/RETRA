// Renders the pictures other apps show for RETRA, with the Edge that comes with Windows (headless):
//   assets/og-3.jpg      the preview when a link is shared (WhatsApp, Telegram, X), from tools/og.html
//   assets/icon-*.png    the app icons (home screen, bookmarks), from tools/icon.html
//   node tools/share-images.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const ASSETS = path.join(HERE, "../assets");
const PORT = 9336;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(path.join(tmpdir(), "retra-share-"));
const edge = spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", ["--headless=new", "--hide-scrollbars", "--allow-file-access-from-files", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
try {
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    await sleep(250);
    page = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
  }
  if (!page) throw new Error("Edge did not start.");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    waiting.get(d.id)?.(d);
    waiting.delete(d.id);
  };
  const send = (method, params = {}) => new Promise((ok, no) => (waiting.set(++id, (d) => (d.error ? no(new Error(`${method}: ${d.error.message}`)) : ok(d.result))), ws.send(JSON.stringify({ id, method, params }))));
  await send("Page.enable");
  async function render(file, width, height, shots) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: pathToFileURL(path.join(HERE, file)).href });
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      const r = await send("Runtime.evaluate", { expression: `document.readyState === "complete" && document.fonts.status === "loaded" && [...document.images].every((i) => i.complete && i.naturalWidth)`, returnByValue: true });
      if (r.result.value) break;
    }
    await sleep(500);
    for (const s of shots) {
      const { data } = await send("Page.captureScreenshot", { format: s.format, quality: s.quality, clip: { x: 0, y: 0, width, height, scale: s.size / width } });
      const out = path.join(ASSETS, s.name);
      writeFileSync(out, Buffer.from(data, "base64"));
      console.log(`${s.name}: ${Math.round(statSync(out).size / 1024)} KB`);
    }
  }
  await render("og.html", 1200, 630, [{ name: "og-3.jpg", size: 1200, format: "jpeg", quality: 88 }]);
  await render("icon.html", 512, 512, [512, 192, 180].map((size) => ({ name: `icon-${size}.png`, size, format: "png" })));
  ws.close();
} finally {
  edge.kill();
  await sleep(800);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (e) {
    /* Windows clears the temp folder later */
  }
}
