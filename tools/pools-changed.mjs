// RETRA: did the pool list really change? Used by .github/workflows/refresh-pools.yml.
// Compares app/pools.json with the committed copy by token and pool id only (liquidity numbers and the
// timestamp change on every run and don't matter to the Swap tab).
// Exit 0 = same pools (nothing to commit), exit 1 = pools were added or removed.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const ids = (j) =>
  JSON.stringify(
    j.tokens
      .map((t) => [t.symbol, t.pools.map((p) => p.id.toLowerCase()).sort()])
      .sort((a, b) => a[0].localeCompare(b[0]))
  );
const now = JSON.parse(readFileSync(new URL("../app/pools.json", import.meta.url), "utf8"));
const before = JSON.parse(execSync("git show HEAD:app/pools.json", { encoding: "utf8" }));
const same = ids(now) === ids(before);
console.log(same ? "Pool list unchanged." : "Pool list changed.");
process.exit(same ? 0 : 1);
