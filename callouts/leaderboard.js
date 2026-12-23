/*
 * Live callouts page: draws the caller leaderboard, the activity numbers and the latest activity. The numbers and the
 * scoring are in data.js, which the home page uses too.
 */
import { CHAIN, CONTRACTS } from "../app/chain.js?v=6";
import { netOf } from "../app/nets.js?v=2";
import { avatarStyle, esc, short, timeAgo, txLink } from "../app/callout-lib.js?v=3";
import { MIN_CALLS, allCallouts, byCaller, countCallers, fmtPct, poolsConfig, readActivity, same, scoreAll, timeOfBlock } from "./data.js?v=3";

const BUILDER = "0x7518961Fb9CbDE1192a3c2F107C2D55c28021051"; // posted the first callout
const $ = (s) => document.querySelector(s);

/* ---------- drawing ---------- */
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
function renderBoard(callers) {
  const box = $("#board");
  const post = '<a class="btn btn--callouts btn--sm" href="../app/#positions">Post a callout</a>';
  if (!callers.length) {
    box.innerHTML = `<div class="empty board-empty"><p><strong>No callouts yet.</strong> Post the first one: it takes an open position in a RETRA pool and one signature.</p>${post}</div>`;
    return;
  }
  // Nobody is ranked before MIN_CALLS scored callouts, so until then there is no table to show.
  if (!callers.some((x) => x.ranked)) {
    const calls = callers.reduce((n, x) => n + x.calls, 0);
    const solo = callers.length === 1 && same(callers[0].address, BUILDER) ? " That one is from the person who builds RETRA." : "";
    box.innerHTML = `<div class="empty board-empty"><p><strong>The leaderboard opens when a caller has ${MIN_CALLS} scored callouts.</strong> One lucky call shouldn't put anyone on top, so nobody is ranked before that. So far there ${calls === 1 ? "is" : "are"} ${plural(calls, "callout")} from ${plural(callers.length, "caller")}.${solo}</p>${post}</div>`;
    return;
  }
  let rank = 0;
  const body = callers.map((x) => {
    const notes = [x.waiting && `${x.waiting} waiting for the next Chainlink price`, x.unscored && `${x.unscored} without a usable price`, x.ended && `${x.ended} ended`].filter(Boolean);
    return `<tr>
      <td class="board__rank mono">${x.ranked ? ++rank : '<span title="A rank needs 3 scored callouts">New</span>'}</td>
      <td><span class="board__who"><span class="cc__avatar" style="${avatarStyle(x.address)}" aria-hidden="true"></span><a class="mono" href="${CHAIN.explorer}/address/${esc(x.address)}" target="_blank" rel="noopener">${short(x.address)}</a></span></td>
      <td class="board__avg ${x.avg === null ? "" : x.avg > 0.005 ? "is-up" : x.avg < -0.005 ? "is-down" : ""}">${x.avg === null ? "Not yet" : fmtPct(x.avg)}</td>
      <td>${x.scored.length ? `${x.up} of ${x.scored.length}` : "–"}</td>
      <td>${plural(x.calls, "callout")}${notes.length ? `<small>${esc(notes.join(", "))}</small>` : ""}</td>
    </tr>`;
  }).join("");
  box.innerHTML = `<div class="board__scroll"><table class="board"><thead><tr><th>Rank</th><th>Caller</th><th>Average result</th><th>Went up</th><th>Posted</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

const put = (key, text) => document.querySelectorAll(`[data-snap="${key}"]`).forEach((el) => (el.textContent = text));

async function activity(cfg, callouts) {
  const symbol = new Map(cfg.pools.map((p) => [p.poolId.toLowerCase(), p.symbol]));
  const pair = (id) => `${symbol.get(id.toLowerCase()) || "?"} / USDG`;
  const { swaps, moves, positions, volumeText } = await readActivity(cfg);
  put("positions", positions.toLocaleString("en-US"));
  put("volume", volumeText);
  put("swaps", `in ${plural(swaps.length, "swap")}`);
  // Until somebody swaps, the number of pools says more than "0 USDG".
  $("#numVolume").hidden = !swaps.length;
  $("#numPools").hidden = !!swaps.length;
  $("#numsNote").hidden = true; // the numbers are live now

  const chainEvents = await Promise.all(
    [...swaps, ...moves]
      .sort((a, b) => Number(b.blockNumber - a.blockNumber))
      .slice(0, 8)
      .map(async (l) => {
        const at = await timeOfBlock(l.blockNumber);
        const tx = l.transactionHash;
        if (l.eventName === "SessionSwap") return { at, tx, kind: "Swap", text: `${(Number(l.args.usdgAmount) / 1e6).toFixed(2)} USDG in ${pair(l.args.id)}, fee ${(l.args.fee / 1e4).toFixed(2)}%` };
        const id = same(l.args.sender, CONTRACTS.positionManager) ? ` #${BigInt(l.args.salt)}` : "";
        return { at, tx, kind: "Liquidity", text: `${l.args.liquidityDelta > 0n ? "Added to" : "Withdrawn from"} ${pair(l.args.id)}, position${id}` };
      })
  );
  const posts = callouts.slice(0, 8).map((c) => ({ at: Date.parse(c.createdAt), kind: "Callout", text: `${short(c.address)} posted on position #${c.tokenId}${c.chain && c.chain !== "robinhood" ? ` on ${netOf(c.chain).chain.name}` : ""}`, href: `#callout-${c.id}` }));
  const list = [...chainEvents, ...posts].sort((a, b) => b.at - a.at).slice(0, 8);
  $("#activity").innerHTML = list.length
    ? `<ul class="acts">${list.map((e) => `<li><span class="acts__kind acts__kind--${e.kind.toLowerCase()}">${e.kind}</span><span>${esc(e.text)}</span><time class="muted" datetime="${new Date(e.at).toISOString()}">${timeAgo(new Date(e.at).toISOString())}</time><a class="mono" href="${e.tx ? txLink(esc(e.tx)) : esc(e.href)}"${e.tx ? ' target="_blank" rel="noopener"' : ""}>${e.tx ? "Transaction ↗" : "Proof"}</a></li>`).join("")}</ul>`
    : '<p class="muted">Nothing yet.</p>';
}

(async function start() {
  const failed = (id, what) => (e) => {
    console.error(`RETRA callouts: ${what} failed`, e);
    $("#numsNote").textContent = `${$("#numsNote").textContent.replace(/ Couldn't.*$/, "")} Couldn't load the latest numbers just now, so these are the last checked ones.`;
    if (id === "#board") return; // the page already says what the leaderboard needs
    $(id).innerHTML = `<p class="muted">Couldn't read this from the chain right now. Reload the page to try again.</p>`;
  };
  let callouts, cfg;
  try {
    [callouts, cfg] = await Promise.all([allCallouts(), poolsConfig()]);
  } catch (e) {
    failed("#board", "leaderboard")(e);
    return failed("#activity", "activity")(e);
  }
  put("callouts", callouts.length.toLocaleString("en-US"));
  put("callers", countCallers(callouts).toLocaleString("en-US"));
  await Promise.all([
    scoreAll(callouts, cfg).then((rows) => {
      renderBoard(byCaller(rows));
      // callouts.js shows and sorts by these
      window.dispatchEvent(new CustomEvent("retra:scores", { detail: new Map(rows.map((r) => [r.c.id, r.score])) }));
    }).catch(failed("#board", "leaderboard")),
    activity(cfg, callouts).catch(failed("#activity", "activity")),
  ]);
})();
