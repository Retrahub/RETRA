// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RETRA Proof: USDG bounty escrow for research replication
/// @notice A funder locks USDG for a paper and its pinned manifest. Approved replication nodes re-run it and
/// submit a result hash plus one verdict per claim. When two different nodes submit the same result and the
/// same verdicts, the verdicts are written here and the bounty is paid to those two nodes. It pays the same on
/// any verdict. If no two runs match before the deadline, the funder gets everything back.
/// @dev The owner manages the node list, the fee for new bounties, the per-bounty cap and a pause switch.
/// The owner has no function that moves escrowed funds. Unaudited: keep the cap small.
contract RetraProof is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open,
        Finalized,
        Refunded
    }

    /// Verdict codes, one byte per claim.
    uint8 public constant REPLICATED = 1;
    uint8 public constant PARTIAL = 2;
    uint8 public constant FAILED = 3;
    uint8 public constant COULD_NOT_RUN = 4;

    uint256 public constant VERSION = 1;
    uint16 public constant MAX_FEE_BPS = 500; // 5%
    uint8 public constant MAX_CLAIMS = 32;
    uint64 public constant MIN_DURATION = 1 days;
    uint64 public constant MAX_DURATION = 180 days;
    /// A newly added node can only submit after this delay, so funders can see it coming and cancel.
    uint64 public constant NODE_DELAY = 2 days;

    struct Bounty {
        address funder;
        uint64 deadline;
        uint16 feeBps; // fee taken at creation time; later fee changes never touch this bounty
        uint8 claimCount;
        Status status;
        uint32 submissions;
        uint256 amount;
        bytes32 paperHash; // keccak256 of the paper id (DOI or arXiv id)
        bytes32 manifestHash; // pinned code commit, data hashes, seeds and tolerances
        bytes32 resultHash; // evidence bundle of the two matching runs (set when finalized)
        address runner; // first node of the matching pair
        address confirmer; // second node of the matching pair
        bytes verdicts; // one verdict code per claim (set when finalized)
    }

    IERC20 public immutable usdg;

    uint256 public maxBounty;
    uint16 public feeBps;
    address public treasury;
    bool public paused;

    /// 0 = not a node. Otherwise the time from which the node may submit.
    mapping(address => uint64) public nodeActiveFrom;

    uint256 public bountyCount;
    mapping(uint256 => Bounty) private _bounties;
    mapping(uint256 => mapping(address => bool)) public hasSubmitted;
    /// bounty id => keccak256(resultHash, verdicts) => node that submitted it first
    mapping(uint256 => mapping(bytes32 => address)) public firstSubmitter;

    event NodeAdded(address indexed node, uint64 activeFrom);
    event NodeRemoved(address indexed node);
    event FeeSet(uint16 feeBps, address treasury);
    event MaxBountySet(uint256 maxBounty);
    event PausedSet(bool paused);
    event BountyCreated(
        uint256 indexed id,
        address indexed funder,
        bytes32 indexed paperHash,
        bytes32 manifestHash,
        uint8 claimCount,
        uint256 amount,
        uint64 deadline,
        uint16 feeBps,
        string uri
    );
    event RunSubmitted(uint256 indexed id, address indexed node, bytes32 resultHash, bytes verdicts);
    event BountyFinalized(
        uint256 indexed id,
        bytes32 resultHash,
        bytes verdicts,
        address runner,
        address confirmer,
        uint256 runnerPay,
        uint256 confirmerPay,
        uint256 fee
    );
    event BountyRefunded(uint256 indexed id, address indexed funder, uint256 amount, bool cancelled);

    error IsPaused();
    error ZeroAddress();
    error FeeTooHigh();
    error AlreadyNode();
    error NotNode();
    error BadClaimCount();
    error BadAmount();
    error OverCap();
    error BadDeadline();
    error EmptyHash();
    error FeeOnTransferToken();
    error NotOpen();
    error DeadlinePassed();
    error DeadlineNotReached();
    error AlreadySubmitted();
    error BadVerdicts();
    error NotFunder();
    error HasSubmissions();

    modifier whenNotPaused() {
        if (paused) revert IsPaused();
        _;
    }

    constructor(IERC20 usdg_, address owner_, address treasury_, uint256 maxBounty_) Ownable(owner_) {
        if (address(usdg_) == address(0) || treasury_ == address(0)) revert ZeroAddress();
        usdg = usdg_;
        treasury = treasury_;
        maxBounty = maxBounty_;
        emit FeeSet(0, treasury_);
        emit MaxBountySet(maxBounty_);
    }

    /* ---------------- owner settings (never move escrowed funds) ---------------- */

    function addNode(address node) external onlyOwner {
        if (node == address(0)) revert ZeroAddress();
        if (nodeActiveFrom[node] != 0) revert AlreadyNode();
        uint64 activeFrom = uint64(block.timestamp) + NODE_DELAY;
        nodeActiveFrom[node] = activeFrom;
        emit NodeAdded(node, activeFrom);
    }

    function removeNode(address node) external onlyOwner {
        if (nodeActiveFrom[node] == 0) revert NotNode();
        nodeActiveFrom[node] = 0;
        emit NodeRemoved(node);
    }

    /// Applies to bounties created after this call only.
    function setFee(uint16 feeBps_, address treasury_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        if (treasury_ == address(0)) revert ZeroAddress();
        feeBps = feeBps_;
        treasury = treasury_;
        emit FeeSet(feeBps_, treasury_);
    }

    /// Applies to bounties created after this call only.
    function setMaxBounty(uint256 maxBounty_) external onlyOwner {
        maxBounty = maxBounty_;
        emit MaxBountySet(maxBounty_);
    }

    /// Stops new bounties and new runs. Cancels and refunds keep working.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /* ---------------- funders ---------------- */

    /// @param paperHash keccak256 of the paper id (DOI or arXiv id)
    /// @param manifestHash hash of the pinned manifest (code commit, data hashes, seeds, tolerances)
    /// @param claimCount number of claims to check, 1 to 32
    /// @param amount USDG to lock; approve exactly this amount first
    /// @param deadline unix time; runs are accepted before it, refunds after it
    /// @param uri where the paper, claims and manifest can be read (shown in the event only)
    function createBounty(
        bytes32 paperHash,
        bytes32 manifestHash,
        uint8 claimCount,
        uint256 amount,
        uint64 deadline,
        string calldata uri
    ) external nonReentrant whenNotPaused returns (uint256 id) {
        if (paperHash == bytes32(0) || manifestHash == bytes32(0)) revert EmptyHash();
        if (claimCount == 0 || claimCount > MAX_CLAIMS) revert BadClaimCount();
        if (amount == 0) revert BadAmount();
        if (amount > maxBounty) revert OverCap();
        if (deadline < block.timestamp + MIN_DURATION || deadline > block.timestamp + MAX_DURATION) {
            revert BadDeadline();
        }

        uint256 before = usdg.balanceOf(address(this));
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        if (usdg.balanceOf(address(this)) - before != amount) revert FeeOnTransferToken();

        id = ++bountyCount;
        Bounty storage b = _bounties[id];
        b.funder = msg.sender;
        b.deadline = deadline;
        b.feeBps = feeBps;
        b.claimCount = claimCount;
        b.status = Status.Open;
        b.amount = amount;
        b.paperHash = paperHash;
        b.manifestHash = manifestHash;

        emit BountyCreated(id, msg.sender, paperHash, manifestHash, claimCount, amount, deadline, feeBps, uri);
    }

    /// The funder can take the bounty back while no node has submitted a run yet.
    function cancel(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.status != Status.Open) revert NotOpen();
        if (msg.sender != b.funder) revert NotFunder();
        if (b.submissions != 0) revert HasSubmissions();
        _refund(id, b, true);
    }

    /// After the deadline, anyone can send an unfinished bounty back to its funder.
    function refund(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.status != Status.Open) revert NotOpen();
        if (block.timestamp < b.deadline) revert DeadlineNotReached();
        _refund(id, b, false);
    }

    /* ---------------- replication nodes ---------------- */

    /// @param resultHash hash of the run's evidence bundle (attestation, inputs, outputs)
    /// @param verdicts one verdict code (1 to 4) per claim
    function submitRun(uint256 id, bytes32 resultHash, bytes calldata verdicts) external nonReentrant whenNotPaused {
        Bounty storage b = _bounties[id];
        if (b.status != Status.Open) revert NotOpen();
        if (block.timestamp >= b.deadline) revert DeadlinePassed();
        if (!isActiveNode(msg.sender)) revert NotNode();
        if (hasSubmitted[id][msg.sender]) revert AlreadySubmitted();
        if (resultHash == bytes32(0)) revert EmptyHash();
        if (verdicts.length != b.claimCount) revert BadVerdicts();
        for (uint256 i = 0; i < verdicts.length; i++) {
            uint8 v = uint8(verdicts[i]);
            if (v < REPLICATED || v > COULD_NOT_RUN) revert BadVerdicts();
        }

        hasSubmitted[id][msg.sender] = true;
        b.submissions += 1;
        emit RunSubmitted(id, msg.sender, resultHash, verdicts);

        bytes32 key = keccak256(abi.encode(resultHash, verdicts));
        address first = firstSubmitter[id][key];
        // A match only counts if the earlier node is still an active node.
        if (first == address(0) || !isActiveNode(first)) {
            firstSubmitter[id][key] = msg.sender;
            return;
        }
        _finalize(id, b, resultHash, verdicts, first, msg.sender);
    }

    /* ---------------- views ---------------- */

    function isActiveNode(address node) public view returns (bool) {
        uint64 t = nodeActiveFrom[node];
        return t != 0 && block.timestamp >= t;
    }

    function getBounty(uint256 id) external view returns (Bounty memory) {
        return _bounties[id];
    }

    /* ---------------- internal ---------------- */

    function _finalize(
        uint256 id,
        Bounty storage b,
        bytes32 resultHash,
        bytes calldata verdicts,
        address runner,
        address confirmer
    ) private {
        b.status = Status.Finalized;
        b.resultHash = resultHash;
        b.verdicts = verdicts;
        b.runner = runner;
        b.confirmer = confirmer;

        uint256 fee = (b.amount * b.feeBps) / 10_000;
        uint256 rest = b.amount - fee;
        uint256 confirmerPay = rest / 2;
        uint256 runnerPay = rest - confirmerPay;

        emit BountyFinalized(id, resultHash, verdicts, runner, confirmer, runnerPay, confirmerPay, fee);

        usdg.safeTransfer(runner, runnerPay);
        usdg.safeTransfer(confirmer, confirmerPay);
        if (fee != 0) usdg.safeTransfer(treasury, fee);
    }

    function _refund(uint256 id, Bounty storage b, bool cancelled) private {
        b.status = Status.Refunded;
        emit BountyRefunded(id, b.funder, b.amount, cancelled);
        usdg.safeTransfer(b.funder, b.amount);
    }
}
