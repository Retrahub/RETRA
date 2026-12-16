# RETRA contracts: audit package

Everything an auditor (or anyone checking the code) needs to review RETRA's contracts. Both contracts are **unaudited beta** code on Robinhood Chain mainnet (chain id 4663) with small caps.

## Scope

| File | What it is | Deployed |
|---|---|---|
| `contracts/pools/RetraSessionHook.sol` | Uniswap v4 hook for stock-token/USDG pools (RETRA Pools) | see `deployments/mainnet.json` → `RetraPools.hook` |
| `contracts/pools/NYSession.sol` | New York time and US daylight-saving calendar maths | library, inside the hook |
| `contracts/RetraProof.sol` | USDG bounty escrow for research replication | `0x6020EEF028AaF3CC0BFc54249B2327319c1Cb87F` |

Out of scope: `contracts/test/*` (test mocks), Uniswap v4 core/periphery, Permit2, Chainlink, Robinhood stock tokens, USDG.

Compiler: solc 0.8.28, optimizer 200 runs, EVM `cancun`, no via-IR. Dependencies: OpenZeppelin Contracts 5.4.0, `@uniswap/v4-core` 1.0.2.

## How to run everything

```bash
cd contracts
npm install
npm test              # 79 tests: RetraProof (21) and RetraSessionHook (58), the hook against Uniswap's real PoolManager build
npm run fork:pools    # dress rehearsal on a local fork of Robinhood Chain mainnet: real PoolManager, feeds, tokens, Quoter, PositionManager
```

## RetraSessionHook (RETRA Pools)

**What it does.** One Uniswap v4 pool per Robinhood stock token, paired with USDG, dynamic LP fee, tick spacing 10. Permissions: `beforeInitialize`, `beforeSwap`, `afterSwap` only (address bits `0x20C0`).

