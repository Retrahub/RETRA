/*
 * RETRA app — Callouts Lite
 *   Week 1: wallet sign-in + Uniswap v4 positions on Robinhood Chain and Elysium (read-only)
 *   Week 2: server-verified sign-in, post a position as a callout, public feed
 * This page never sends a transaction. Signing in is one EIP-191 message signature.
 */
import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  stringToHex,
  verifyMessage,
} from "https://cdn.jsdelivr.net/npm/viem@2.39.3/+esm";
import { API_URL, CHAIN, MAX_POSITIONS, SESSION_HOURS } from "./chain.js?v=6";
import { NETS, netOf } from "./nets.js?v=3";
import { balanceOf, heldIds, mintOf, openedTx } from "./nft.js?v=1";
import { avatarStyle, chainTag, esc, explorerLink, rangeText, short, statusOf, timeAgo, txLink, viewOf } from "./callout-lib.js?v=4";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const ZERO = "0x0000000000000000000000000000000000000000";
const MAX_TEXT = 280;
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const RETRA_HOOK = "0x5eaa678171bc8852a8b7f70999224e36e63a20c0"; // RETRA Pools: the fee follows the New York session

/* =========================================================
   Text (the site is English only)
   ========================================================= */
const STR = {
  en: {
    eyebrow: "RETRA app",
    title: "Trade stock tokens on Robinhood Chain and Elysium",
    lead: "Swap at the best live price, add liquidity to pools that keep market hours, and post your Uniswap v4 positions as callouts. Every number comes from the chain, and RETRA never holds your funds.",
    tabSwap: "Swap",
    tabPools: "Pools",
    swapTitle: "Best price for stock tokens",
    swapSub: "Live quotes from every clean Uniswap v4 pool that pairs the token with a dollar or the chain's gas coin, on Robinhood Chain and Elysium. RETRA finds the best route and you swap from your own wallet. RETRA never holds your funds.",
    swapBeta: "Live",
    swapBuy: "Buy",
    swapSell: "Sell",
    swapToken: "Stock token",
    swapFilter: "Only pools with a fee of 1% or less and no custom hooks are shown, plus RETRA's own pools (market-hours fee). With ETH, RETRA also checks the two-step route ETH → USDG → token. Many pools on the chain charge 50–99% or run unreviewed code.",
    swapFine: "Prefer Uniswap? The same tokens and amount open in the Uniswap app, whose router picks its own route. Check the amount in your wallet before you sign. Stock tokens can lose value.",
    swapInRetra: "Swap in RETRA",
    swapSlippage: "Max slippage",
    swapExecFine: "New code: start with a small amount. Every swap is simulated on-chain before you sign, approvals are for the exact amount, and the swap cancels itself if you would receive less than the minimum shown.",
    histTitle: "Your recent swaps",
    histFine: "From the block explorer, newest first. Shows swaps between USDG or ETH and the stock tokens listed here, made in RETRA or in any other app.",
    signinTitle: "Sign in with your wallet",
    signinBody: "One signature proves the wallet is yours. No gas, no approval.",
    connect: "Connect wallet",
    connecting: "Waiting for your wallet…",
    signIn: "Sign in",
    signing: "Check your wallet and sign the message…",
    signOut: "Sign out",
    signedIn: "Signed in",
    notSigned: "Connected · not signed in",
    signedInMsg: "Signed in. You can now post your open positions.",
    signedInLocal: "Signed in on this device. The RETRA server isn't live yet, so posting is off for now.",
    signedOutMsg: "Signed out of RETRA. To fully disconnect, remove this site in your wallet's connected sites.",
    sessionExpired: "Your sign-in expired. Sign in again to post.",
    netWrong: "Other network",
    switchNet: "Switch to Robinhood Chain",
    netFix: "Switch network",
    noWallet: "No wallet found in this browser. On a phone, use the “Open in …” buttons below; on a computer, install OKX Wallet, MetaMask or Rabby. You can still browse the feed and positions.",
    walletHelpTitle: "No wallet in this browser",
    walletHelpBody: "On a phone, open RETRA inside your wallet app. On a computer, install a wallet extension such as OKX Wallet, MetaMask or Rabby.",
    rejected: "Request cancelled in your wallet.",
    pending: "Your wallet already has a request open. Open the wallet to finish or cancel it.",
    sigBad: "That signature doesn't match this wallet. Try signing in again.",
    tabFeed: "Feed",
    tabPositions: "My positions",
    feedTitle: "Latest callouts",
    feedSub: "Every callout is tied to a real position. Status and price update live from the chain.",
    refresh: "Refresh",
    loadMore: "Load more",
    feedEmpty: "No callouts yet. Sign in, open “My positions” and post the first one.",
    feedErr: "Couldn't load the feed. Try again in a minute.",
    feedOff: "The RETRA server isn't live yet, so the feed is empty for now. You can already sign in and look at positions.",
    lookupLabel: "Or view any address",
    lookupBtn: "View positions",
    badAddr: "That isn't a wallet address. It starts with 0x and has 42 characters.",
    posTitle: "Positions",
    ownerFor: (a) => `Owner ${a}`,
    emptyStart: (chain) => `Connect a wallet or paste an address to see its Uniswap v4 positions on ${chain}.`,
    emptyNone: (chain) => `No Uniswap v4 positions found for this address on ${chain}.`,
    lag: (n) => `${n} new ${n === 1 ? "position is" : "positions are"} on the chain but not in the block explorer's list yet. This usually takes a minute or two.`,
    lagAuto: "This page checks again by itself.",
    emptyActive: "This address only has closed positions. Turn on “Show closed positions” to see them.",
    errLoad: "Couldn't read positions right now. The public RPC or the explorer may be busy. Try again in a minute.",
    retry: "Try again",
    showClosed: "Show closed positions",
    statTotal: "Positions",
    statActive: "Active",
    statInRange: "In range",
    in: "In range",
    below: "Out of range · below",
    above: "Out of range · above",
    closed: "Closed",
    unknown: "Status unknown",
    range: "Price range",
    feeNow: (f) => `${f} now · market hours`,
    current: "Current price",
    atPost: "At post → now",
    fee: "Fee",
    hook: "Hook",
    noHook: "None",
    dynamic: "Dynamic",
    unit: (quote, base) => `Prices in ${quote} per ${base}`,
    post: "Post callout",
    posted: "Posted ✓",
    signInToPost: "Sign in to post",
    tail: "Tail",
    copy: "Copy",
    copied2: "Copied",
    hTitle: "Checks from the chain",
    hOpened: (d) => `Opened ${d} before posting`,
    hOpenedTip: "The position existed well before the callout, so it wasn't opened just to post it.",
    hOpenedFresh: (d) => `Opened only ${d} before posting`,
    hOpenedFreshTip: "The position was opened right before the callout. That can be fine, but it can also be a setup to get others in.",
    hHeld: "Still held by the author",
    hHeldTip: "The wallet that posted this still owns the position.",
    hMoved: "Moved to another wallet",
    hMovedTip: "The position NFT is no longer in the author's wallet.",
    hSame: "Same size as posted",
    hSameTip: "The liquidity is the same as when the callout was posted.",
    hAdded: "Added to since posting",
    hAddedTip: "The author put more liquidity in after posting.",
    hCut: (p) => `Cut by ${p} since posting`,
    hCutTip: "The author removed a large part of the liquidity after posting.",
    hClosed: "Closed after posting",
    hClosedTip: "The author withdrew all liquidity after posting.",
    more: (n) => `Showing the first ${n} positions.`,
    explorer: "View on explorer ↗",
    openedTx: "Opened in this transaction ↗",
    pmLink: "Uniswap's contract on the explorer ↗",
    copied: "Address copied",
    composeTitle: "Post a callout",
    composeLabel: "Your play",
    composeHint: "Links and wallet or contract addresses are blocked to keep readers safe from phishing.",
    composePlaceholder: "e.g. Tight range around spot, farming fees while it chops.",
    cancel: "Cancel",
    postBtn: "Post",
    postingBtn: "Posting…",
    postedToast: "Callout posted",
    err_links_blocked: "Links and wallet or contract addresses can't be posted. Remove them and try again.",
    err_too_long: "Keep it to 280 characters.",
    err_empty_text: "Write a few words about your play.",
    err_position_closed: "This position is closed. Only open positions can be posted.",
    err_not_owner: "Only the wallet that holds this position can post it.",
    err_already_posted: "This position already has a callout.",
    err_rate_limited: "You can post up to 10 callouts an hour. Try again later.",
    err_signed_out: "Your sign-in expired. Sign in again to post.",
    err_bad_chain: "Callouts work on Robinhood Chain and Elysium.",
    err_network: "Couldn't reach the RETRA server. Check your connection and try again.",
    back: "← Back to the RETRA home page",
    footer: "Data is read live from Robinhood Chain and Elysium (public RPCs), Blockscout and Uniswap v4. LP positions can lose value. Tailing copies a range, not a result. Nothing here is financial advice.",
  },
};
170
const t = (key, ...args) => {
  const v = STR.en[key];
  return typeof v === "function" ? v(...args) : v;
};

