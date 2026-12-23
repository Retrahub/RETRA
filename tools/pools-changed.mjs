// RETRA: did the pool list really change? Used by .github/workflows/refresh-pools.yml.
// Compares app/pools.json (or the file named as argument, such as app/pools-elysium.json) with the committed copy by token and pool id only (liquidity numbers and the
// timestamp change on every run and don't matter to the Swap tab). Counts USDG pools, ETH pools and the
// USDG/ETH pools of the two-step route.
// Exit 0 = same pools (nothing to commit), exit 1 = pools were added or removed.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const idsOf = (pools) => (pools || []).map((p) => p.id.toLowerCase()).sort();
const ids = (j) =>
  JSON.stringify({
    tokens: j.tokens
      .map((t) => [t.symbol, idsOf(t.pools), idsOf(t.ethPools)])
      .sort((a, b) => a[0].localeCompare(b[0])),
    ethUsdg: idsOf(j.ethUsdgPools),
  });
const file = process.argv[2] || "app/pools.json";
const now = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const before = JSON.parse(execSync(`git show HEAD:${file}`, { encoding: "utf8" }));
const same = ids(now) === ids(before);
console.log(same ? "Pool list unchanged." : "Pool list changed.");
process.exit(same ? 0 : 1);