1. `beforeSwap` works out the New York session (`sessionAt`): trading day = New York date of (local time + 4 h); weekends and calendar holidays are Closed; then Overnight (20:00–04:00), Pre-market (04:00–09:30), Regular (09:30–16:00, or 13:00 on early-close days), After-hours (until 20:00). If the session is not Closed but the Chainlink price is unusable (≤ 0, older than `maxFeedAge` = 26 h, or the stock token reports `oraclePaused()`), the pool uses the Closed rules. It returns that session's fee with the override flag and stores the session and pre-swap `sqrtPriceX96` in transient storage.
2. `afterSwap` takes the USDG side of the swap delta and enforces the per-swap cap and the per-window cap (window = clock hour; Closed = trading day). While the price is live and the session has a price band, it reverts if the pool price ends further than the band from the Chainlink price **and** further than it was before the swap (so swaps toward the Chainlink price are always allowed). It clears the transient slot and emits `SessionSwap`.
3. `beforeInitialize` always reverts: pools can only be created by the owner through `createPool`, whose own `initialize` call skips the callback (Uniswap's no-self-call rule). `createPool` starts the pool at the Chainlink price.

**Beta rules (owner can change within limits):**

| Session | LP fee | Max per swap | Max per window | Price band |
|---|---|---|---|---|
| Regular | 0.05% | 50 USDG | 500 USDG / hour | ±2% |
| Pre-market, After-hours | 0.30% | 25 USDG | 250 USDG / hour | ±3% |
| Overnight | 0.50% | 25 USDG | 250 USDG / hour | ±5% |
| Closed (also stale price) | 1.00% | 10 USDG | 100 USDG / day | off |

**Invariants we expect to hold:**

- The hook never holds tokens and has no add/remove-liquidity callbacks: liquidity can always be added and withdrawn, also while paused or when a pool is inactive.
- Only the owner can create pools with this hook; every pool starts at the Chainlink price of its feed.
- Every swap pays exactly the fee of the session whose rules applied, and that session is Closed whenever the price is stale or paused.
- No swap ends with the pool price further than the band from a live Chainlink price unless it moved the price closer.
- The USDG volume per swap and per window never exceeds the caps of the session whose rules applied.
- `sessionAt` matches the America/New_York time zone (tested on 600+ random times 2026–2030 and every 15 minutes around both DST switches).

**Trust assumptions (owner powers).** The owner (currently the deployer EOA; to move to a Safe via `Ownable2Step`) can: create pools for new tokens, pause swaps, deactivate a pool's swaps, change a pool's feed, change each session's fee (≤ 3%), band (≤ 50%) and caps (any, 0 = none), change `maxFeedAge` (1 h–7 d), and edit the holiday calendar. The owner cannot move or lock LP funds. A malicious or careless owner could set unfair fees or caps, set a bad feed (which can only block swaps, not take funds) or let the calendar run out (2027 holidays are loaded; later years must be added).

**Known limitations.**

- The holiday calendar is stored on-chain and must be extended each year.
- After-hours on early-close days runs to 20:00 (real markets close the after-hours session at 17:00).
- Chainlink stock feeds have a 24 h heartbeat and a 0.5% deviation threshold, and pause on weekends: after a weekend the pools use the Closed rules until the first feed update.
- The USDG side is taken as $1; there is no USDG/USD check.
- Caps can be used up by someone making many small swaps (they pay fees for it); this can delay other traders until the next window.
- The price band uses the Chainlink price, which can lag the real price by up to the 0.5% deviation threshold.

## RetraProof (USDG bounty escrow)

See `README.md` ("RetraProof") for the flow. Invariants: the contract's USDG balance equals the sum of open bounties; a bounty is paid only when two different active nodes submit the same result hash and verdicts; funders can always get their money back after the deadline if no match happened; the owner has no function that moves escrowed funds. Owner powers: node list (new nodes active after 2 days), fee for new bounties (≤ 5%), per-bounty cap, pause (never blocks cancel/refund).

## Self-review, December 2026

RETRA's own check, done by its AI coding assistant: **not an outside audit, and no promise that the code is free of bugs.** It covered a read-through of both contracts, a Slither 0.11.6 scan, and attack attempts on a local chain (kept as tests).

**Result.** No way to take deposited funds was found. Slither listed 27 items (22 for the hook, 5 for RetraProof). All were false positives or informational: the clock's modulo flagged as "weak randomness", calendar maths, timestamps, transient-storage assembly, unused return values.

**Open findings, most important first.** None is fixed in the deployed contracts; 2 to 5 need new ones.

1. **One key controls everything.** The owner is a single wallet. If its key is stolen, the thief can pause swaps, raise fees to 3% and remove caps and price bands, but can't move or lock LP funds. Fix: move ownership to a multi-signature wallet (no redeploy needed).
2. **The price of an empty pool can be moved for free while the market is closed**, because the closed rules have no price band. Someone who then adds liquidity at that price can lose money to arbitrage. The Pools page compares with the last Chainlink price, warns above 2% and asks again above 5%; other apps may not.
3. **Blocking a pool is cheap.** In regular hours about 0.25 USDG in fees uses up one pool's 500 USDG hourly cap, and whoever provides the liquidity earns that fee back. No funds are lost, but others must wait for the next window.
4. **The price band can be jumped.** When a pool is already outside its band, a swap may end outside it on the other side, as long as it ends slightly closer to the Chainlink price.
5. **RetraProof has no commit-reveal.** The first run is public, so a second approved node can copy it and still be paid. The contract has never held a bounty (0 USDG, 0 bounties on 15 December 2026) and should not be used before this is fixed.

## Getting a professional audit

None is planned at the moment. If that changes, suggested order: (1) a competitive audit (for example Code4rena, Sherlock or Cantina) or a firm review of the ~600 lines in scope; (2) raise caps only after fixes are deployed and re-verified. Problems found in the meantime can be reported privately as described in `../SECURITY.md` (no bug bounty).