/* =========================================================
   Helpers
   ========================================================= */
const int24 = (x) => {
  const n = Number(x & 0xffffffn);
  return n >= 0x800000 ? n - 0x1000000 : n;
};
const fmtFee = (pips) => `${+(pips / 10000).toFixed(4)}%`; // Uniswap fees are in hundredths of a basis point
const cleanSymbol = (s, addr) => {
  const v = String(s || "").replace(/[^\x20-\x7E]/g, "").trim().slice(0, 14);
  return v || short(addr);
};
const toastEl = $("#toast");
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2400);
}

/* ---------- RETRA API ---------- */
class ApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
async function api(method, path, body, { auth = false, ms = 20000 } = {}) {
  if (!API_URL) throw new ApiError("offline", "API not configured", 0);
  const headers = { accept: "application/json" };
  if (body) headers["content-type"] = "application/json";
  if (auth && state.session?.token) headers.authorization = `Bearer ${state.session.token}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let res;
  try {
    res = await fetch(API_URL + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
  } catch (e) {
    throw new ApiError("network", e.message, 0);
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "server_error", data.message || `HTTP ${res.status}`, res.status);
  return data;
}
const apiMessage = (e) => (STR.en[`err_${e.code}`] ? t(`err_${e.code}`) : e.code === "offline" ? t("feedOff") : e.message);

/* =========================================================
   ABIs (the clients are in nets.js, one per chain)
   ========================================================= */
const pmAbi = parseAbi([
  "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, uint256 info)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128 liquidity)",
  "function ownerOf(uint256 tokenId) view returns (address)",
]);
const hookAbi = parseAbi([
  "function status(address stock) view returns (uint8 session, bool priceStale, uint24 fee, uint256 oraclePriceX128, uint256 poolPriceX128, uint256 deviationBps)",
]);
const svAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);
const erc20Abi = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const MC = { allowFailure: true, batchSize: 32768 };

const poolIdOf = (k) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]
    )
  );
/* =========================================================
   State
   ========================================================= */
const asked = new URLSearchParams(location.search).get("chain"); // app/?chain=elysium#positions
const state = {
  account: null, // checksummed address the wallet gave us
  chainOk: null, // is the wallet on one of RETRA's chains? true / false / null (unknown)
  walletNet: null, // that chain, one of NETS
  net: netOf(asked), // the chain whose positions are on screen
  session: null, // server: { address, token, expiresAt } · local only: { address, issuedAt }
  busy: false,
  view: "feed",
  owner: null, // address whose positions are on screen
  positions: null,
  more: false,
  missing: 0, // positions the wallet holds that the block explorer doesn't list yet
  lagAuto: false, // whether another look is scheduled for them
  loading: false,
  error: null,
  postedIds: new Set(), // "chain:token id" of what the signed-in wallet already posted
  feed: { items: [], next: null, loading: false, error: null, loaded: false },
};

/* ---------- session (remembered sign-in) ---------- */
const SESSION_KEY = "retra-session";
function sessionValid(s) {
  if (!s || !s.address) return false;
  if (s.expiresAt) return Date.parse(s.expiresAt) > Date.now();
  return Date.now() - Date.parse(s.issuedAt) < SESSION_HOURS * 3600e3;
}
function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (sessionValid(s)) return s;
  } catch (e) {
    /* storage unavailable or corrupt: start signed out */
  }
  return null;
}
function saveSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch (e) {
    /* storage unavailable: the sign-in just isn't remembered */
  }
}
const sessionFor = (addr) => (state.session && addr && state.session.address === addr ? state.session : null);
const canPost = () => !!(state.session?.token && state.account && state.session.address === state.account);

/* =========================================================
   Wallet: connect, sign in, network
   ========================================================= */
const wallet = () => window.ethereum;

// The account message remembers its string key so a language switch can redraw it.
let msgKey = "";
function setMsg(text, tone = "", key = "") {
  msgKey = key;
  const el = $("#accountMsg");
  el.textContent = text || "";
  el.dataset.tone = tone;
}
const say = (key, tone = "") => setMsg(t(key), tone, key);
function setBusy(on) {
  state.busy = on;
  ["#connectBtn", "#signBtn", "#switchBtn", "#signOutBtn", "#walletBtn"].forEach((s) => ($(s).disabled = on));
}
function walletError(e) {
  const code = e?.code ?? e?.cause?.code;
  if (code === 4001) return say("rejected", "warn");
  if (code === -32002) return say("pending", "warn");
  if (e instanceof ApiError) return setMsg(apiMessage(e), "error");
  setMsg(e?.shortMessage || e?.message || String(e), "error");
}

async function refreshChain() {
  if (!wallet() || !state.account) {
    state.chainOk = state.walletNet = null;
    return;
  }
  try {
    const id = parseInt(await wallet().request({ method: "eth_chainId" }), 16);
    state.walletNet = Object.values(NETS).find((n) => n.chain.id === id) || null;
    state.chainOk = !!state.walletNet;
  } catch (e) {
    state.chainOk = state.walletNet = null;
  }
}

async function setAccount(addr) {
  state.account = addr ? getAddress(addr) : null;
  if (state.session && state.session.address !== state.account) {
    state.session = null;
    saveSession(null);
  }
  await refreshChain();
  renderAccount();
  if (state.account) {
    loadPostedIds();
    loadPositions(state.account, { updateUrl: false });
  }
}

async function connect() {
  if (!wallet()) return say("noWallet", "warn");
  setBusy(true);
  say("connecting");
  try {
    const [acct] = await wallet().request({ method: "eth_requestAccounts" });
    await setAccount(acct);
    setMsg("");
    if (!sessionFor(state.account)) await signIn();
  } catch (e) {
    walletError(e);
  } finally {
    setBusy(false);
  }
}

function buildMessage(address, nonce) {
  const issuedAt = new Date().toISOString();
  const message = [
    `${location.host} wants you to sign in with your Ethereum account:`,
    address,
    "",
    "Sign in to RETRA. This only proves you own this wallet. It sends no transaction and costs no gas.",
    "",
    `URI: ${location.origin}${location.pathname}`,
    "Version: 1",
    `Chain ID: ${CHAIN.id}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
  ].join("\n");
  return { message, issuedAt };
}

