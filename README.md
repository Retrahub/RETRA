# RETRA

**Stock pools on New York time. Callouts with a real position behind them.**

🌐 **Website:** https://retrahub.app · 🔵 **App:** https://retrahub.app/app/

RETRA is a market for stock tokens on Robinhood Chain (AAPL, NVDA, TSLA and more), with Swap, callouts, Tail and Portfolio also on Elysium. It never holds user funds: every transaction is signed in the user's own wallet and goes straight to Uniswap v4 contracts on chain.

| Tool | What it does | Status |
|---|---|---|
| **Swap** | Compares every clean pool, picks the best route (split across two pools when that pays more), checks the price against Chainlink, and supports "Pay" or "Get exactly" | **Live** |
| **Portfolio** | ETH, USDG and stock-token balances of any wallet, in dollars (read only) | **Live** |
| **Pools** | 12 stock/USDG pools whose fees and swap caps follow the New York trading session | **Live** (mainnet, small caps) |
| **Callouts** | Uniswap v4 LP positions turned into posts that are checked on chain, with honesty checks and a **Tail** button to open the same position | **Live** |

Other pages: beginner guide `guide/`, docs `docs/`, contracts and owner powers `security/`, terms, risks and privacy `terms/`, visitor stats `stats/`. The site is English only and can be installed on a phone ("Add to Home screen").

The old addresses https://retrahub.netlify.app and https://retrahub.github.io/RETRA/ forward to https://retrahub.app. Every push to `main` redeploys the site.


## Swap

- **Live quotes** for 13 stock tokens (AAPL, NVDA, TSLA, SPY, QQQ, MSFT, GOOGL, AMZN, META, PLTR, AMD, COIN, NFLX) against USDG or ETH, from the official **Uniswap v4 Quoter** (`0x8dc1…8f94`) for every pool. The best pool is marked and the gap to the others is shown. Quotes refresh every 15 seconds.
- **Buy or sell** with USDG or ETH, directly in RETRA through the official Uniswap contracts (`app/swap-tx.js`):
  1. `token.approve(Permit2, exact amount)`, only when the allowance is too low.
  2. `Permit2.approve(token, Universal Router, exact amount, 30 minutes)`, only when needed.
  3. `UniversalRouter.execute` (`V4_SWAP`: `SWAP_EXACT_IN_SINGLE` → `SETTLE_ALL` → `TAKE_ALL`) on the best pool, with a minimum output from the chosen slippage (0.1% / 0.5% / 1%).

  Every swap is **simulated on chain** from the user's address before the wallet is asked to sign, and is not sent if the simulation fails. The Universal Router on Robinhood Chain (`0x204F…0498`, v2.1.2) has an extra `minHopPriceX36` field in `ExactInputSingleParams` (checked against the verified source); RETRA sets it to 0 while `amountOutMinimum` still applies.
- **Split route:** RETRA also tries splitting an order across the two best pools (10%–90%). If that returns at least 0.02% more than the best single pool, "Split route" is shown first and used: one transaction with two `SWAP_EXACT_IN_SINGLE`, one `SETTLE_ALL` and one `TAKE_ALL` (the minimum applies to the total).
- **ETH:** with ETH, RETRA compares direct token/ETH pools with the two-step route **ETH → USDG → token** (and back when selling) and picks the better one. Two steps are still one transaction. Paying with ETH needs no approval; 0.0001 ETH is kept for gas.
- **Fair-price check (Chainlink):** the best route is compared with the token's Chainlink price, read from the feed on chain (`app/prices.js`). Green when normal, yellow when more than 3% worse, red when more than 10% worse (the swap button then asks for confirmation). When US markets are closed Chainlink doesn't move, so the note is informational. NFLX has no Chainlink feed on Robinhood Chain yet.
- **Get exactly:** the user types the amount to **receive** (for example exactly 1 AAPL) and RETRA works out the cost (`quoteExactOutputSingle`). The transaction is `SWAP_EXACT_OUT_SINGLE` → `SETTLE_ALL` (maximum to pay) → `TAKE_ALL`; with ETH, `SWEEP` returns the unused ETH in the same transaction.
- **Your recent swaps:** the connected wallet's swap history from Blockscout. Only real tokens from RETRA's list count, because fake tokens pose as "USDG".
- **Safety filter:** only pools **without unknown hooks** and with a **fee of 1% or less** are shown. Many pools on Robinhood Chain charge 50–99% (traps) or run unchecked hook code.
- **Elysium:** the Chain switch (`app/nets.js`) runs the same Swap, My positions, callouts, Tail and Portfolio on Elysium (chain ID 99901, gas HYPE) through Uniswap's v4 contracts there, with wrapped xStocks from `app/pools-elysium.json` (made by `tools/discover-elysium.mjs`, which checks every token against Elysium's bridge). Paying with USDC goes USDC → HYPE → token. The fair-price check reads Chainlink on Robinhood Chain and multiplies by the wrapper's shares per token. `node tools/swap-sim-elysium.mjs` simulates every swap type and `node tools/tail-sim-elysium.mjs` every kind of Tail. In a HYPE pair Tail sends HYPE along and sweeps the unused part back in the same transaction. Positions there are found from the PositionManager's Transfer events (`app/nft.js`), since Elysium has no Blockscout API; the API stores such a callout's position as `elysium:<id>`. RETRA's own contracts are not deployed there: RetraSessionHook needs a stock price feed on the same chain, and on 2026-12-24 Elysium had none (its EL1Read precompile was not live).
- **Phones:** without a wallet in the browser, the app offers "Open in OKX Wallet / MetaMask" (`assets/wallet-links.js`).
- **Swap on Uniswap** stays available as an alternative, with token and amount filled in.

