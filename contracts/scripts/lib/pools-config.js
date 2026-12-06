// RETRA Pools: Robinhood Chain mainnet addresses and the market calendar.
// Stock tokens: Robinhood's canonical list (docs.robinhood.com/chain/contracts). Feeds: Chainlink's directory for
// Robinhood Chain (reference-data-directory "robinhood-mainnet"), all 8 decimals, 24 h heartbeat, 0.5% deviation,
// checked on-chain on 2026-12-06. NFLX has no Chainlink feed on Robinhood Chain, so it has no RETRA pool.

const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const QUOTER = "0x8dc178efb8111bb0973dd9d722ebeff267c98f94";
const POSITION_MANAGER = "0x58daec3116aae6d93017baaea7749052e8a04fa7";

const TOKENS = [
  { symbol: "AAPL", name: "Apple", token: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", feed: "0x6B22A786bAa607d76728168703a39Ea9C99f2cD0" },
  { symbol: "NVDA", name: "NVIDIA", token: null, feed: "0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15" },
  { symbol: "TSLA", name: "Tesla", token: null, feed: "0x4A1166a659A55625345e9515b32adECea5547C38" },
  { symbol: "SPY", name: "SPDR S&P 500 ETF", token: null, feed: "0x319724394D3A0e3669269846abE664Cd621f9f6A" },
  { symbol: "QQQ", name: "Invesco QQQ", token: null, feed: "0x80901d846d5D7B030F26B480776EE3b29374C2ae" },
  { symbol: "MSFT", name: "Microsoft", token: null, feed: "0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E" },
  { symbol: "GOOGL", name: "Alphabet Class A", token: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3", feed: "0xF6f373a037c30F0e5010d854385cA89185AE638b" },
  { symbol: "AMZN", name: "Amazon", token: "0x12f190a9F9d7D37a250758b26824B97CE941bF54", feed: "0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C" },
  { symbol: "META", name: "Meta", token: null, feed: "0x7C38C00C30BEe9378381E7B6135d7283356D71b1" },
  { symbol: "PLTR", name: "Palantir", token: null, feed: "0x820ABedFF239034956B7A9d2F0a331f9F075eB4c" },
  { symbol: "AMD", name: "AMD", token: "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC", feed: "0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72" },
  { symbol: "COIN", name: "Coinbase", token: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b", feed: "0xA3a468A452940B7D6b69991207B508c609a98Ef2" },
];

// Token addresses not written above come from the app's checked list (app/pools.json), so both stay in step.
const appPools = require("../../../app/pools.json");
for (const t of TOKENS) {
  const fromApp = appPools.tokens.find((x) => x.symbol === t.symbol);
  if (!fromApp) throw new Error(`${t.symbol} is missing from app/pools.json`);
  if (t.token && t.token.toLowerCase() !== fromApp.address.toLowerCase()) throw new Error(`${t.symbol}: token address mismatch`);
  t.token = fromApp.address;
}

// NYSE holidays (closed all day) and early closes (13:00) as New York dates.
const HOLIDAYS = [
  "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05",
  "2027-09-06", "2027-11-25", "2027-12-24",
];
const EARLY_CLOSES = ["2026-12-24", "2027-11-26"];

const dayNumber = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
const CALENDAR = {
  days: [...HOLIDAYS.map(dayNumber), ...EARLY_CLOSES.map(dayNumber)],
  kinds: [...HOLIDAYS.map(() => 1), ...EARLY_CLOSES.map(() => 2)],
};

module.exports = { POOL_MANAGER, USDG, STATE_VIEW, QUOTER, POSITION_MANAGER, TOKENS, HOLIDAYS, EARLY_CLOSES, CALENDAR, dayNumber };
