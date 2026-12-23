/*
 * Writes the current values into security/index.html, so the page is complete before (and without) its script:
 * the Blockscout link and "verified source" mark of every address, the owners and settings of RETRA's contracts, and the
 * token list with each Chainlink feed and last price. security.js then replaces them with live values when it can.
 * Run it before a release:  node tools/security-static.mjs   (needs `npm install` in api/ for viem)
 * Blockscout sometimes shows scripts a browser check instead of its API. Then read the marks in a browser and pass
 * them as a file of { "0xAddress": [verified, "Name"] }:  node tools/security-static.mjs --verified=marks.json
 * It only reads public data. If anything can't be read it stops and changes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { createPublicClient, http, parseAbi, formatUnits } = await import(pathToFileURL(path.join(ROOT, "api/node_modules/viem/_esm/index.js")).href);
const FILE = path.join(ROOT, "security/index.html");
const EXPLORER = "https://robinhoodchain.blockscout.com";
const HOOK = "0x5EAA678171BC8852A8b7F70999224E36e63A20c0";
const PROOF = "0x6020EEF028AaF3CC0BFc54249B2327319c1Cb87F";
const ZERO = "0x0000000000000000000000000000000000000000";
const client = createPublicClient({ transport: http("https://rpc.mainnet.chain.robinhood.com", { retryCount: 5, timeout: 20_000 }) });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

// The same markup as security.js
const link = (a) =>
  `<a class="mono sec-addr" href="${esc(`${EXPLORER}/address/${a}`)}" target="_blank" rel="noopener" title="Open ${esc(a)} on the block explorer">${esc(`${a.slice(0, 8)}…${a.slice(-6)}`)}</a> <button type="button" class="copy-btn" data-copy-addr="${esc(a)}" aria-label="Copy the address ${esc(a)}">Copy</button>`;
const mark = (v) => (v.ok ? ` <span class="sec-ok" title="${esc(v.name ? `Verified source: ${v.name}` : "Verified source")}">✓ verified source</span>` : ` <span class="sec-warn">source not verified</span>`);

const given = process.argv.find((x) => x.startsWith("--verified="));
const known = given ? new Map(Object.entries(JSON.parse(fs.readFileSync(given.slice(11), "utf8"))).map(([a, [ok, name]]) => [a.toLowerCase(), { ok, name }])) : null;

async function verified(a) {
  if (known) {
    if (!known.has(a.toLowerCase())) throw new Error(`${a} is missing from the --verified file`);
    return known.get(a.toLowerCase());
  }
  for (let n = 0; n < 6; n++) {
    if (n) await sleep(3000 * n);
    const r = await fetch(`${EXPLORER}/api/v2/smart-contracts/${a}`, { headers: { accept: "application/json" } }).catch(() => null);
    if (r && r.ok) {
      const j = await r.json();
      return { ok: Boolean(j.is_verified ?? j.source_code), name: j.name || "" };
    }
    if (r && r.status === 404) return { ok: false, name: "" };
  }
  throw new Error(`Blockscout didn't answer for ${a}`);
}

let html = fs.readFileSync(FILE, "utf8");
const must = (re, fn) => {
  if (!re.test(html)) throw new Error(`Not found in security/index.html: ${re}`);
  html = html.replace(re, fn);
};

// 1. addresses with their verified mark
const addrs = [...new Set([...html.matchAll(/data-addr="(0x[0-9a-fA-F]{40})"/g)].map((m) => m[1]))];
const marks = new Map();
for (const a of addrs) {
  marks.set(a, await verified(a));
  if (!known) await sleep(800);
}
const ok = [...marks.values()].filter((v) => v.ok).length;
for (const a of addrs) {
  const cell = link(a) + mark(marks.get(a));
  if (html.includes(`<tr data-addr="${a}">`)) must(new RegExp(`(<tr data-addr="${a}"><td>[^<]*</td><td>[\\s\\S]*?</td><td>)[\\s\\S]*?(</td></tr>)`), (_, x, y) => x + cell + y);
  if (html.includes(`<dd data-addr="${a}">`)) must(new RegExp(`(<dd data-addr="${a}">)[\\s\\S]*?(</dd>)`), (_, x, y) => x + cell + y);
}
must(/(<p class="sec-note muted" id="secCoreNote">)[\s\S]*?(<\/p>)/, (_, x, y) => `${x}Source code checked on Blockscout: ${ok} of ${addrs.length} Robinhood Chain contracts on this page are verified, so anyone can read exactly what they do.${y}`);

// 2. owners and settings
const abi = parseAbi(["function owner() view returns (address)", "function pendingOwner() view returns (address)", "function paused() view returns (bool)", "function maxFeedAge() view returns (uint32)"]);
const read = (address, functionName) => client.readContract({ address, abi, functionName });
const who = async (a) => `${link(a)} <span class="muted">· ${(await client.getCode({ address: a })) ? "a contract (for example a multi-signature wallet)" : "a single wallet"}</span>`;
const live = {
  hookOwner: await who(await read(HOOK, "owner")),
  hookPending: await read(HOOK, "pendingOwner").then((p) => (p === ZERO ? "none" : link(p))),
  hookPaused: (await read(HOOK, "paused")) ? '<span class="sec-warn">yes, swaps are paused</span>' : "no",
  hookFeedAge: `${Math.round(Number(await read(HOOK, "maxFeedAge")) / 3600)} hours (older prices switch the pools to their "closed" rules)`,
  proofOwner: await who(await read(PROOF, "owner")),
};
for (const [k, v] of Object.entries(live)) must(new RegExp(`(<dd data-live="${k}">)[\\s\\S]*?(</dd>)`), (_, x, y) => x + v + y);

// 3. tokens, feeds and last prices
const list = JSON.parse(fs.readFileSync(path.join(ROOT, "app/pools.json"), "utf8"));
const feeds = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, "app/retra-pools.json"), "utf8")).pools.filter((p) => p.feed).map((p) => [p.symbol, p.feed]));
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)", "function decimals() view returns (uint8)"]);
const row = (sym, name, addr, feed, price) =>
  `<tr><td><strong>${esc(sym)}</strong> <span class="muted">${esc(name)}</span></td><td>${link(addr)}</td><td>${feed ? link(feed) : '<span class="muted">none</span>'}</td><td class="mono" data-px="${esc(sym)}">${price}</td></tr>`;
const rows = [row("USDG", "Global Dollar (stablecoin)", list.usdg.address, null, "$1 (stablecoin)")];
for (const tk of list.tokens) {
  const feed = feeds.get(tk.symbol);
  let price = "—";
  if (feed) {
    const [round, dec] = await Promise.all([client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" }), client.readContract({ address: feed, abi: feedAbi, functionName: "decimals" })]);
    const usd = Number(formatUnits(round[1], dec));
    price = `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <span class="muted sec-age">${esc(day(new Date(Number(round[3]) * 1000)))}</span>`;
  }
  rows.push(row(tk.symbol, tk.name, tk.address, feed, price));
}
must(/(<table class="doc-table sec-table" id="secTokens">[\s\S]*?<tbody>)[\s\S]*?(<\/tbody>)/, (_, x, y) => x + rows.join("") + y);

fs.writeFileSync(FILE, html);
console.log(`security/index.html: ${addrs.length} addresses (${ok} verified), owners, ${rows.length} tokens. Checked ${day(new Date())}.`);