## Pools (RetraSessionHook)

`contracts/contracts/pools/RetraSessionHook.sol` is a Uniswap v4 hook for 12 stock/USDG pools (AAPL, NVDA, TSLA, SPY, QQQ, MSFT, GOOGL, AMZN, META, PLTR, AMD, COIN; NFLX has no Chainlink feed on Robinhood Chain).

- Before every swap the hook reads the New York session (daylight saving time and the NYSE holiday calendar included) and sets the LP fee: 0.05% regular hours, 0.30% pre-market and after-hours, 0.50% overnight, 1.00% closed.
- After every swap: per-swap and per-hour caps (per day when closed) in USDG, and while Chainlink is live, a swap may not push the pool price further outside the price band (±2% in regular hours) unless it moves it closer.
- A stale Chainlink price (older than 26 hours) or `oraclePaused()` on the token puts the pool on closed-market rules.
- The hook holds no funds and has no add/remove-liquidity callbacks, so LPs can always withdraw, even while paused.
- Only the owner can create pools, and they start at the Chainlink price.

The **Pools** tab (`app/pools.js`, liquidity maths in `app/lp-tx.js`) adds liquidity in a **±10%** (default), **±25%** or **full** range around the current price, shows the gap to Chainlink (warning above 2%, confirmation above 5%) and the largest swap that still fits the price band, and can buy the missing stock through Swap ("Get exactly").

**Syncing an empty pool's price:** an empty pool's price doesn't move on its own, so it drifts from the real price and the first LP would pay the gap. When the gap is at least 0.5% and the pool is (nearly) empty, "Add liquidity" first brings it to Chainlink (`syncPlan` in `app/lp-tx.js`): a tiny ±1 USDG position starting exactly at the Chainlink price, then a swap of a few cents that moves the price there. The hook allows it because the swap moves the price closer. If the swap would need more than 5 USDG, the pool is treated as having real liquidity and its price is left to traders.

The pool list for the website is `app/retra-pools.json`, written by the deploy script.

## Callouts and Tail

- **Sign in with a wallet:** one signed message (EIP-191, similar to Sign-In with Ethereum), no gas. The server checks the signature against a one-time nonce and issues a 24-hour session.
- **Post a callout:** under *My positions*, an open position has **Post callout** (up to 280 characters). The server checks on chain that the wallet owns the position and that it still holds liquidity. Links and 0x addresses are blocked (anti-phishing), at most 10 callouts an hour, one callout per position.
- **Feed and `callouts/`:** every callout next to its proof (the transaction that opened the position, its current owner and size), re-read from the chain every 30 seconds. The leaderboard opens once a caller has 3 scored callouts.
- **Tail:** opens the same pool and price range as a callout from the user's own wallet (`app/tail.js`).

Position data comes straight from Robinhood Chain: the Uniswap v4 PositionManager (`0x58da…4fa7`) via Multicall3, StateView (`0xf333…673b`) for current prices, and Blockscout for the list of a wallet's position NFTs. Chain settings and contract addresses are in `app/chain.js`.

## API (Cloudflare Worker + D1)

🔌 **API:** https://retra-api.retra-api.workers.dev (check: `/health`)

The code is in `api/`. It uses dRPC's free public endpoint (`robinhood.drpc.org`) with the official Robinhood RPC as backup, because the official RPC answers 429 to Cloudflare's shared IPs. Endpoints: `POST /auth/nonce`, `POST /auth/verify`, `POST /auth/logout`, `GET /me`, `GET /callouts`, `POST /callouts`, `POST /hit`, `POST /err`, `GET /stats`.

```bash
cd api
npm install
npm run db:local      # create the tables in a local database
npm run dev           # API on http://127.0.0.1:8787
npm run deploy        # deploy after changing the API
```

For local tests, `api/.dev.vars` may contain `DEV_ALLOW_ANY_OWNER="true"` so posting skips the owner check. It only works on localhost, and the file is never committed or deployed.

## Smart contracts (`contracts/`)

Hardhat, with its own `package.json` so the website stays build-free. The website and API never need a private key: visitors sign with their own wallets. The deployer key is used only for deploys, from the owner's own terminal.