async function signIn() {
  if (!state.account || !wallet()) return;
  setBusy(true);
  say("signing");
  try {
    const address = state.account;
    if (API_URL) {
      // Server sign-in: one-time nonce from the API, signature checked on the server.
      const { nonce } = await api("POST", "/auth/nonce");
      const { message } = buildMessage(address, nonce);
      const signature = await wallet().request({ method: "personal_sign", params: [stringToHex(message), address] });
      const s = await api("POST", "/auth/verify", { message, signature });
      state.session = { address: getAddress(s.address), token: s.token, expiresAt: s.expiresAt };
      saveSession(state.session);
      say("signedInMsg", "ok");
      loadPostedIds();
    } else {
      // No server yet: prove ownership locally only.
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
      const { message, issuedAt } = buildMessage(address, nonce);
      const signature = await wallet().request({ method: "personal_sign", params: [stringToHex(message), address] });
      const ok =
        (await verifyMessage({ address, message, signature }).catch(() => false)) ||
        (await NETS.robinhood.client.verifyMessage({ address, message, signature }).catch(() => false));
      if (!ok) return say("sigBad", "error");
      state.session = { address, issuedAt };
      saveSession(state.session);
      say("signedInLocal", "ok");
    }
  } catch (e) {
    walletError(e);
  } finally {
    setBusy(false);
    renderAccount();
    renderPositions();
  }
}

function signOut() {
  if (state.session?.token) api("POST", "/auth/logout", null, { auth: true }).catch(() => {});
  state.session = null;
  saveSession(null);
  state.account = null;
  state.chainOk = null;
  state.postedIds = new Set();
  renderAccount();
  renderPositions();
  say("signedOutMsg");
}

function expireSession() {
  state.session = null;
  saveSession(null);
  renderAccount();
  renderPositions();
  say("sessionExpired", "warn");
}

async function switchNetwork() {
  setBusy(true);
  try {
    try {
      await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.hex }] });
    } catch (e) {
      const code = e?.code ?? e?.data?.originalError?.code;
      if (code !== 4902) throw e;
      await wallet().request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: CHAIN.hex,
            chainName: CHAIN.name,
            nativeCurrency: CHAIN.nativeCurrency,
            rpcUrls: [CHAIN.rpc],
            blockExplorerUrls: [CHAIN.explorer],
          },
        ],
      });
    }
    await refreshChain();
    setMsg("");
  } catch (e) {
    walletError(e);
  } finally {
    setBusy(false);
    renderAccount();
  }
}

