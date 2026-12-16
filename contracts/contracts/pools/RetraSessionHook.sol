// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {NYSession} from "./NYSession.sol";

interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// Robinhood stock tokens (ERC-8056) expose this flag while a corporate action is processed.
interface IStockToken {
    function oraclePaused() external view returns (bool);
}

/// @title RETRA Pools: a Uniswap v4 hook for stock-token / USDG pools that keep New York market hours
/// @notice Before every swap the hook reads the New York exchange session and sets the LP fee for it
/// (cheapest in regular hours, highest while the market is closed). After every swap it enforces a per-swap
/// cap and a rolling cap in USDG, and while the Chainlink price is live it refuses swaps that push the pool
/// price too far from that price. If the price is stale or paused, the pool falls back to the closed-market rules.
/// @dev The hook never holds funds: liquidity lives in the Uniswap v4 PoolManager. It has no add/remove-liquidity
/// callbacks, so LP deposits and withdrawals are never blocked, not even while paused. Unaudited beta.
contract RetraSessionHook is IHooks, Ownable2Step {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    enum Session {
        Closed,
        Overnight,
        PreMarket,
        Regular,
        AfterHours
    }

    /// Per-session rules. Fee in hundredths of a bip (500 = 0.05%). Caps in USDG units (6 decimals), 0 = no cap.
    struct Rules {
        uint24 fee;
        uint16 maxDeviationBps; // 0 = no price check in this session
        uint64 perSwapCap;
        uint64 windowCap; // per clock hour; for Closed: per closed day
    }

    struct PoolConfig {
        address stock;
        address feed;
        bool stockIs0;
        bool active;
        uint8 stockDecimals;
        uint8 feedDecimals;
    }

    struct Flow {
        uint64 bucket;
        uint128 used;
    }

    uint256 public constant VERSION = 1;
    uint8 public constant DAY_CLOSED = 1;
    uint8 public constant DAY_EARLY_CLOSE = 2;
    uint24 public constant MAX_FEE = 30_000; // 3%
    uint16 public constant MAX_DEVIATION_BPS = 5_000;
    int24 public constant TICK_SPACING = 10;
    uint8 public constant USDG_DECIMALS = 6;
    uint256 private constant Q128 = 1 << 128;
    uint256 private constant Q192 = 1 << 192;

    IPoolManager public immutable poolManager;
    address public immutable usdg;

    bool public paused;
    uint32 public maxFeedAge;
    Rules[5] internal _rules;
    /// New York trading-day number (days since 1970-01-01) => DAY_CLOSED or DAY_EARLY_CLOSE.
    mapping(uint32 => uint8) public calendar;
    mapping(PoolId => PoolConfig) public pools;
    mapping(PoolId => Flow) public flow;
    /// Stock token => its RETRA pool id.
    mapping(address => PoolId) public poolOf;
    PoolId[] internal _poolIds;

    event PoolCreated(PoolId indexed id, address indexed stock, address feed, bool stockIs0, uint160 sqrtPriceX96);
    event PoolActiveSet(PoolId indexed id, bool active);
    event FeedSet(PoolId indexed id, address feed);
    event RulesSet(Session indexed session, Rules rules);
    event MaxFeedAgeSet(uint32 maxFeedAge);
    event CalendarSet(uint32 indexed day, uint8 kind);
    event PausedSet(bool paused);
    /// One per swap: the session whose rules applied, whether the price was stale or paused, the USDG side of the
    /// swap and the LP fee charged (hundredths of a bip). Used for the per-session LP statistics.
    event SessionSwap(PoolId indexed id, Session session, bool priceStale, uint256 usdgAmount, uint24 fee);

    error NotPoolManager();
    error HookNotImplemented();
    error OnlyRetraCreatesPools();
    error IsPaused();
    error UnknownPool();
    error PoolExists();
    error BadFeed();
    error BadToken();
    error BadRules();
    error BadFeedAge();
    error BadCalendar();
    error SwapTooLarge(uint256 usdgAmount, uint256 cap);
    error SessionCapReached(uint256 used, uint256 cap);
    error PriceTooFar(uint256 deviationBps, uint256 maxBps);

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    constructor(IPoolManager poolManager_, address usdg_, address owner_) Ownable(owner_) {
        poolManager = poolManager_;
        usdg = usdg_;
        Hooks.validateHookPermissions(
            IHooks(address(this)),
            Hooks.Permissions({
                beforeInitialize: true,
                afterInitialize: false,
                beforeAddLiquidity: false,
                afterAddLiquidity: false,
                beforeRemoveLiquidity: false,
                afterRemoveLiquidity: false,
                beforeSwap: true,
                afterSwap: true,
                beforeDonate: false,
                afterDonate: false,
                beforeSwapReturnDelta: false,
                afterSwapReturnDelta: false,
                afterAddLiquidityReturnDelta: false,
                afterRemoveLiquidityReturnDelta: false
            })
        );
        // Beta defaults (small caps). USDG has 6 decimals.
        _setRules(Session.Closed, Rules({fee: 10_000, maxDeviationBps: 0, perSwapCap: 10e6, windowCap: 100e6}));
        _setRules(Session.Overnight, Rules({fee: 5_000, maxDeviationBps: 500, perSwapCap: 25e6, windowCap: 250e6}));
        _setRules(Session.PreMarket, Rules({fee: 3_000, maxDeviationBps: 300, perSwapCap: 25e6, windowCap: 250e6}));
        _setRules(Session.Regular, Rules({fee: 500, maxDeviationBps: 200, perSwapCap: 50e6, windowCap: 500e6}));
        _setRules(Session.AfterHours, Rules({fee: 3_000, maxDeviationBps: 300, perSwapCap: 25e6, windowCap: 250e6}));
        // Chainlink stock feeds have a 24 h heartbeat during market days and pause on weekends.
        maxFeedAge = 26 hours;
        emit MaxFeedAgeSet(26 hours);
    }

    /* ------------------------------------------------------------------ */
    /*  Owner: pools and settings (nothing here can move LP funds)         */
    /* ------------------------------------------------------------------ */

    /// Creates the stock/USDG pool for `stock`, starting at the Chainlink price of `feed`.
    function createPool(address stock, address feed) external onlyOwner returns (PoolId id) {
        if (stock == address(0) || stock == usdg) revert BadToken();
        if (PoolId.unwrap(poolOf[stock]) != bytes32(0)) revert PoolExists();
        uint8 stockDecimals = IERC20Metadata(stock).decimals();
        if (stockDecimals > 30) revert BadToken();
        (uint256 answer, uint8 feedDecimals) = _readFeedForSetup(feed);

        bool stockIs0 = stock < usdg;
        PoolKey memory key = _key(stock, stockIs0);
        id = key.toId();
        pools[id] = PoolConfig({
            stock: stock,
            feed: feed,
            stockIs0: stockIs0,
            active: true,
            stockDecimals: stockDecimals,
            feedDecimals: feedDecimals
        });
        poolOf[stock] = id;
        _poolIds.push(id);

        (uint256 num, uint256 den) = _oracleRatio(pools[id], answer);
        uint160 sqrtPriceX96 = uint160(Math.sqrt(FullMath.mulDiv(num, Q192, den)));
        // The hook's own call skips beforeInitialize (Uniswap's no-self-call rule), so only RETRA can create pools.
        poolManager.initialize(key, sqrtPriceX96);
        emit PoolCreated(id, stock, feed, stockIs0, sqrtPriceX96);
    }

    function setPoolActive(address stock, bool active) external onlyOwner {
        PoolId id = poolOf[stock];
        if (pools[id].stock == address(0)) revert UnknownPool();
        pools[id].active = active;
        emit PoolActiveSet(id, active);
    }

    /// Replace a pool's price feed (for example if Chainlink moves it).
    function setFeed(address stock, address feed) external onlyOwner {
        PoolId id = poolOf[stock];
        if (pools[id].stock == address(0)) revert UnknownPool();
        (, uint8 feedDecimals) = _readFeedForSetup(feed);
        pools[id].feed = feed;
        pools[id].feedDecimals = feedDecimals;
        emit FeedSet(id, feed);
    }

    function setRules(Session session, Rules calldata rules_) external onlyOwner {
        _setRules(session, rules_);
    }

    function setMaxFeedAge(uint32 age) external onlyOwner {
        if (age < 1 hours || age > 7 days) revert BadFeedAge();
        maxFeedAge = age;
        emit MaxFeedAgeSet(age);
    }

    /// kind: 0 = normal day, DAY_CLOSED = exchange holiday, DAY_EARLY_CLOSE = regular session ends 13:00.
    function setCalendar(uint32[] calldata days_, uint8[] calldata kinds) external onlyOwner {
        if (days_.length != kinds.length) revert BadCalendar();
        for (uint256 i = 0; i < days_.length; i++) {
            if (kinds[i] > DAY_EARLY_CLOSE) revert BadCalendar();
            calendar[days_[i]] = kinds[i];
            emit CalendarSet(days_[i], kinds[i]);
        }
    }

    /// Stops swaps in every RETRA pool. Adding and removing liquidity keep working.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /* ------------------------------------------------------------------ */
    /*  Views                                                             */
    /* ------------------------------------------------------------------ */

    /// The exchange session at unix time t, and its New York trading day (days since 1970-01-01).
    /// A trading day runs from 20:00 New York time the evening before to 20:00 on the day.
    function sessionAt(uint256 t) public view returns (Session session, uint256 tradingDay) {
        uint256 local = NYSession.toNewYork(t);
        tradingDay = (local + 4 hours) / 1 days;
        uint256 wd = NYSession.weekday(tradingDay);
        uint8 kind = calendar[uint32(tradingDay)];
        if (wd == 0 || wd == 6 || kind == DAY_CLOSED) return (Session.Closed, tradingDay);
        uint256 tod = local % 1 days;
        if (tod >= 20 hours || tod < 4 hours) return (Session.Overnight, tradingDay);
        if (tod < 9 hours + 30 minutes) return (Session.PreMarket, tradingDay);
        if (tod < (kind == DAY_EARLY_CLOSE ? 13 hours : 16 hours)) return (Session.Regular, tradingDay);
        return (Session.AfterHours, tradingDay);
    }

    function rules(Session session) external view returns (Rules memory) {
        return _rules[uint8(session)];
    }

    function poolIds() external view returns (PoolId[] memory) {
        return _poolIds;
    }

    function poolKey(address stock) external view returns (PoolKey memory) {
        PoolConfig memory c = pools[poolOf[stock]];
        if (c.stock == address(0)) revert UnknownPool();
        return _key(stock, c.stockIs0);
    }

    /// What a swap right now would get: the session whose rules apply (Closed when the price is stale or paused),
    /// whether the price is stale, the fee, the Chainlink and pool prices (currency1 per currency0, Q128) and their
    /// distance in basis points.
    function status(address stock)
        external
        view
        returns (
            Session session,
            bool priceStale,
            uint24 fee,
            uint256 oraclePriceX128,
            uint256 poolPriceX128,
            uint256 deviationBps
        )
    {
        PoolId id = poolOf[stock];
        PoolConfig memory c = pools[id];
        if (c.stock == address(0)) revert UnknownPool();
        (session, priceStale) = _effectiveSession(c);
        fee = _rules[uint8(session)].fee;
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        poolPriceX128 = _poolPriceX128(sqrtPriceX96);
        (bool ok, uint256 answer) = _readFeed(c);
        if (ok) {
            oraclePriceX128 = _oraclePriceX128(c, answer);
            deviationBps = _deviationBps(poolPriceX128, oraclePriceX128);
        }
    }

    /* ------------------------------------------------------------------ */
    /*  Hook callbacks                                                     */
    /* ------------------------------------------------------------------ */

    /// Nobody but this contract may create a pool with this hook. (Its own initialize call skips this callback.)
    function beforeInitialize(address, PoolKey calldata, uint160) external view onlyPoolManager returns (bytes4) {
        revert OnlyRetraCreatesPools();
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (paused) revert IsPaused();
        PoolId id = key.toId();
        PoolConfig memory c = pools[id];
        if (!c.active) revert UnknownPool();
        (Session session, bool stale) = _effectiveSession(c);
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        _tstore(id, (uint256(uint8(session)) << 168) | (stale ? uint256(1) << 160 : 0) | uint256(sqrtPriceX96));
        uint24 fee = _rules[uint8(session)].fee;
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta delta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        PoolId id = key.toId();
        PoolConfig memory c = pools[id];
        uint256 packed = _tload(id);
        _tstore(id, 0);
        Session session = Session(uint8(packed >> 168));
        bool stale = (packed >> 160) & 1 == 1;
        Rules memory r = _rules[uint8(session)];

        int128 usdgDelta = c.stockIs0 ? delta.amount1() : delta.amount0();
        uint256 usdgAmount = usdgDelta < 0 ? uint256(-int256(usdgDelta)) : uint256(int256(usdgDelta));
        _checkCaps(id, session, r, usdgAmount);
        if (r.maxDeviationBps != 0 && !stale) _checkPrice(id, c, uint160(packed), r.maxDeviationBps);

        emit SessionSwap(id, session, stale, usdgAmount, r.fee);
        return (IHooks.afterSwap.selector, 0);
    }

    /// Per-swap cap and per-window cap, in USDG. The window is the clock hour, or the whole day when closed.
    function _checkCaps(PoolId id, Session session, Rules memory r, uint256 usdgAmount) internal {
        if (r.perSwapCap != 0 && usdgAmount > r.perSwapCap) revert SwapTooLarge(usdgAmount, r.perSwapCap);
        (, uint256 tradingDay) = sessionAt(block.timestamp);
        uint64 bucket = (uint64(uint8(session)) << 56)
            | uint64(session == Session.Closed ? tradingDay : block.timestamp / 1 hours);
        Flow storage f = flow[id];
        if (f.bucket != bucket) {
            f.bucket = bucket;
            f.used = 0;
        }
        uint256 used = uint256(f.used) + usdgAmount;
        if (r.windowCap != 0 && used > r.windowCap) revert SessionCapReached(used, r.windowCap);
        f.used = uint128(used);
    }

    /// While the Chainlink price is live, a swap may not leave the pool price further than maxBps from it, unless
    /// the swap moved the pool price closer to the Chainlink price.
    function _checkPrice(PoolId id, PoolConfig memory c, uint160 sqrtBefore, uint16 maxBps) internal view {
        (bool ok, uint256 answer) = _readFeed(c);
        if (!ok) return;
        uint256 oracle = _oraclePriceX128(c, answer);
        (uint160 sqrtAfter,,,) = poolManager.getSlot0(id);
        uint256 devAfter = _deviationBps(_poolPriceX128(sqrtAfter), oracle);
        if (devAfter <= maxBps) return;
        uint256 devBefore = _deviationBps(_poolPriceX128(sqrtBefore), oracle);
        if (devAfter > devBefore) revert PriceTooFar(devAfter, maxBps);
    }

    /* Unused callbacks: their permission bits are off, so the PoolManager never calls them. */

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    /* ------------------------------------------------------------------ */
    /*  Internal                                                           */
    /* ------------------------------------------------------------------ */

    function _setRules(Session session, Rules memory r) internal {
        if (r.fee > MAX_FEE || r.maxDeviationBps > MAX_DEVIATION_BPS) revert BadRules();
        _rules[uint8(session)] = r;
        emit RulesSet(session, r);
    }

    function _key(address stock, bool stockIs0) internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(stockIs0 ? stock : usdg),
            currency1: Currency.wrap(stockIs0 ? usdg : stock),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(this))
        });
    }

    /// The session whose rules apply now: the clock's session, or Closed when the price is stale or paused.
    function _effectiveSession(PoolConfig memory c) internal view returns (Session session, bool stale) {
        (session,) = sessionAt(block.timestamp);
        if (session != Session.Closed) {
            (bool ok,) = _readFeed(c);
            if (!ok) return (Session.Closed, true);
        }
    }

    /// The Chainlink price if it is usable now: positive, not older than maxFeedAge, token oracle not paused.
    function _readFeed(PoolConfig memory c) internal view returns (bool ok, uint256 answer) {
        try IAggregatorV3(c.feed).latestRoundData() returns (uint80, int256 a, uint256, uint256 updatedAt, uint80) {
            if (a <= 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > maxFeedAge) return (false, 0);
            answer = uint256(a);
        } catch {
            return (false, 0);
        }
        try IStockToken(c.stock).oraclePaused() returns (bool p) {
            if (p) return (false, 0);
        } catch {}
        return (true, answer);
    }

    function _readFeedForSetup(address feed) internal view returns (uint256 answer, uint8 feedDecimals) {
        if (feed == address(0)) revert BadFeed();
        feedDecimals = IAggregatorV3(feed).decimals();
        (, int256 a,, uint256 updatedAt,) = IAggregatorV3(feed).latestRoundData();
        if (feedDecimals > 30 || a <= 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > 7 days) {
            revert BadFeed();
        }
        answer = uint256(a);
    }

    /// Chainlink price as a raw-unit ratio currency1/currency0 = num/den.
    function _oracleRatio(PoolConfig memory c, uint256 answer) internal pure returns (uint256 num, uint256 den) {
        uint256 usdgSide = answer * 10 ** USDG_DECIMALS;
        uint256 stockSide = 10 ** (uint256(c.feedDecimals) + c.stockDecimals);
        return c.stockIs0 ? (usdgSide, stockSide) : (stockSide, usdgSide);
    }

    function _oraclePriceX128(PoolConfig memory c, uint256 answer) internal pure returns (uint256) {
        (uint256 num, uint256 den) = _oracleRatio(c, answer);
        return FullMath.mulDiv(num, Q128, den);
    }

    function _poolPriceX128(uint160 sqrtPriceX96) internal pure returns (uint256) {
        return FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 64);
    }

    function _deviationBps(uint256 a, uint256 b) internal pure returns (uint256) {
        if (b == 0) return type(uint256).max;
        return FullMath.mulDiv(a > b ? a - b : b - a, 10_000, b);
    }

    function _tslot(PoolId id) private pure returns (bytes32) {
        return keccak256(abi.encode(PoolId.unwrap(id), "retra.swap"));
    }

    function _tstore(PoolId id, uint256 value) private {
        bytes32 slot = _tslot(id);
        assembly ("memory-safe") {
            tstore(slot, value)
        }
    }

    function _tload(PoolId id) private view returns (uint256 value) {
        bytes32 slot = _tslot(id);
        assembly ("memory-safe") {
            value := tload(slot)
        }
    }
}
