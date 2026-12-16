/*
 * Writes the current real numbers (callouts, callers, positions, swaps) into index.html and callouts/index.html, as
 * the text visitors see before the live numbers arrive. Run it before a release:  node tools/snapshot.mjs
 * It only reads public data. If anything can't be read it stops and changes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://retra-api.retra-api.workers.dev";
const RPC = "https://rpc.mainnet.chain.robinhood.com"; // free, limits bursts; the dRPC backup can't read a long range of logs
const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const SESSION_SWAP = "0x6f6717868af77d5a6236bfb7935dbded20df39c12239cf68b6c9d17a7b79016f";
const MODIFY_LIQUIDITY = "0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec";
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "app/retra-pools.json"), "utf8"));

async function rpc(method, params) {
  let last;
  for (let n = 0; n < 8; n++) {
    if (n) await new Promise((r) => setTimeout(r, 2000 * n));
    try {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
      const { result, error } = await res.json();
      if (!error) return result;
      last = error.message;
    } catch (e) {
      last = e.message;
    }
  }
  throw new Error(`${method}: ${last}`);
}
const logs = (address, topics) => rpc("eth_getLogs", [{ address, topics, fromBlock: `0x${cfg.deployBlock.toString(16)}`, toBlock: "latest" }]);
const word = (data, i) => data.slice(2 + 64 * i, 66 + 64 * i);

const callouts = [];
for (let before = ""; ; ) {
  const res = await fetch(`${API}/callouts?limit=50${before}`);
  if (!res.ok) throw new Error(`callouts: HTTP ${res.status}`);
  const { items, next } = await res.json();
  callouts.push(...items);
  if (!next) break;
  before = `&before=${next}`;
}
const open = new Map(); // position → liquidity
for (const p of cfg.pools) {
  // One pool per request: the server only allows a long range for a single pool id.
  for (const l of await logs(POOL_MANAGER, [MODIFY_LIQUIDITY, p.poolId])) {
    // data: tickLower, tickUpper, liquidityDelta, salt
    const salt = word(l.data, 3);
    open.set(salt, (open.get(salt) || 0n) + BigInt.asIntN(256, BigInt(`0x${word(l.data, 2)}`)));
  }
}
const swaps = await logs(cfg.hook, [SESSION_SWAP]);
const volume = swaps.reduce((a, l) => a + Number(BigInt(`0x${word(l.data, 2)}`)) / 1e6, 0); // session, priceStale, usdgAmount, fee
const n = (x) => x.toLocaleString("en-US", { maximumFractionDigits: x < 100 ? 2 : 0 });

const values = {
  callouts: n(callouts.length),
  callers: n(new Set(callouts.map((c) => c.address.toLowerCase())).size),
  positions: n([...open.values()].filter((x) => x > 0n).length),
  volume: `${n(volume)} USDG`,
  swaps: `in ${n(swaps.length)} swap${swaps.length === 1 ? "" : "s"}`,
  date: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date()),
};
for (const file of ["index.html", "callouts/index.html"]) {
  const f = path.join(ROOT, file);
  const html = fs.readFileSync(f, "utf8").replace(/(data-snap="(\w+)"[^>]*>)[^<]*/g, (all, tag, key) => (key in values ? tag + values[key] : all));
  fs.writeFileSync(f, html);
}
console.log(values);