function renderAccount() {
  const connected = !!state.account;
  $("#accountDisconnected").hidden = connected;
  $("#accountConnected").hidden = !connected;

  const wb = $("#walletBtn");
  if (connected) {
    const signed = !!sessionFor(state.account);
    $("#acctAvatar").setAttribute("style", avatarStyle(state.account));
    $("#acctAddr").textContent = short(state.account);
    $("#acctAddr").title = state.account;
    const st = $("#acctStatus");
    st.textContent = signed ? t("signedIn") : t("notSigned");
    st.className = `mono ${signed ? "status-ok" : "status-no"}`;
    $("#signBtn").hidden = signed;

    const net = $("#netTag");
    net.hidden = state.chainOk === null;
    net.textContent = state.chainOk ? state.walletNet.chain.name : t("netWrong");
    net.className = `tag ${state.chainOk ? "tag--proof" : "tag--warn"}`;
    $("#switchBtn").hidden = state.chainOk !== false;

    wb.innerHTML = `${signed ? '<i class="wallet-dot" aria-hidden="true"></i>' : ""}<span class="mono">${short(state.account)}</span>`;
    wb.className = "btn btn--ghost btn--sm";
    wb.title = state.account;
    if (state.chainOk === false) {
      wb.textContent = t("netFix");
      wb.classList.add("btn--warn");
    }
  } else {
    wb.textContent = t("connect");
    wb.className = "btn btn--primary btn--sm";
    wb.removeAttribute("title");
  }
}

/* =========================================================
   Shared card pieces
   ========================================================= */
function feeLabel(fee, lpFee, sessionFee) {
  if ((fee & 0x800000) === 0) return fmtFee(fee);
  if (sessionFee != null) return t("feeNow", fmtFee(sessionFee));
  // A hook can set the fee per swap; the pool then stores 0, which is not the real fee.
  return `${t("dynamic")}${lpFee ? ` · ${fmtFee(lpFee)}` : ""}`;
}
/** RETRA pools: what a swap pays right now, asked from the hook. pools: [{ id, hooks, currency0, currency1 }] → Map(id → fee) */
async function readSessionFees(net, pools) {
  const out = new Map();
  if (!net.retraPools) return out;
  const mine = [...new Map(pools.filter((p) => p.hooks.toLowerCase() === RETRA_HOOK).map((p) => [p.id, p])).values()];
  if (!mine.length) return out;
  try {
    const r = await net.client.multicall({
      ...MC,
      contracts: mine.map((p) => ({
        address: RETRA_HOOK,
        abi: hookAbi,
        functionName: "status",
        args: [p.currency0.toLowerCase() === USDG ? p.currency1 : p.currency0],
      })),
    });
    mine.forEach((p, i) => r[i].status === "success" && out.set(p.id, Number(r[i].result[2])));
  } catch (e) {
    console.error("RETRA: session fees failed", e); // the card then just says "Dynamic"
  }
  return out;
}

/* =========================================================
   Positions: which NFTs (nft.js) + what's inside, from the chain
   ========================================================= */
async function readPositions(net, ids) {
  const PM = net.positionManager;
  const res = await net.client.multicall({
    ...MC,
    contracts: ids.flatMap((id) => [
      { address: PM, abi: pmAbi, functionName: "getPoolAndPositionInfo", args: [id] },
      { address: PM, abi: pmAbi, functionName: "getPositionLiquidity", args: [id] },
    ]),
  });

  const list = [];
  ids.forEach((id, i) => {
    const info = res[2 * i];
    if (info.status !== "success") return;
    const [key, packed] = info.result;
    if (!key.tickSpacing) return; // burned or never initialised
    const liq = res[2 * i + 1];
    list.push({
      id,
      chain: net.key,
      key,
      tickLower: int24(packed >> 8n),
      tickUpper: int24(packed >> 32n),
      liquidity: liq.status === "success" ? liq.result : 0n,
      poolId: poolIdOf(key),
    });
  });

  const meta = new Map([[ZERO, { symbol: net.chain.nativeCurrency.symbol, decimals: 18 }]]);
  const tokens = [...new Set(list.flatMap((p) => [p.key.currency0, p.key.currency1]).map((a) => a.toLowerCase()))].filter(
    (a) => a !== ZERO
  );
  if (tokens.length) {
    const r = await net.client.multicall({
      ...MC,
      contracts: tokens.flatMap((a) => [
        { address: a, abi: erc20Abi, functionName: "symbol" },
        { address: a, abi: erc20Abi, functionName: "decimals" },
      ]),
    });
    tokens.forEach((a, i) =>
      meta.set(a, {
        symbol: r[2 * i].status === "success" ? cleanSymbol(r[2 * i].result, a) : short(a),
        decimals: r[2 * i + 1].status === "success" ? Number(r[2 * i + 1].result) : 18,
      })
    );
  }

  const [slot, fees] = await Promise.all([
    readSlots(net, list.map((p) => p.poolId)),
    readSessionFees(net, list.map((p) => ({ id: p.poolId, hooks: p.key.hooks, currency0: p.key.currency0, currency1: p.key.currency1 }))),
  ]);
  const order = { in: 0, below: 1, above: 1, unknown: 2, closed: 3 };
  return list
    .map((p) => {
      const s = slot.get(p.poolId);
      const tick = s ? s.tick : null;
      return {
        ...p,
        t0: meta.get(p.key.currency0.toLowerCase()),
        t1: meta.get(p.key.currency1.toLowerCase()),
        tick,
        lpFee: s ? s.lpFee : null,
        sessionFee: fees.get(p.poolId) ?? null,
        status: statusOf(p.liquidity, tick, p.tickLower, p.tickUpper),
      };
    })
    .sort((a, b) => order[a.status] - order[b.status] || (b.id > a.id ? 1 : -1));
}

async function readSlots(net, poolIds) {
  const pools = [...new Set(poolIds)];
  const slot = new Map();
  if (!pools.length) return slot;
  const r = await net.client.multicall({
    ...MC,
    contracts: pools.map((id) => ({ address: net.stateView, abi: svAbi, functionName: "getSlot0", args: [id] })),
  });
  pools.forEach((id, i) => {
    if (r[i].status === "success") slot.set(id, { tick: Number(r[i].result[1]), lpFee: Number(r[i].result[3]) });
  });
  return slot;
}

/* The block explorer lists a new position a little later than the chain has it. The chain knows how many positions the
   wallet holds, so if the explorer's list is shorter, say so and look again (every 15 s, for about two minutes). */
