// Renders the hero picture of the home page (assets/hero/*.webp) from tools/hero-art.html.
//   npm install --prefix <some temp folder> three@0.170.0
//   node tools/hero-art.mjs <that folder>/node_modules/three
// Uses the Edge that comes with Windows, headless. three.js is only needed here, never on the website.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const THREE_DIR = path.resolve(process.argv[2] || "node_modules/three");
const OUT = path.resolve(process.argv[3] || path.join(HERE, "../assets/hero"));
const LOGO = path.resolve(process.argv[4] || path.join(HERE, "../assets/logo.svg"));
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(path.join(tmpdir(), "retra-hero-"));
let edge;

const finish = async (code, note) => {
  console.log(note);
  edge.kill();
  await new Promise((r) => setTimeout(r, 800));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Windows clears the temp folder later */ }
  process.exit(code);
};
const server = createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (req.method === "POST") {
    const parts = [];
    req.on("data", (d) => parts.push(d)).on("end", () => {
      res.end();
      if (url === "/done") return finish(0, "done");
      const body = Buffer.concat(parts), name = path.basename(url);
      if (url === "/error") return finish(1, body.toString());
      writeFileSync(path.join(OUT, name), body);
      console.log(`${name}: ${Math.round(body.length / 1024)} KB`);
    });
    return;
  }
  try {
    const file = url === "/" ? path.join(HERE, "hero-art.html") : url === "/logo.svg" ? LOGO : path.join(THREE_DIR, path.normalize(url.replace(/^\/three\//, "")));
    const type = { ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml" }[path.extname(file)] || "application/octet-stream";
    let data = readFileSync(file);
    if (url === "/") data = String(data).replace("<head>", `<head><script>addEventListener("error",e=>fetch("/error",{method:"POST",body:e.message}));addEventListener("unhandledrejection",e=>fetch("/error",{method:"POST",body:String(e.reason&&e.reason.stack||e.reason)}))</script>`);
    res.writeHead(200, { "content-type": type });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0, "127.0.0.1", () => {
  edge = spawn(EDGE, ["--headless=new", "--window-size=700,800", `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: "ignore" });
});
setTimeout(() => finish(1, "Edge did not finish within 90 seconds."), 90000);
