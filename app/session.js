/*
 * Swap tab, step 2 of "Connect → Pick your hour → Swap": what RETRA's own pools charge now, and when New York opens
 * again. It never blocks a swap; "wait" offers a calendar reminder. Market hours come from ../assets/sessions.js.
 */
const S = window.RETRA_SESSIONS;
const box = document.querySelector("#swapHours");
let choice = "now";
let account = false;

function model() {
  const now = new Date();
  const calendar = S.sessionAt(S.nyParts(now));
  const chain = S.last();
  const key = chain && chain.stale ? "closed" : calendar; // a stale Chainlink price means the closed rules
  const open = calendar === "regular";
  const next = open ? S.nextChange(now) : S.nextChange(now, "regular");
  return { now, key, open, next, paused: !!(chain && chain.paused) };
}
const local = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

function render() {
  const m = model();
  const now = S.RULES[m.key];
  const then = m.next && S.RULES[m.next.session];
  const wait = m.next ? S.fmtDuration(m.next.at - m.now) : "";
  if (m.open) choice = "now";
  const step = (n, text, cls) => `<li class="${cls}"><span class="hours__n mono">${cls === "is-done" ? "✓" : n}</span>${text}</li>`;
  box.innerHTML = `<ol class="hours__flow" aria-label="Three steps">
      ${step(1, "Connect", account ? "is-done" : "is-on")}${step(2, "Pick your hour", "is-on")}${step(3, "Swap", account && choice === "now" ? "is-on" : "")}
    </ol>
    <div class="hours__pick" role="group" aria-label="When to swap">
      <button type="button" class="hours__opt" data-hour="now" aria-pressed="${choice === "now"}">
        <strong>Now</strong><b>${m.paused ? "Paused" : S.fmtFee(now.fee)}</b><small>${now.name}, up to ${now.cap} USDG</small>
      </button>
      ${then ? `<button type="button" class="hours__opt" data-hour="later" aria-pressed="${choice === "later"}">
        <strong>${m.open ? "After the close" : "When New York opens"}</strong><b>${S.fmtFee(then.fee)}</b><small>In ${wait}, up to ${then.cap} USDG</small>
      </button>` : ""}
    </div>
    <div class="hours__note">${noteHtml(m)}</div>`;
}
function noteHtml(m) {
  if (choice === "later") {
    return `<p>New York opens ${local.format(m.next.at)} your time. RETRA's pools are cheapest then, and the real stock is trading, so prices are easier to judge.</p>
      <button type="button" class="btn btn--ghost btn--sm" data-remind>Add to calendar</button>`;
  }
  return `<p>${m.open ? "The cheapest hours in RETRA's own pools." : "Fees and limits in RETRA's own pools. Prices can drift further from the real stock now."}<span class="hours__more"> The quotes below compare every clean pool, not only RETRA's.</span></p>`;
}

/** A calendar file for the next opening bell. */
function remind() {
  const at = model().next.at;
  const z = (d) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//RETRA//Market hours//EN", "BEGIN:VEVENT",
    `UID:open-${z(at)}@retra`, `DTSTAMP:${z(new Date())}`, `DTSTART:${z(at)}`, `DTEND:${z(new Date(at.getTime() + 9e5))}`,
    "SUMMARY:New York opens: lowest fee in RETRA pools", `URL:${location.origin}${location.pathname}#swap`,
    "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:New York opens", "TRIGGER:-PT5M", "END:VALARM", "END:VEVENT", "END:VCALENDAR",
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar" }));
  a.download = "new-york-opens.ics";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

box.addEventListener("click", (e) => {
  if (e.target.closest("[data-remind]")) return remind();
  const opt = e.target.closest("[data-hour]");
  if (!opt) return;
  const m = model();
  if (m.open && opt.dataset.hour === "later") return; // nothing to wait for: it only gets more expensive
  choice = opt.dataset.hour;
  render();
  box.querySelector(`[data-hour="${choice}"]`).focus();
});

const setAccount = (list) => {
  account = !!(list && list[0]);
  render();
};
render();
if (window.ethereum) {
  window.ethereum.request({ method: "eth_accounts" }).then(setAccount, () => {});
  window.ethereum.on?.("accountsChanged", setAccount);
}
const refresh = () => (document.hidden || document.querySelector("#viewSwap").hidden ? null : S.readHook().then(render, () => {}));
refresh();
setInterval(refresh, 60_000);
setInterval(render, 20_000);
window.addEventListener("hashchange", () => setTimeout(refresh, 0));
