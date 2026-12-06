# RETRA

## Scope: this project only
- Work only inside this folder (`D:\RETRA`). Never open, read, search, copy from, reference or change any other project or folder on this computer, and never suggest using another project's code, wallets, keys, contracts, deployments or accounts.
- Everything RETRA needs lives here: website, app, API (`api/`), smart contracts (`contracts/`). If something seems to be missing, build it here or ask the owner; do not look for it elsewhere.
- `.claude/settings.local.json` (not committed) blocks file reads and writes outside this folder for Claude sessions started here.

## GitHub
- Account: **Retrahub** only. Repo `Retrahub/RETRA` (branch `main`), live on GitHub Pages: https://retrahub.github.io/RETRA/
- RETRA has its own gh login in `GH_CONFIG_DIR=C:\Users\TUF DASH\.config\gh-retra` (set for Claude sessions in `.claude/settings.local.json`), and this repo's local git credential helper uses that config. Never run `gh auth switch`, `gh auth setup-git` or change the global git config: that would affect other projects.
- The repo and GitHub Pages are public: every committed file is visible. Never commit keys or `.env` files.

## Auto-publish (owner's choice: every change goes live)
- A Stop hook in `.claude/settings.local.json` runs `.claude/hooks/autopush.ps1` (both local, not committed) at the end of every Claude turn in a session started in `D:\RETRA`: it commits all changes and pushes to `main`. It refuses to commit `.env`-type files or anything that looks like a private key, and never force-pushes.
- Sessions started in another folder don't load that hook: at the end of such a turn run `'{}' | powershell -NoProfile -ExecutionPolicy Bypass -File D:\RETRA\.claude\hooks\autopush.ps1` yourself.
- A push to `main` redeploys both sites: GitHub Pages (https://retrahub.github.io/RETRA/) and Netlify (https://retrahub.netlify.app, project `retrahub`, linked to `Retrahub/RETRA`). Netlify builds with `netlify.toml`, whose `ignore` rule skips the build when no website file changed (free plan: 300 credits a month, each production deploy costs credits). Don't deploy to Netlify with the CLI.
- The machine-wide Netlify CLI login belongs to another project: never use it for RETRA and never log it in, out or switch it. RETRA's own Netlify CLI login (admin tasks only) is kept apart; run Netlify commands as `$env:APPDATA = 'C:\Users\TUF DASH\.retra-netlify'; netlify.cmd …` (for `login --new`, also set `$env:BROWSER = 'none'` and have the owner open the link in the browser signed in to the "Retra Hub" Netlify account).

## Smart contracts (`contracts/`)
- Hardhat; `npm test`, `npm run deploy:mainnet`, `npm run verify`. RetraProof (USDG bounty escrow) is live on Robinhood Chain mainnet; addresses in `contracts/deployments/mainnet.json`.
- RETRA Pools: `contracts/pools/RetraSessionHook.sol` (Uniswap v4 hook: New York session fees, USDG caps, Chainlink price band; holds no funds). 12 stock/USDG pools; config in `scripts/lib/pools-config.js` (tokens, Chainlink feeds, NYSE calendar). `npm run fork:pools` rehearses on a mainnet fork; `npm run deploy:pools` deploys (owner types yes) and writes `app/retra-pools.json`, which the Pools and Swap tabs read. Extend the holiday calendar every year (`setCalendar`). Design, invariants and owner powers: `contracts/AUDIT.md`; how to report a security problem: `SECURITY.md` (GitHub private vulnerability reporting is on). The owner decided on 2026-12-07: no bug bounty and no rewards; reported problems are simply fixed. Don't add a bounty back.
- The deployer key lives only in `contracts/.env` (git-ignored). The owner enters it in their own terminal (`npm run key:set` / `key:new`; the scripts refuse to run without a real terminal). Never read, print, log, commit or ask for that key, and never run the key scripts for the owner. Mainnet deploys ask the owner to type yes in their own terminal.

## Talking to the owner
- The owner writes in Indonesian and is new to git/GitHub: answer in Indonesian and explain steps plainly.
