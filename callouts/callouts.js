/*
 * Live callouts: every callout with the proof next to it. The words come from RETRA's server; everything else is read
 * again every 30 seconds from the chain the position is on, Robinhood Chain or Elysium (owner, size, price), and so is
 * the transaction that opened it (nft.js).
 */
import { parseAbi } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { API_URL } from "../app/chain.js?v=6";
import { NETS, netOf } from "../app/nets.js?v=3";
import { mintOf } from "../app/nft.js?v=1";
import { addressLink, avatarStyle, chainTag, esc, explorerLink, isDollar, rangeText, short, statusOf, timeAgo, txLink, viewOf } from "../app/callout-lib.js?v=4";
import { fmtPct } from "./data.js?v=4";
import { amountsForLiquidity, sqrtAtTick } from "../app/lp-tx.js?v=6";

const $ = (s) => document.querySelector(s);
const ZERO = "0x0000000000000000000000000000000000000000";
const EVERY = 30_000;
const pmAbi = parseAbi(["function getPositionLiquidity(uint256) view returns (uint128)", "function ownerOf(uint256) view returns (address)"]);
const svAbi = parseAbi(["function getSlot0(bytes32) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);

const FINDER_FROM = 4; // callouts before searching makes sense
const MAX_CARDS = 50;
const find = { q: "", status: "", sort: "new" };
let scores = new Map(); // callout id → score, from leaderboard.js
const state = { items: [], next: null, loaded: false, loading: false, error: false, blocks: {} };

const STATUS = { in: "In range", below: "Out of range · below", above: "Out of range · above", closed: "Closed", unknown: "Reading…" };
const clock = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const utc = (ms) => `${clock.format(ms)} UTC`;

function fmtSpan(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours`.replace(/^1 hours/, "1 hour") : `${Math.round(h / 24)} days`;
}
function fmtSize(x) {
  return x >= 1000 ? Math.round(x).toLocaleString("en-US") : x >= 0.01 ? x.toFixed(2) : "< 0.01";
}
/** What the position holds now, in its dollar (USDG, USDC) or gas coin (ETH, HYPE) at the pool's own price. null for other pairs. */
function valueOf(c, v) {
  const [a0, a1] = [c.token0.address, c.token1.address];
  const quoteIs0 = isDollar(a0) || (a0 === ZERO && !isDollar(a1));
  if (!quoteIs0 && !isDollar(a1)) return null;
  if (c.sqrtP == null || c.liquidityNow == null) return null;
  const a = amountsForLiquidity({ sqrtPriceX96: c.sqrtP, liquidity: c.liquidityNow, sqrtLower: sqrtAtTick(c.tickLower), sqrtUpper: sqrtAtTick(c.tickUpper) });
  const n0 = Number(a.amount0) / 10 ** c.token0.decimals;
  const n1 = Number(a.amount1) / 10 ** c.token1.decimals;
  return quoteIs0 ? n0 + n1 * v.price(c.tick) : n1 + n0 * v.price(c.tick);
}

/* ---------- reading ---------- */
/** Both chains at once; one that can't be reached doesn't hold up the other. */
async function readChain(items) {
  const done = await Promise.allSettled(Object.values(NETS).map((net) => readNet(net, items.filter((c) => netOf(c.chain) === net))));
  const failed = done.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}
async function readNet(net, items) {
  if (!items.length && net !== NETS.robinhood) return;
  const pm = { address: net.positionManager, abi: pmAbi };
  const block = await net.client.getBlockNumber();
  const res = !items.length ? [] : await net.client.multicall({
    allowFailure: true,
    contracts: items.flatMap((c) => [
      { ...pm, functionName: "getPositionLiquidity", args: [BigInt(c.tokenId)] },
      { ...pm, functionName: "ownerOf", args: [BigInt(c.tokenId)] },
      { address: net.stateView, abi: svAbi, functionName: "getSlot0", args: [c.poolId] },
    ]),
  });
  items.forEach((c, i) => {
    const [liq, owner, slot] = [0, 1, 2].map((k) => (res[3 * i + k].status === "success" ? res[3 * i + k].result : null));
    if (liq === null && slot === null) return; // keep what was read before
    c.liquidityNow = liq;
    c.ownerNow = owner;
    c.sqrtP = slot ? slot[0] : null;
    c.tick = slot ? Number(slot[1]) : null;
    c.status = liq === null ? "unknown" : statusOf(liq, c.tick, c.tickLower, c.tickUpper);
  });
  state.blocks[net.key] = block;
}

async function load({ append = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.error = false;
  render();
  try {
    const q = new URLSearchParams({ limit: "20" });
    if (append && state.next) q.set("before", String(state.next));
    const res = await fetch(`${API_URL}/callouts?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { items, next } = await res.json();
    const fresh = items.map((c) => ({ ...c, status: "unknown", tick: null, sqrtP: null, liquidityNow: null, ownerNow: null, mint: null }));
    state.items = append ? state.items.concat(fresh) : fresh;
    state.next = next;
    state.loaded = true;
    render();
    await Promise.all([readChain(state.items).catch((e) => console.error("RETRA callouts: chain read failed", e)), readMints(found())]);
  } catch (e) {
    console.error("RETRA callouts: feed failed", e);
    state.error = true;
  }
  state.loading = false;
  render();
}

async function readMints(items) {
  await Promise.all(items.slice(0, MAX_CARDS).filter((c) => !c.mint).map(async (c) => (c.mint = await mintOf(netOf(c.chain), c.tokenId))));
}

/* ---------- search, filter, sort ---------- */
const finding = () => find.q || find.status || find.sort !== "new";
const sameOwner = (c) => !c.ownerNow || c.ownerNow.toLowerCase() === c.address.toLowerCase();
function found() {
  const words = find.q.toLowerCase().split(/\s+/).filter(Boolean);
  const gone = (c) => c.status === "closed" || (c.liquidityNow !== null && !sameOwner(c));
  const list = state.items.filter((c) => {
    const text = `${c.token0.symbol} ${c.token1.symbol} ${c.address} ${c.tokenId} ${netOf(c.chain).chain.name} ${c.text}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) return false;
    if (find.status === "in") return c.status === "in" && !gone(c);
    if (find.status === "out") return (c.status === "below" || c.status === "above") && !gone(c);
    return find.status === "closed" ? gone(c) : true;
  });
  if (find.sort === "new") return list;
  const pct = (c) => (scores.get(c.id)?.state === "scored" ? scores.get(c.id).pct : null);
  const way = find.sort === "best" ? -1 : 1;
  return list.sort((a, b) => (pct(a) === null) - (pct(b) === null) || way * (pct(a) - pct(b)) || b.id - a.id); // unscored ones last
}
/** A search covers every callout, so the pages that aren't here yet are loaded first. */
async function search() {
  render();
  while (finding() && state.next && !state.error && state.items.length < 500) {
    if (state.loading) return;
    await load({ append: true });
  }
  await readMints(found());
  render();
}
let typing;
$("#finder").addEventListener("input", (e) => {
  find.q = $("#fQ").value.trim();
  find.status = $("#fStatus").value;
  find.sort = $("#fSort").value;
  clearTimeout(typing);
  typing = setTimeout(search, e.target.id === "fQ" ? 250 : 0);
});
$("#finder").addEventListener("submit", (e) => e.preventDefault());
window.addEventListener("retra:scores", (e) => {
  scores = e.detail;
  if (state.loaded) render();
});

/* ---------- drawing ---------- */
function resultText(c) {
  const s = scores.get(c.id);
  if (!s) return "";
  const text = s.state === "scored" ? `${fmtPct(s.pct)}${s.ended ? ", ended" : ""}` : s.state === "waiting" ? "After the next Chainlink price" : "No usable price";
  return `<div><dt>Result</dt><dd class="mono">${text}</dd></div>`;
}
function nowLine(c) {
  if (c.liquidityNow === null) return ["wait", "Reading the chain…", ""];
  const same = c.ownerNow && c.ownerNow.toLowerCase() === c.address.toLowerCase();
  if (c.liquidityNow === 0n) return ["bad", "The author has closed the position", "All liquidity was withdrawn after posting."];
  if (!same) return ["bad", "The position is in another wallet now", `Held by ${short(c.ownerNow || "")}.`];
  const at = BigInt(c.liquidityAtPost || 0);
  if (at > 0n && c.liquidityNow * 100n < at * 95n) return ["bad", `Cut by ${100 - Number((c.liquidityNow * 100n) / at)}% since posting`, "Still held by the author."];
  if (at > 0n && c.liquidityNow * 100n > at * 105n) return ["ok", "Still held, and added to since posting", ""];
  return ["ok", "Still held by the author, same size as posted", ""];
}

function cardHtml(c) {
  const v = viewOf(c.token0.address, c.token0, c.token1.address, c.token1);
  const value = valueOf(c, v);
  const price = (tick) => (tick === null || tick === undefined ? "—" : v.fmt(tick));
  const [tone, head, sub] = nowLine(c);
  const net = netOf(c.chain);
  const block = state.blocks[net.key] ? `block ${Number(state.blocks[net.key]).toLocaleString("en-US")}` : "";
  return `<article class="cc proofcard cc--${c.status}" id="callout-${esc(c.id)}">
    <div class="proofcard__call">
      <header class="cc__head">
        <span class="cc__avatar" style="${avatarStyle(c.address)}" aria-hidden="true"></span>
        <div class="cc__who"><a class="mono" href="${esc(addressLink(c.address, c.chain))}" target="_blank" rel="noopener" title="${esc(c.address)}">${short(c.address)}</a><span class="mono muted">${timeAgo(c.createdAt)}</span></div>
        <span class="pill pill--${c.status}">${STATUS[v.status(c.status)]}</span>
      </header>
      <p class="cc__text">${esc(c.text)}</p>
      ${v.bar(c.tickLower, c.tickUpper, c.tick)}
      <dl class="pos__kv">
        <div><dt>Position</dt><dd><strong>${esc(v.base)} / ${esc(v.quote)}</strong></dd></div>
        <div><dt>Chain</dt><dd>${chainTag(c.chain)}</dd></div>
        <div><dt>Price range</dt><dd class="mono">${rangeText(v, c.tickLower, c.tickUpper, c.pool.tickSpacing)}</dd></div>
        <div><dt>Size now</dt><dd class="mono">${value === null ? "—" : `≈ ${fmtSize(value)} ${esc(v.quote)}`}</dd></div>
        <div><dt>Price at post</dt><dd class="mono">${price(c.tickAtPost)}</dd></div>
        <div><dt>Price now</dt><dd class="mono">${price(c.tick)}</dd></div>
        ${resultText(c)}
        <div><dt>Prices in</dt><dd class="mono">${esc(v.quote)} per ${esc(v.base)}</dd></div>
      </dl>
      ${/^\d+$/.test(c.tokenId) ? `<p><a class="btn btn--ghost btn--sm" href="../app/?${net.key === "robinhood" ? "" : `chain=${net.key}&amp;`}tail=${c.tokenId}#feed">Tail this position</a></p>` : ""}
    </div>
    <ol class="trail" aria-label="Proof">
      <li class="trail__step trail__step--${c.mint ? "ok" : "wait"}">
        <strong>Position #${esc(c.tokenId)} opened on-chain</strong>
        <span>${c.mint ? `${utc(c.mint.at)}, ${fmtSpan(Date.parse(c.createdAt) - c.mint.at)} before the callout.` : state.loading ? "Looking up the transaction…" : "Opening time not available right now."}</span>
        ${c.mint?.tx ? `<a class="mono" href="${esc(txLink(c.mint.tx, c.chain))}" target="_blank" rel="noopener">Transaction ${short(c.mint.tx)} ↗</a>` : ""}
      </li>
      <li class="trail__step trail__step--ok">
        <strong>Callout posted by its owner</strong>
        <span>${utc(Date.parse(c.createdAt))}. RETRA checked the signature, the owner and that the position was open.</span>
      </li>
      <li class="trail__step trail__step--${tone}">
        <strong>${esc(head)}</strong>
        <span>${esc([sub, block && `Read at ${block}.`].filter(Boolean).join(" "))}</span>
        <a class="mono" href="${esc(explorerLink(c.tokenId, c.chain))}" target="_blank" rel="noopener">${net.blockscout ? "Position on the explorer" : "Uniswap's position contract"} ↗</a>
      </li>
    </ol>
  </article>`;
}

function render() {
  const list = $("#list");
  const note = $("#note");
  $("#more").hidden = !state.next || state.loading || !!finding();
  $("#blockWrap").textContent = state.blocks.robinhood ? `, block ${Number(state.blocks.robinhood).toLocaleString("en-US")}` : "";
  if (state.error && !state.items.length) {
    list.innerHTML = "";
    note.hidden = false;
    note.innerHTML = '<p>Couldn\'t load the callouts. Your connection or the RETRA server may be down.</p><button type="button" class="btn btn--ghost btn--sm" id="retry">Try again</button>';
    return;
  }
  if (!state.loaded) {
    list.innerHTML = '<div class="skel"></div>';
    return;
  }
  note.hidden = state.items.length > 0;
  if (!state.items.length) {
    note.innerHTML = '<p>No callouts yet. Open a position, sign in and post the first one.</p><a class="btn btn--callouts btn--sm" href="../app/#positions">Post a callout</a>';
  }
  $("#finder").hidden = state.items.length < FINDER_FROM && !state.next && !finding();
  const cards = found();
  const said = $("#found");
  said.hidden = !finding();
  said.textContent = cards.length
    ? `${cards.length} of ${state.items.length} callouts${cards.length > MAX_CARDS ? `, showing the first ${MAX_CARDS}` : ""}`
    : "No callout matches. Try a token like AAPL, or the start of a wallet address.";
  list.innerHTML = cards.slice(0, finding() ? MAX_CARDS : undefined).map(cardHtml).join("");
}

document.addEventListener("click", (e) => {
  if (e.target.closest("#retry")) load();
  if (e.target.closest("#more")) load({ append: true });
});
// Read the chain again while the page is visible; the feed itself every fifth time.
let round = 0;
setInterval(async () => {
  if (document.hidden || state.loading || !state.loaded) return;
  round += 1;
  if (round % 5 === 0 && state.items.length <= 20) return load();
  try {
    await readChain(state.items);
    render();
  } catch (e) {
    console.error("RETRA callouts: refresh failed", e); // the old block number stays on screen
  }
}, EVERY);
load();