```bash
cd contracts
npm install
npm test               # contract tests (RetraProof + RETRA Pools, the hook tested against the real Uniswap PoolManager)
npm run fork:pools     # dry run on a mainnet fork: real PoolManager, feeds, tokens, Quoter and PositionManager
npm run deploy:pools   # mainnet: hook + calendar + 12 pools; asks you to type yes (safe to re-run)
```

- The key lives **only** in `contracts/.env`, which git ignores, so it is never pushed or published. The key scripts refuse to run outside a real terminal.
- Use a dedicated deployer wallet with just enough ETH for gas, and back the key up yourself.
- Deployed addresses: `contracts/deployments/<network>.json`.

**RetraProof** (`contracts/contracts/RetraProof.sol`) is a USDG bounty escrow for replication runs: a funder locks USDG; once two different registered nodes submit the same verdicts, the bounty is paid 50/50 to them; otherwise the funder can cancel (before any run) or anyone can trigger a full refund after the deadline. The owner cannot move escrowed funds. Ownership moves in two steps (`transferOwnership`, then `acceptOwnership`).

Design, invariants, owner powers and known limits: [`contracts/NOTES.md`](contracts/NOTES.md). Reporting a security problem: [`SECURITY.md`](SECURITY.md).

## Automatic tests

- `node tools/swap-sim.mjs AAPL NVDA` builds swaps with the app's own code (`app/swap-tx.js`) and runs them with `eth_simulateV1` on real chain data, from a made-up address given 2 ETH only inside the simulation (no real money, no keys): ETH → USDG, USDG → stock (single and split), ETH → stock (direct and via USDG), stock → ETH/USDG, every "Get exactly" variant, plus two cases that must fail.
- `node tools/pools-sim.mjs` tries all 12 RETRA pools the same way: sync the price to Chainlink, add ±10% liquidity, buy and sell about 5 USDG, then withdraw everything (at least 98% of the value must come back).
- `node tools/tail-sim.mjs` and `node tools/tail-sim-elysium.mjs` try Tail the same way: which pools it must refuse, adding liquidity in four kinds of range, and withdrawing it again.
- GitHub Actions runs these **every Monday** and whenever swap code or the pool list changes (`.github/workflows/swap-tests.yml`).
- `node tools/discover-pools.mjs` rebuilds `app/pools.json` from `Initialize` events on the PoolManager. It runs every Monday (`.github/workflows/refresh-pools.yml`) and commits only when pools were added or removed (`tools/pools-changed.mjs`).

## Visitor stats (cookie-free)

RETRA counts visits itself; see https://retrahub.app/stats/ (or `GET https://retra-api.retra-api.workers.dev/stats?days=30`).

- `assets/canonical.js` (in every page) sends one `POST /hit` with the page path, only on `retrahub.app`, and not when the browser sends Do Not Track / Global Privacy Control.
- The API stores views per day per page. Visitors are counted once a day by SHA-256 of (random daily salt, IP, browser); the salt is deleted when the day ends and the hash after two days. No cookies, no stored IPs. Bots, localhost and other sites are ignored.
- Errors from RETRA's own code go to `POST /err` (no wallet addresses, kept 30 days).

## Project layout

```
index.html        landing page (assets/home.css)
styles.css        shared styles for the other pages
config.js         settings: $RETRA contract addresses (Robinhood Chain, Elysium), button links, community links
script.js         landing page: New York session clock, sample quote, latest callouts
serve.js          small static server for local preview
app/              the app: index.html, app.js, swap.js, swap-tx.js, pools.js, lp-tx.js, portfolio.js, tail.js, prices.js, chain.js
callouts/         live callouts, leaderboard, search; data.js = scoring and activity
guide/ docs/ about/ security/ terms/ stats/   content pages (assets/doc.css)
assets/           logo, icons, share picture, canonical.js, mobile-nav.js, activity.js, sessions.js, wallet-links.js
api/              Cloudflare Worker + D1 (sign-in, callouts, stats)
contracts/        Hardhat: RetraProof.sol, pools/RetraSessionHook.sol, tests, deploy scripts, NOTES.md
tools/            pool discovery, swap/pool/tail simulations, snapshot.mjs (writes the latest real numbers into the pages), share-image renderer
.github/workflows/  weekly pool refresh and swap tests
404.html, robots.txt, sitemap.xml, .well-known/security.txt
```

No build step and no dependencies for the website.

## Settings (`config.js`)

```js
contractAddress: "0x...",            // once set, every page switches from "not launched" to "live" with this address
links: {
  swap: "app/#swap",
  guide: "guide/",
  x: "https://x.com/...",            // footer Community column (empty = hidden)
  telegram: "https://t.me/...",      // footer Community column (empty = hidden)
},
```

## Run locally

```bash
node serve.js
```

Then open http://localhost:5173.
