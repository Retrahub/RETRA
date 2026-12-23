/*
 * Home page: live numbers and the top of the caller leaderboard. The page already shows the last checked numbers
 * (tools/snapshot.mjs), so nothing here is needed to read it: when the chain can't be reached, they stay.
 */
const $ = (s) => document.querySelector(s);
const snap = (key, text) => document.querySelectorAll(`[data-snap="${key}"]`).forEach((el) => (el.textContent = text));
const num = (n) => n.toLocaleString("en-US");

function showVolume(act) {
  // Until somebody swaps, the number of pools says more than "0 USDG".
  if (!act.swaps.length) return;
  snap("volume", act.volumeText);
  $("#factVolume").hidden = false;
  $("#factPools").hidden = true;
}

function row(x, rank, lib) {
  const tone = x.avg === null ? "" : x.avg > 0.005 ? "is-up" : x.avg < -0.005 ? "is-down" : "";
  const calls = `${x.calls} callout${x.calls === 1 ? "" : "s"}${x.ranked ? "" : `, ${lib.MIN_CALLS - x.scored.length} more scored for a rank`}`;
  return `<li class="${x.ranked ? "" : "is-new"} ${tone}"><b>${rank || "New"}</b><i style="${lib.avatarStyle(x.address)}" aria-hidden="true"></i><span><a href="callouts/#leaderboard">${lib.short(x.address)}</a><small>${calls}</small></span><em>${x.avg === null ? "no result yet" : lib.fmtPct(x.avg)}</em></li>`;
}
function showRanks(callers, lib) {
  const ranked = callers.filter((x) => x.ranked).slice(0, 5);
  if (!ranked.length) return; // the card keeps saying when the leaderboard opens
  $("#ranks").hidden = false;
  $("#ranksEmpty").hidden = true;
  const rows = ranked.map((x, i) => row(x, i + 1, lib));
  for (let n = ranked.length + 1; n <= 3; n++) rows.push(`<li class="is-open"><b>${n}</b><span>Open</span>${n === 1 ? "<em>could be you</em>" : ""}</li>`);
  const next = callers.find((x) => !x.ranked);
  if (rows.length < 5 && next) rows.push(row(next, 0, lib));
  $("#ranks").innerHTML = rows.join("");
  $("#ranksNote").textContent = ranked.length
    ? "Worked out in your browser from the chain and Chainlink."
    : `Nobody has a rank yet. It takes ${lib.MIN_CALLS} scored callouts.`;
}

async function live() {
  const lib = await import("../callouts/data.js?v=4");
  const [callouts, cfg] = await Promise.all([lib.allCallouts(), lib.poolsConfig()]);
  snap("callouts", num(callouts.length));
  snap("callers", num(lib.countCallers(callouts)));
  await Promise.all([
    lib.readActivity(cfg).then((act) => {
      snap("positions", num(act.positions));
      showVolume(act);
      $("#factsNote").textContent = `Live from Robinhood Chain, block ${num(act.block)}`;
    }),
    lib.scoreAll(callouts, cfg).then((rows) => showRanks(lib.byCaller(rows), lib)),
  ]);
}

// The page comes first: start once it has loaded and the browser has nothing better to do.
const start = () => live().catch((e) => console.warn("RETRA: no live numbers right now, keeping the last checked ones", e));
const idle = () => ("requestIdleCallback" in window ? requestIdleCallback(start, { timeout: 2500 }) : setTimeout(start, 600));
if (document.readyState === "complete") idle();
else addEventListener("load", idle);
