/*
 * RETRA Contracts & security page: fills in live values from Robinhood Chain and Blockscout.
 * - every address gets a Blockscout link and a "verified source" mark from Blockscout's API
 * - RETRA Pools hook: owner, pending owner (Ownable2Step), paused, max feed age; RetraProof: owner
 * - token list from ../app/pools.json, Chainlink feeds and live prices from ../app/prices.js
 * Read-only: no wallet, nothing to sign.
 */
import { createPublicClient, defineChain, fallback, http, parseAbi } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { BLOCKSCOUT_API, CHAIN, CONTRACTS } from "../app/chain.js?v=6";
import { ago, chainlinkPrices, feeds, usd } from "../app/prices.js?v=1";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ZERO = "0x0000000000000000000000000000000000000000";
const HOOK = "0x5EAA678171BC8852A8b7F70999224E36e63A20c0";
const PROOF = "0x6020EEF028AaF3CC0BFc54249B2327319c1Cb87F";

const client = createPublicClient({
  chain: defineChain({
    id: CHAIN.id,
    name: CHAIN.name,
    nativeCurrency: CHAIN.nativeCurrency,
    rpcUrls: { default: { http: [CHAIN.rpc] } },
    contracts: { multicall3: { address: CONTRACTS.multicall3 } },
  }),
  transport: fallback([CHAIN.rpc, CHAIN.rpcFallback].filter(Boolean).map((u) => http(u, { timeout: 20000, retryCount: 1 }))),
});
const ownableAbi = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function paused() view returns (bool)",
  "function maxFeedAge() view returns (uint32)",
]);

const link = (a, label) =>
  `<a class="mono sec-addr" href="${esc(`${CHAIN.explorer}/address/${a}`)}" target="_blank" rel="noopener" title="${esc(a)}">${esc(label || `${a.slice(0, 8)}…${a.slice(-6)}`)}</a>`;

// Blockscout "verified source" check, a few at a time (its public API rate-limits bursts).
const verified = new Map();
async function isVerified(a) {
  const k = a.toLowerCase();
  if (!verified.has(k)) {
    verified.set(
      k,
      fetch(`${BLOCKSCOUT_API}/smart-contracts/${a}`, { headers: { accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => (j ? { ok: Boolean(j.is_verified ?? j.source_code), name: j.name || "" } : null))
        .catch(() => null)
    );
  }
  return verified.get(k);
}
const mark = (v) =>
  v == null ? "" : v.ok ? ` <span class="sec-ok" title="${esc(v.name ? `Verified source: ${v.name}` : "Verified source")}">✓ verified source</span>` : ` <span class="sec-warn">source not verified</span>`;

async function fillAddresses() {
  // Plain address cells first, then the verified marks as they arrive.
  const cells = [...$$("#secCore tbody tr").map((tr) => ({ el: tr.cells[2], a: tr.dataset.addr })), ...$$("[data-addr]").filter((x) => x.tagName === "DD").map((el) => ({ el, a: el.dataset.addr }))];
  for (const c of cells) c.el.innerHTML = link(c.a);
  let ok = 0;
  let done = 0;
  for (let i = 0; i < cells.length; i += 3) {
    await Promise.all(
      cells.slice(i, i + 3).map(async (c) => {
        const v = await isVerified(c.a);
        c.el.innerHTML = link(c.a) + mark(v);
        done++;
        if (v && v.ok) ok++;
      })
    );
  }
  $("#secCoreNote").textContent = `Source code checked on Blockscout: ${ok} of ${done} contracts on this page are verified, so anyone can read exactly what they do.`;
}

async function fillOwners() {
  const set = (k, html) => {
    const el = $(`[data-live="${k}"]`);
    if (el) el.innerHTML = html;
  };
  try {
    const [owner, pending, paused, age, proofOwner] = await client.multicall({
      allowFailure: true,
      contracts: [
        { address: HOOK, abi: ownableAbi, functionName: "owner" },
        { address: HOOK, abi: ownableAbi, functionName: "pendingOwner" },
        { address: HOOK, abi: ownableAbi, functionName: "paused" },
        { address: HOOK, abi: ownableAbi, functionName: "maxFeedAge" },
        { address: PROOF, abi: ownableAbi, functionName: "owner" },
      ],
    });
    const who = async (r) => {
      if (r.status !== "success") return "couldn't read";
      const code = await client.getCode({ address: r.result }).catch(() => null);
      const kind = code && code !== "0x" ? "a contract (for example a multi-signature wallet)" : "a single wallet";
      return `${link(r.result)} <span class="muted">· ${kind}</span>`;
    };
    set("hookOwner", await who(owner));
    set("proofOwner", await who(proofOwner));
    set("hookPending", pending.status !== "success" ? "couldn't read" : pending.result === ZERO ? "none" : link(pending.result));
    set("hookPaused", paused.status !== "success" ? "couldn't read" : paused.result ? '<span class="sec-warn">yes, swaps are paused</span>' : "no");
    set("hookFeedAge", age.status !== "success" ? "couldn't read" : `${Math.round(Number(age.result) / 3600)} hours (older prices switch the pools to their "closed" rules)`);
  } catch (e) {
    for (const k of ["hookOwner", "hookPending", "hookPaused", "hookFeedAge", "proofOwner"]) set(k, "couldn't read the chain right now");
  }
}

async function fillTokens() {
  const body = $("#secTokens tbody");
  try {
    const res = await fetch("../app/pools.json?v=7", { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const f = await feeds();
    const row = (sym, name, addr, feed, price) =>
      `<tr><td><strong>${esc(sym)}</strong> <span class="muted">${esc(name)}</span></td><td>${link(addr)}</td><td>${feed ? link(feed) : '<span class="muted">none</span>'}</td><td class="mono" data-px="${esc(sym)}">${price}</td></tr>`;
    body.innerHTML = [
      row("USDG", "Global Dollar (stablecoin)", data.usdg.address, null, "$1 (stablecoin)"),
      ...data.tokens.map((tk) => row(tk.symbol, tk.name, tk.address, f.get(tk.symbol), f.get(tk.symbol) ? "reading…" : "—")),
    ].join("");
    const prices = await chainlinkPrices(client).catch(() => null);
    for (const el of $$("[data-px]")) {
      const p = prices && prices.get(el.dataset.px);
      if (p) el.innerHTML = `${esc(usd(p.usd))} <span class="muted sec-age">${esc(ago(p.updatedAt))}</span>`;
      else if (el.textContent === "reading…") el.textContent = "couldn't read";
    }
  } catch (e) {
    body.innerHTML = `<tr><td colspan="4" class="muted">Couldn't load the token list right now.</td></tr>`;
  }
}

fillAddresses();
fillOwners();
fillTokens();