const LAG_RETRIES = 8;
let lagTimer = 0;
async function countMissing(net, owner, listed) {
  if (!net.blockscout) return 0; // read from the chain itself, so nothing lags
  try {
    return Math.max(0, (await balanceOf(net, owner)) - listed);
  } catch (e) {
    return 0;
  }
}

let loadSeq = 0;
async function loadPositions(owner, { updateUrl = true, quiet = false, tries = 0 } = {}) {
  const seq = ++loadSeq;
  const net = state.net;
  clearTimeout(lagTimer);
  state.owner = getAddress(owner);
  if (!quiet) {
    state.loading = true;
    state.positions = null;
    state.missing = 0;
  }
  state.error = null;
  if (updateUrl) {
    const u = new URL(location.href);
    u.searchParams.set("address", state.owner);
    if (net === NETS.robinhood) u.searchParams.delete("chain");
    else u.searchParams.set("chain", net.key);
    u.hash = "positions";
    history.replaceState(null, "", u);
  }
  renderPositions();
  try {
    const { ids, more } = await heldIds(net, state.owner, MAX_POSITIONS);
    const [positions, missing] = await Promise.all([
      ids.length ? readPositions(net, ids) : [],
      more ? 0 : countMissing(net, state.owner, ids.length),
    ]);
    if (seq !== loadSeq) return;
    state.positions = positions;
    state.more = more;
    state.missing = missing;
    state.lagAuto = missing > 0 && tries < LAG_RETRIES;
    if (state.lagAuto) {
      lagTimer = setTimeout(() => seq === loadSeq && loadPositions(owner, { updateUrl: false, quiet: true, tries: tries + 1 }), 15000);
    }
  } catch (e) {
    if (seq !== loadSeq) return;
    console.error("RETRA: failed to load positions", e);
    if (quiet) state.lagAuto = false; // keep the list that is already on screen
    else state.error = e;
  } finally {
    if (seq === loadSeq) {
      state.loading = false;
      renderPositions();
    }
  }
}

const calloutKey = (c) => `${netOf(c.chain).key}:${c.tokenId}`;
async function loadPostedIds() {
  if (!API_URL || !state.account) return;
  try {
    const { items } = await api("GET", `/callouts?limit=50&address=${state.account}`);
    state.postedIds = new Set(items.map(calloutKey));
    renderPositions();
  } catch (e) {
    /* not critical: the server still refuses a second post */
  }
}

function postButton(p) {
  const own = state.account && state.owner === state.account;
  if (!own || p.status === "closed" || !API_URL) return "";
  if (state.postedIds.has(`${p.chain}:${p.id}`)) {
    return `<button type="button" class="btn btn--ghost btn--sm btn--posted" disabled>${t("posted")}</button>`;
  }
  if (!canPost()) return `<button type="button" class="btn btn--ghost btn--sm" data-signin>${t("signInToPost")}</button>`;
  return `<button type="button" class="btn btn--callouts btn--sm" data-post="${p.id}">${t("post")}</button>`;
}

function cardHtml(p) {
  const v = viewOf(p.key.currency0, p.t0, p.key.currency1, p.t1);
  const hook = p.key.hooks.toLowerCase() === ZERO ? t("noHook") : short(p.key.hooks);
  const net = netOf(p.chain);
  const tx = openedTx(net, p.id);
  return `<article class="pos pos--${p.status}">
    <header class="pos__head">
      <div><strong class="pos__pair">${esc(v.base)} / ${esc(v.quote)}</strong><span class="mono muted">#${p.id}</span></div>
      <span class="pill pill--${p.status}">${t(v.status(p.status))}</span>
    </header>
    ${v.bar(p.tickLower, p.tickUpper, p.tick)}
    <dl class="pos__kv">
      <div><dt>${t("range")}</dt><dd class="mono">${rangeText(v, p.tickLower, p.tickUpper, p.key.tickSpacing)}</dd></div>
      <div><dt>${t("current")}</dt><dd class="mono">${p.tick === null ? "—" : v.fmt(p.tick)}</dd></div>
      <div><dt>${t("fee")}</dt><dd class="mono">${feeLabel(p.key.fee, p.lpFee, p.sessionFee)}</dd></div>
      <div><dt>${t("hook")}</dt><dd class="mono"${hook === t("noHook") ? "" : ` title="${esc(p.key.hooks)}"`}>${hook}</dd></div>
    </dl>
    <p class="pos__unit mono muted">${esc(t("unit", v.quote, v.base))}</p>
    <footer class="pos__foot">
      <a href="${esc(explorerLink(p.id, p.chain, tx))}" target="_blank" rel="noopener">${t(net.blockscout ? "explorer" : tx ? "openedTx" : "pmLink")}</a>
      ${postButton(p)}
    </footer>
  </article>`;
}

