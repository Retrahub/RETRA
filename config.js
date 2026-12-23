/*
 * RETRA — site settings
 * Fill in the values below, save, then reload the page.
 * Leave a value empty ("") if you don't have it yet: its button still shows and points to a section of this page.
 * Empty community links (x, telegram) are hidden from the footer.
 */
window.RETRA_CONFIG = {
  // The $RETRA token contract on Robinhood Chain, for example "0x1234...abcd"
  contractAddress: "0x84C74663F9b7F6168bB5020A67a0eA234B842998",

  // $RETRA on Elysium. Empty = not launched there, and every page says so. Fill in the address and every page shows it.
  contractAddressElysium: "",
  // Where to buy $RETRA on Elysium, a full https:// link. Empty = no buy button for Elysium.
  buyUrlElysium: "",

  links: {
    app: "app/",        // the app (Swap, Callouts)
    swap: "app/#swap",  // "Swap now" / "Open Swap" buttons
    feed: "app/#feed",  // "Open Callouts" button
    guide: "guide/",    // beginner guide
    docs: "docs/",      // documentation page
    github: "https://github.com/Retrahub/RETRA",      // public repository
    x: "https://x.com/retrahub", // X / Twitter account
    telegram: "",       // Telegram group or channel, for example "https://t.me/retra"
    explorer: "https://robinhoodchain.blockscout.com/token/0x84C74663F9b7F6168bB5020A67a0eA234B842998", // the contract's page on the block explorer
  },

  // RETRA's server (used to show the latest callout on the home page)
  api: "https://retra-api.retra-api.workers.dev",

  // Cloudflare Web Analytics (free, no cookies): the token from the Cloudflare dashboard.
  // Empty = no visitor statistics from Cloudflare.
  analyticsToken: "",
};
