/*
 * How RETRA reads Robinhood Chain: the official RPC first, the free dRPC endpoint as backup.
 * viem's own fallback() waits for the first server's full timeout, twice, before it tries the second one. Here the
 * second server is asked as soon as the first one fails or takes longer than SLOW ms, and the first good answer wins.
 * A server that was slow or failed goes second for REST ms, so one bad moment does not slow down every read after it.
 * When every server failed, all of them are asked once more after a short pause: the official RPC sometimes sends a
 * broken CORS header for a moment, and the backup can't read logs over more than 100 blocks.
 * Reads only: transactions are sent by the visitor's own wallet.
 */
import { custom, http } from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { CHAIN } from "./chain.js?v=6";

const SLOW = 2000;
const REST = 60_000;
const TIMEOUT = 12_000;
const servers = [CHAIN.rpc, CHAIN.rpcFallback].filter(Boolean).map((url) => ({ send: http(url, { timeout: TIMEOUT, retryCount: 0 })({}).request, restUntil: 0 }));

// The free dRPC plan refuses eth_getLogs over more than 100 blocks; don't wait for that answer.
const LOG_LIMIT = 100n;
const tooLong = (args) => {
  if (args?.method !== "eth_getLogs") return false;
  const f = args.params?.[0] || {};
  if (f.blockHash) return false;
  try {
    return f.toBlock === "latest" || !f.fromBlock || BigInt(f.toBlock) - BigInt(f.fromBlock) > LOG_LIMIT;
  } catch {
    return true;
  }
};

// The chain itself said no (a reverted call, for example): another server would say the same.
const final = (e) => e?.code === 3 || e?.code === -32003 || /execution reverted|gas required exceeds allowance/i.test(e?.message || "");

async function ask(args) {
  try {
    return await askOnce(args);
  } catch (e) {
    if (final(e)) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return askOnce(args);
  }
}

function askOnce(args) {
  const now = Date.now();
  const queue = servers.filter((s, i) => i === 0 || !tooLong(args)).sort((a, b) => (a.restUntil > now) - (b.restUntil > now)); // stable: the official one first
  return new Promise((resolve, reject) => {
    let open = 0;
    let done = false;
    let timer = null;
    const settle = (fn, value) => {
      done = true;
      clearTimeout(timer);
      fn(value);
    };
    const next = () => {
      clearTimeout(timer);
      const server = queue.shift();
      if (!server) return;
      open++;
      timer = setTimeout(() => {
        server.restUntil = Date.now() + REST;
        next();
      }, SLOW);
      server.send(args).then(
        (result) => done || settle(resolve, result),
        (e) => {
          open--;
          if (done) return;
          if (final(e)) return settle(reject, e);
          server.restUntil = Date.now() + REST;
          if (queue.length) next();
          else if (!open) settle(reject, e);
        }
      );
    };
    next();
  });
}

/** The transport for every read client on the site. */
export const chainTransport = () => custom({ request: ask }, { retryCount: 1 });