function renderPositions() {
  const grid = $("#posGrid");
  const empty = $("#posEmpty");
  const stats = $("#stats");
  const toggle = $("#closedToggle");
  $("#posOwner").textContent = state.owner ? t("ownerFor", state.owner) : "";

  const showEmpty = (html) => {
    grid.innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = html;
  };

  if (state.loading) {
    stats.innerHTML = "";
    toggle.hidden = true;
    empty.hidden = true;
    grid.innerHTML = '<div class="skel"></div>'.repeat(3);
    return;
  }
  if (state.error) {
    stats.innerHTML = "";
    toggle.hidden = true;
    showEmpty(`<p>${t("errLoad")}</p><button type="button" class="btn btn--ghost btn--sm" data-retry-positions>${t("retry")}</button>`);
    return;
  }
  if (!state.positions) {
    stats.innerHTML = "";
    toggle.hidden = true;
    showEmpty(`<p>${esc(t("emptyStart", state.net.chain.name))}</p>`);
    return;
  }

  const all = state.positions;
  const active = all.filter((p) => p.status !== "closed");
  const inRange = all.filter((p) => p.status === "in");
  stats.innerHTML = [
    [t("statTotal"), all.length],
    [t("statActive"), active.length],
    [t("statInRange"), inRange.length],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join("");

  const closedN = all.length - active.length;
  toggle.hidden = closedN === 0;
  $("#closedCount").textContent = `(${closedN})`;

  const visible = $("#showClosed").checked ? all : active;
  const lag = state.missing
    ? `<p>${t("lag", state.missing)}${state.lagAuto ? ` ${t("lagAuto")}` : ""}</p><button type="button" class="btn btn--ghost btn--sm" data-retry-positions>${t("refresh")}</button>`
    : "";
  if (!all.length) return showEmpty(lag || `<p>${esc(t("emptyNone", state.net.chain.name))}</p>`);
  if (lag) {
    empty.hidden = false;
    empty.innerHTML = lag;
    grid.innerHTML = visible.map(cardHtml).join("");
    return;
  }
  if (!visible.length) return showEmpty(`<p>${t("emptyActive")}</p>`);
  empty.hidden = true;
  grid.innerHTML = visible.map(cardHtml).join("") + (state.more ? `<p class="fine">${t("more", all.length)}</p>` : "");
}

/* =========================================================
   Feed
   ========================================================= */
async function withLiveStatus(items) {
  const byChain = await Promise.all(Object.values(NETS).map((net) => liveOn(net, items.filter((c) => netOf(c.chain) === net))));
  const live = new Map(byChain.flat().map((c) => [c.id, c]));
  return items.map((c) => live.get(c.id));
}
async function liveOn(net, items) {
  if (!items.length) return items;
  try {
    const ids = items.map((c) => BigInt(c.tokenId));
    const [liq, owners, slots, mints, fees] = await Promise.all([
      net.client.multicall({
        ...MC,
        contracts: ids.map((id) => ({ address: net.positionManager, abi: pmAbi, functionName: "getPositionLiquidity", args: [id] })),
      }),
      net.client.multicall({
        ...MC,
        contracts: ids.map((id) => ({ address: net.positionManager, abi: pmAbi, functionName: "ownerOf", args: [id] })),
      }),
      readSlots(net, items.map((c) => c.poolId)),
      Promise.all(items.map((c) => mintOf(net, c.tokenId))),
      readSessionFees(net, items.map((c) => ({ id: c.poolId, hooks: c.pool.hooks, currency0: c.pool.currency0, currency1: c.pool.currency1 }))),
    ]);
    return items.map((c, i) => {
      const s = slots.get(c.poolId);
      const tick = s ? s.tick : null;
      const liquidity = liq[i].status === "success" ? liq[i].result : null;
      const owner = owners[i].status === "success" ? owners[i].result : null;
      return {
        ...c,
        tick,
        lpFee: s ? s.lpFee : null,
        sessionFee: fees.get(c.poolId) ?? null,
        liquidityNow: liquidity,
        ownerNow: owner,
        mintedAt: mints[i]?.at ?? null,
        mintTx: mints[i]?.tx ?? null,
        status: liquidity === null ? "unknown" : statusOf(liquidity, tick, c.tickLower, c.tickUpper),
      };
    });
  } catch (e) {
    console.error("RETRA: live status failed", e);
    return items.map((c) => ({ ...c, tick: null, lpFee: null, status: "unknown" }));
  }
}

/* ---------- anti-shill checks: facts from the chain that say how honest a callout is ---------- */
const FRESH_MS = 60 * 60 * 1000; // a position opened less than an hour before its callout is flagged
function fmtSpan(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}
function honesty(c) {
  const out = [];
  if (Number.isFinite(c.mintedAt)) {
    const lead = Date.parse(c.createdAt) - c.mintedAt;
    if (lead >= 0) out.push(lead < FRESH_MS ? ["warn", t("hOpenedFresh", fmtSpan(lead)), t("hOpenedFreshTip")] : ["ok", t("hOpened", fmtSpan(lead)), t("hOpenedTip")]);
  }
  if (c.ownerNow) {
    out.push(c.ownerNow.toLowerCase() === c.address.toLowerCase() ? ["ok", t("hHeld"), t("hHeldTip")] : ["warn", t("hMoved"), t("hMovedTip")]);
  }
  if (c.liquidityNow != null && c.liquidityAtPost) {
    let at;
    try {
      at = BigInt(c.liquidityAtPost);
    } catch (e) {
      at = 0n;
    }
    const now = BigInt(c.liquidityNow);
    if (at > 0n) {
      if (now === 0n) out.push(["warn", t("hClosed"), t("hClosedTip")]);
      else if (now * 100n < at * 50n) out.push(["warn", t("hCut", `${100 - Number((now * 100n) / at)}%`), t("hCutTip")]);
      else if (now * 100n > at * 105n) out.push(["ok", t("hAdded"), t("hAddedTip")]);
      else out.push(["ok", t("hSame"), t("hSameTip")]);
    }
  }
  if (!out.length) return "";
  return `<ul class="cc__checks" aria-label="${esc(t("hTitle"))}">${out
    .map(([tone, text, tip]) => `<li class="check-badge check-badge--${tone}" title="${esc(tip)}">${tone === "ok" ? "✓" : "!"} ${esc(text)}</li>`)
    .join("")}</ul>`;
}

async function loadFeed({ append = false } = {}) {
  const f = state.feed;
  if (f.loading) return;
  f.loading = true;
  f.error = null;
  if (!append) {
    f.items = [];
    f.next = null;
  }
  renderFeed();
  try {
    const q = new URLSearchParams({ limit: "20" });
    if (append && f.next) q.set("before", String(f.next));
    const { items, next } = await api("GET", `/callouts?${q}`);
    const live = await withLiveStatus(items);
    f.items = append ? f.items.concat(live) : live;
    f.next = next;
  } catch (e) {
    f.error = e;
  } finally {
    f.loading = false;
    f.loaded = true;
    renderFeed();
  }
}

function calloutHtml(c) {
  const v = viewOf(c.token0.address, c.token0, c.token1.address, c.token1);
  const net = netOf(c.chain);
  const who = `?address=${c.address}${net === NETS.robinhood ? "" : `&chain=${net.key}`}#positions`;
  const atPost = c.tickAtPost === null ? "—" : v.fmt(c.tickAtPost);
  const now = c.tick === null ? "—" : v.fmt(c.tick);
  return `<article class="cc cc--${c.status}">
    <header class="cc__head">
      <span class="cc__avatar" style="${avatarStyle(c.address)}" aria-hidden="true"></span>
      <div class="cc__who"><a class="mono" href="${who}" title="${esc(c.address)}">${short(c.address)}</a><span class="mono muted">${timeAgo(c.createdAt)}</span></div>
      <span class="pill pill--${c.status}">${t(v.status(c.status))}</span>
    </header>
    <p class="cc__text">${esc(c.text)}</p>
    <div class="cc__pos"><strong>${esc(v.base)} / ${esc(v.quote)}</strong><span class="mono muted">#${esc(c.tokenId)}</span>${chainTag(c.chain)}</div>
    ${v.bar(c.tickLower, c.tickUpper, c.tick)}
    <dl class="pos__kv">
      <div><dt>${t("range")}</dt><dd class="mono">${rangeText(v, c.tickLower, c.tickUpper, c.pool.tickSpacing)}</dd></div>
      <div><dt>${t("atPost")}</dt><dd class="mono">${atPost} → ${now}</dd></div>
      <div><dt>${t("fee")}</dt><dd class="mono">${feeLabel(c.pool.fee, c.lpFee, c.sessionFee)}</dd></div>
    </dl>
    <p class="pos__unit mono muted">${esc(t("unit", v.quote, v.base))}</p>
    ${honesty(c)}
    <footer class="pos__foot">
      <a href="${esc(c.mintTx ? txLink(c.mintTx, c.chain) : explorerLink(c.tokenId, c.chain))}" target="_blank" rel="noopener">${t(c.mintTx ? "openedTx" : net.blockscout ? "explorer" : "pmLink")}</a>
      ${/^\d+$/.test(c.tokenId) ? `<button type="button" class="btn btn--primary btn--sm" data-tail="${c.tokenId}" data-chain="${net.key}">${t("tail")}</button>` : ""}
    </footer>
  </article>`;
}

function renderFeed() {
  const f = state.feed;
  const list = $("#feedList");
  const empty = $("#feedEmpty");
  const more = $("#feedMore");
  more.hidden = !f.next || f.loading;

  if (!API_URL) {
    list.innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = `<p>${t("feedOff")}</p>`;
    return;
  }
  if (f.loading && !f.items.length) {
    empty.hidden = true;
    list.innerHTML = '<div class="skel skel--short"></div>'.repeat(2);
    return;
  }
  if (f.error && !f.items.length) {
    list.innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = `<p>${f.error.code === "network" ? t("err_network") : t("feedErr")}</p><button type="button" class="btn btn--ghost btn--sm" data-retry-feed>${t("retry")}</button>`;
    return;
  }
  if (!f.items.length) {
    list.innerHTML = "";
    empty.hidden = !f.loaded;
    empty.innerHTML = `<p>${t("feedEmpty")}</p>`;
    return;
  }
  empty.hidden = true;
  list.innerHTML = f.items.map(calloutHtml).join("");
}

/* =========================================================
   Composer
   ========================================================= */
const composer = $("#composer");
let composing = null;

function openComposer(tokenId) {
  const p = state.positions?.find((x) => String(x.id) === String(tokenId));
  if (!p) return;
  composing = p;
  const v = viewOf(p.key.currency0, p.t0, p.key.currency1, p.t1);
  $("#composePos").innerHTML = `<strong>${esc(v.base)} / ${esc(v.quote)}</strong><span class="mono muted">#${p.id} · ${t(v.status(p.status))} · ${esc(netOf(p.chain).chain.name)}</span>`;
  const ta = $("#composeText");
  ta.value = "";
  ta.placeholder = t("composePlaceholder");
  $("#composeErr").textContent = "";
  updateCount();
  setComposeBusy(false);
  composer.showModal();
  ta.focus();
}
function closeComposer() {
  composing = null;
  composer.close();
}
function updateCount() {
  const n = [...$("#composeText").value.replace(/\s+/g, " ").trim()].length;
  const el = $("#composeCount");
  el.textContent = String(MAX_TEXT - n);
  el.classList.toggle("over", n > MAX_TEXT);
}
function setComposeBusy(on) {
  $("#composeSubmit").disabled = on;
  $("#composeSubmit").textContent = on ? t("postingBtn") : t("postBtn");
}

async function submitCallout(e) {
  e.preventDefault();
  if (!composing) return;
  const text = $("#composeText").value.replace(/\s+/g, " ").trim();
  if (!text) return ($("#composeErr").textContent = t("err_empty_text"));
  if ([...text].length > MAX_TEXT) return ($("#composeErr").textContent = t("err_too_long"));
  setComposeBusy(true);
  $("#composeErr").textContent = "";
  try {
    await api("POST", "/callouts", { chain: composing.chain, tokenId: String(composing.id), text }, { auth: true });
    state.postedIds.add(`${composing.chain}:${composing.id}`);
    closeComposer();
    toast(t("postedToast"));
    renderPositions();
    state.feed.loaded = false;
    go("feed");
  } catch (err) {
    if (err.code === "signed_out") {
      closeComposer();
      return expireSession();
    }
    if (err.code === "already_posted") state.postedIds.add(`${composing.chain}:${composing.id}`);
    $("#composeErr").textContent = apiMessage(err);
  } finally {
    setComposeBusy(false);
  }
}

/* =========================================================
   Views (#swap / #portfolio / #pools / #feed / #positions)
   ========================================================= */
const VIEWS = ["swap", "portfolio", "pools", "feed", "positions"];
const viewFromHash = () => {
  const h = location.hash.slice(1);
  return VIEWS.includes(h) ? h : null;
};
function go(view) {
  const next = VIEWS.includes(view) ? view : "feed";
  if (location.hash !== `#${next}`) history.replaceState(null, "", `${location.pathname}${location.search}#${next}`);
  showView(next);
}
function showView(view) {
  state.view = view;
  $(".app-main").dataset.view = view; // app.css uses it to keep the trading form near the top
  $("#viewSwap").hidden = view !== "swap";
  $("#viewPortfolio").hidden = view !== "portfolio"; // portfolio.js fills it
  $("#viewPools").hidden = view !== "pools";
  $("#viewFeed").hidden = view !== "feed";
  $("#viewPositions").hidden = view !== "positions";
  $$(".tab").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.view === view)));
  if (view === "feed" && !state.feed.loaded && API_URL) loadFeed();
  if (view === "feed") renderFeed();
}

