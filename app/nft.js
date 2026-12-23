/*
 * Position NFTs on both chains: which ones a wallet holds, when one was opened, and when its author let it go.
 * Robinhood Chain: Blockscout's API. Elysium has no such API, so the PositionManager's Transfer events are read there.
 */
import { parseAbi, parseAbiItem } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";

const ZERO = "0x0000000000000000000000000000000000000000";
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 indexed id)");
const nftAbi = parseAbi(["function balanceOf(address owner) view returns (uint256)", "function ownerOf(uint256 tokenId) view returns (address)"]);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}
const tooMany = (e) => /limit exceeded|too many/i.test(`${e.details} ${e.message}`);
/** Transfer events on Elysium, over its whole history if no blocks are given. Asked twice, unless the answer is too long. */
async function transfers(net, args, fromBlock = 0n, toBlock = "latest") {
  const ask = () => net.logs.getLogs({ address: net.positionManager, event: transferEvent, args, fromBlock, toBlock });
  return ask().catch((e) => {
    if (tooMany(e)) throw e;
    return new Promise((r) => setTimeout(r, 1000)).then(ask);
  });
}
const timeOf = async (net, blockNumber) => Number((await net.client.getBlock({ blockNumber })).timestamp) * 1000;
export const balanceOf = async (net, owner) =>
  Number(await net.client.readContract({ address: net.positionManager, abi: nftAbi, functionName: "balanceOf", args: [owner] }));

/** The newest positions a wallet holds, at most `max`: { ids: bigint[], more: whether it holds others too }. */
export async function heldIds(net, owner, max) {
  return net.blockscout ? heldFromExplorer(net, owner, max) : heldFromEvents(net, owner, max);
}
async function heldFromExplorer(net, owner, max) {
  const ids = [];
  let next = null;
  for (let page = 0; page < 2 && ids.length < max; page++) {
    const url = new URL(`${net.blockscout}/tokens/${net.positionManager}/instances`);
    url.searchParams.set("holder_address_hash", owner);
    if (next) Object.entries(next).forEach(([k, v]) => url.searchParams.set(k, v));
    const json = await getJson(url);
    for (const item of json.items || []) ids.push(BigInt(item.id));
    next = json.next_page_params;
    if (!next) break;
  }
  return { ids: ids.slice(0, max), more: !!next || ids.length > max };
}
/* One request is enough for almost every wallet. The server refuses an answer of more than 10,000 events (a bot that
   opens positions all day), so then it is asked for smaller stretches, newest first, until every position is found or the
   time is up; what was found by then is shown, and `more` says it isn't everything. */
const MAX_WAIT = 12_000;
const openedIn = new Map(); // "chain:id" → the transaction that opened it, noted while listing
export const openedTx = (net, id) => openedIn.get(`${net.key}:${id}`) || null;
async function heldFromEvents(net, owner, max) {
  const held = await balanceOf(net, owner);
  if (!held) return { ids: [], more: false };
  const want = Math.min(held, max);
  const found = new Set();
  const seen = new Set();
  const keep = async (logs) => {
    const fresh = [...new Set(logs.map((l) => l.args.id))].filter((id) => !seen.has(id)).sort((a, b) => (b > a ? 1 : -1));
    for (let i = 0; i < fresh.length && found.size < want; i += 200) {
      const part = fresh.slice(i, i + 200);
      part.forEach((id) => seen.add(id));
      const owners = await net.client.multicall({ allowFailure: true, batchSize: 32768, contracts: part.map((id) => ({ address: net.positionManager, abi: nftAbi, functionName: "ownerOf", args: [id] })) });
      part.forEach((id, k) => owners[k].status === "success" && same(owners[k].result, owner) && found.size < want && found.add(id));
    }
  };
  let to = await net.client.getBlockNumber();
  let size = to + 1n;
  const stop = Date.now() + MAX_WAIT;
  while (to >= 0n && found.size < want && (Date.now() < stop || !found.size)) {
    const from = to >= size ? to - size + 1n : 0n;
    let logs;
    try {
      logs = await transfers(net, { to: owner }, from, to);
    } catch (e) {
      if (size <= 1000n || !tooMany(e)) throw e;
      size /= size > to ? 64n : 4n;
      continue;
    }
    logs.forEach((l) => same(l.args.from, ZERO) && openedIn.set(`${net.key}:${l.args.id}`, l.transactionHash));
    await keep(logs);
    to = from - 1n;
    if (logs.length < 2000) size *= 2n;
  }
  return { ids: [...found], more: found.size < held };
}

/** When and in which transaction a position was opened (its NFT's mint): { at: ms, tx: hash | null }, or null if unknown. */
const mints = new Map();
export async function mintOf(net, tokenId) {
  const key = `${net.key}:${tokenId}`;
  if (mints.has(key)) return mints.get(key);
  let found = null;
  try {
    if (net.blockscout) {
      const { items } = await getJson(`${net.blockscout}/tokens/${net.positionManager}/instances/${tokenId}/transfers`);
      // Newest first; a position NFT rarely moves, so its mint (from the zero address) is on the first page.
      const mint = (items || []).find((x) => same(x.from?.hash, ZERO));
      if (mint?.timestamp) found = { at: Date.parse(mint.timestamp), tx: /^0x[0-9a-f]{64}$/i.test(mint.transaction_hash || "") ? mint.transaction_hash : null };
    } else {
      const [mint] = await transfers(net, { from: ZERO, id: BigInt(tokenId) });
      if (mint) found = { at: await timeOf(net, mint.blockNumber), tx: mint.transactionHash };
    }
  } catch (e) {
    found = null; // unknown for now; asked again next time
  }
  if (found) mints.set(key, found);
  return found;
}

/** The times (ms) at which `holder` sent this position away. */
export async function sentAt(net, tokenId, holder) {
  if (net.blockscout) {
    const { items } = await getJson(`${net.blockscout}/tokens/${net.positionManager}/instances/${tokenId}/transfers`);
    return (items || []).filter((x) => same(x.from?.hash, holder)).map((x) => Date.parse(x.timestamp));
  }
  const logs = await transfers(net, { from: holder, id: BigInt(tokenId) });
  return Promise.all(logs.map((l) => timeOf(net, l.blockNumber)));
}
