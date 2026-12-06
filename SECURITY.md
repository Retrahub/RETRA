# Security policy and bug bounty

RETRA is an **unaudited beta**. Its contracts run on Robinhood Chain mainnet with small caps. Please help us find problems before the caps go up.

## How to report

Report privately through GitHub: **[Report a vulnerability](https://github.com/Retrahub/RETRA/security/advisories/new)** (Security tab → "Report a vulnerability").

Please include:

- what is affected (contract and function, or page and URL),
- the impact, and who could lose what,
- steps to reproduce: ideally a test or a script that runs on a local fork of Robinhood Chain (see `contracts/AUDIT.md` for how to start one).

Do not open a public issue for a vulnerability, and do not post it anywhere before it is fixed. We reply within 72 hours.

## Scope

| In scope | Where |
|---|---|
| `RetraSessionHook` (RETRA Pools): session clock, fees, caps, Chainlink price check, pool creation | `contracts/contracts/pools/`, address in `contracts/deployments/mainnet.json` |
| `RetraProof` (USDG bounty escrow) | `contracts/contracts/RetraProof.sol`, `0x6020EEF028AaF3CC0BFc54249B2327319c1Cb87F` |
| Website and app transaction building (wrong amounts, wrong recipients, missing slippage limits, XSS) | `index.html`, `app/` |
| Callouts API (sign-in, ownership checks) | `api/` |

Out of scope:

- Bugs in Uniswap v4, Permit2, Chainlink feeds, Robinhood stock tokens or USDG themselves (report those to their teams).
- The owner key acting maliciously within its documented powers (see "Trust assumptions" in `contracts/AUDIT.md`). A way for the owner to go *beyond* those powers is in scope.
- Filling a pool's beta caps with many small swaps (known, and it costs the attacker fees).
- Price moves, impermanent loss and normal market risk.
- Spam, social engineering, phishing, physical attacks, and denial of service against the website host or public RPCs.

## Rewards

The bounty is in USDG, paid from the RETRA treasury, for the first valid report of each issue:

| Severity | Example | Reward |
|---|---|---|
| Critical | LP or bounty funds can be taken or locked forever | to be announced |
| High | Swaps can be forced at a far-off price, caps or the price check can be bypassed | to be announced |
| Medium | Wrong session, fee or cap applied; a funder cannot get a refund they are owed | to be announced |
| Low | Website shows wrong numbers that could mislead a user | credit in the release notes |

The reward amounts are set by the owner and will be published here. Until then, valid reports are credited publicly (if you want) and reviewed first.

## Safe harbor

We will not take action against research done in good faith that follows this policy: test on a local fork rather than mainnet, do not access other people's funds or data, and give us reasonable time to fix before disclosure.