/* =========================================================
   Static text
   ========================================================= */
function applyText() {
  $$("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
  $("#composeText").placeholder = t("composePlaceholder");
  renderAccount();
  renderPositions();
  renderFeed();
}

/* =========================================================
   Wire up
   ========================================================= */
$("#connectBtn").addEventListener("click", connect);
$("#signBtn").addEventListener("click", signIn);
$("#signOutBtn").addEventListener("click", signOut);
$("#switchBtn").addEventListener("click", switchNetwork);
$("#walletBtn").addEventListener("click", () => {
  if (!state.account) return connect();
  if (state.chainOk === false) return switchNetwork();
  const done = () => toast(t("copied"));
  if (navigator.clipboard) navigator.clipboard.writeText(state.account).then(done, () => toast(state.account));
  else toast(state.account);
});
$("#showClosed").addEventListener("change", renderPositions);
$("#lookup").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#lookupInput").value.trim();
  if (!isAddress(v, { strict: false })) {
    $("#lookupErr").textContent = t("badAddr");
    return;
  }
  $("#lookupErr").textContent = "";
  loadPositions(v);
});
/** Shows the positions of the same address on another chain. */
function pickNet(net, reload = true) {
  state.net = net;
  $$("#posNet button").forEach((b) => {
    const on = b.dataset.net === net.key;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  if (reload && state.owner) loadPositions(state.owner);
  else if (reload) renderPositions();
}
$$("#posNet button").forEach((b) => b.addEventListener("click", () => b.dataset.net !== state.net.key && pickNet(NETS[b.dataset.net])));
$("#lookupInput").addEventListener("input", () => ($("#lookupErr").textContent = ""));
$("#posGrid").addEventListener("click", (e) => {
  const post = e.target.closest("[data-post]");
  if (post) return openComposer(post.dataset.post);
  if (e.target.closest("[data-signin]")) signIn();
});
$("#posEmpty").addEventListener("click", (e) => {
  if (e.target.closest("[data-retry-positions]") && state.owner) loadPositions(state.owner, { updateUrl: false });
});
$("#feedEmpty").addEventListener("click", (e) => {
  if (e.target.closest("[data-retry-feed]")) loadFeed();
});
$("#feedRefresh").addEventListener("click", () => loadFeed());
$("#feedMore").addEventListener("click", () => loadFeed({ append: true }));
$("#feedList").addEventListener("click", (e) => {
  const a = e.target.closest(".cc__who a");
  if (!a) return;
  e.preventDefault();
  const q = new URL(a.href).searchParams;
  const addr = q.get("address");
  pickNet(netOf(q.get("chain")), false);
  $("#lookupInput").value = addr;
  loadPositions(addr);
  showView("positions");
  window.scrollTo({ top: $(".tabs").offsetTop - 80, behavior: "smooth" });
});
$$(".tab").forEach((tab) =>
  tab.addEventListener("click", (e) => {
    e.preventDefault();
    go(tab.dataset.view);
  })
);
window.addEventListener("hashchange", () => showView(viewFromHash() || "swap"));
$("#composeForm").addEventListener("submit", submitCallout);
$("#composeText").addEventListener("input", () => {
  updateCount();
  $("#composeErr").textContent = "";
});
$("#composeCancel").addEventListener("click", closeComposer);
$("#composeClose").addEventListener("click", closeComposer);

if (wallet()?.on) {
  wallet().on("accountsChanged", (accts) => {
    if (!state.account) return; // only follow the wallet while connected here
    setAccount(accts[0] || null);
  });
  wallet().on("chainChanged", () => refreshChain().then(renderAccount));
}

// Local development only: lets tests inspect state. Never exposed on the live site.
if (["localhost", "127.0.0.1"].includes(location.hostname)) window.__retraDebug = { state, renderPositions };

/* ---------- start ---------- */
/* ---------- no wallet in this browser (phones): offer to open RETRA inside a wallet app ---------- */
function renderWalletHelp() {
  const box = $("#walletHelp");
  const WL = window.RETRA_WALLET_LINKS;
  if (!box || !WL) return;
  box.hidden = Boolean(wallet());
  if (box.hidden) return;
  $("#walletHelpLinks").innerHTML = WL.links(location.href)
    .map((l) => `<a class="btn btn--ghost btn--sm" href="${esc(l.href)}" rel="noopener">Open in ${esc(l.name)}</a>`)
    .join("");
}
window.addEventListener("hashchange", renderWalletHelp);
window.addEventListener("ethereum#initialized", renderWalletHelp, { once: true }); // wallets that inject late

(async function start() {
  applyText();
  pickNet(state.net, false);
  renderWalletHelp();

  const param = new URL(location.href).searchParams.get("address");
  showView(viewFromHash() || (param ? "positions" : "swap"));

  state.session = loadSession();
  // A server session must still be accepted by the API.
  if (state.session?.token) {
    try {
      await api("GET", "/me", null, { auth: true });
    } catch (e) {
      if (e.code === "signed_out") {
        state.session = null;
        saveSession(null);
      }
    }
  }

  // Restore a remembered sign-in without a wallet popup (eth_accounts never prompts).
  if (state.session && wallet()) {
    try {
      const accts = (await wallet().request({ method: "eth_accounts" })).map((a) => getAddress(a));
      if (accts.includes(state.session.address)) {
        await setAccount(state.session.address);
        if (param && isAddress(param, { strict: false }) && getAddress(param) !== state.account) {
          $("#lookupInput").value = param;
          loadPositions(param, { updateUrl: false });
        }
        return;
      }
    } catch (e) {
      /* wallet unavailable: fall through */
    }
  }
  if (param && isAddress(param, { strict: false })) {
    $("#lookupInput").value = param;
    loadPositions(param, { updateUrl: false });
  }
  renderAccount();
})();
