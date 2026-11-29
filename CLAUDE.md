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
- A Stop hook in `.claude/settings.local.json` runs `.claude/hooks/autopush.ps1` (both local, not committed) at the end of every Claude turn in a session started in `D:\RETRA`: it commits all changes, pushes to `main` (GitHub Pages redeploys), and deploys to Netlify (`retrahub.netlify.app`) when website files changed. It refuses to commit `.env`-type files or anything that looks like a private key, and never force-pushes.
- Sessions started in another folder don't load that hook: at the end of such a turn run `'{}' | powershell -NoProfile -ExecutionPolicy Bypass -File D:\RETRA\.claude\hooks\autopush.ps1` yourself.
- The Netlify site is not linked to the GitHub repo; its deploys come from the Netlify CLI on this computer, which must be logged in to the "Retra Hub" Netlify account.

## Smart contracts (`contracts/`)
- Hardhat; `npm test`, `npm run deploy:mainnet`, `npm run verify`. RetraProof (USDG bounty escrow) is live on Robinhood Chain mainnet; addresses in `contracts/deployments/mainnet.json`.
- The deployer key lives only in `contracts/.env` (git-ignored). The owner enters it in their own terminal (`npm run key:set` / `key:new`; the scripts refuse to run without a real terminal). Never read, print, log, commit or ask for that key, and never run the key scripts for the owner. Mainnet deploys ask the owner to type yes in their own terminal.

## Talking to the owner
- The owner writes in Indonesian and is new to git/GitHub: answer in Indonesian and explain steps plainly.
