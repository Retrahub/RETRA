// Tests for RetraProof (USDG bounty escrow). Run: npm test
const assert = require("node:assert/strict");
const { ethers, network } = require("hardhat");

const DAY = 24 * 60 * 60;
const USDG = (n) => BigInt(Math.round(n * 1e6));
const Status = { None: 0n, Open: 1n, Finalized: 2n, Refunded: 3n };
const PAPER = ethers.id("arXiv:2601.01234");
const MANIFEST = ethers.id("manifest: commit abc123, data sha256 …, seeds 0-4, tol 0.005");
const RESULT = ethers.id("evidence bundle A");
const OTHER_RESULT = ethers.id("evidence bundle B");
const v = (...codes) => ethers.hexlify(Uint8Array.from(codes));

async function reverts(promise, name) {
  await assert.rejects(promise, (e) => {
    assert.match(String(e.message), new RegExp(`custom error '${name}`), `expected ${name}, got: ${e.message}`);
    return true;
  });
}
async function now() {
  return (await ethers.provider.getBlock("latest")).timestamp;
}
async function wait(seconds) {
  await network.provider.send("evm_increaseTime", [seconds]);
  await network.provider.send("evm_mine");
}

describe("RetraProof", function () {
  let owner, funder, nodeA, nodeB, nodeC, treasury, other;
  let token, proof;

  async function bal(addr) {
    return token.balanceOf(addr.address ?? addr);
  }

  async function create({ amount = USDG(100), claims = 3, days = 30, from = funder } = {}) {
    await token.connect(from).approve(await proof.getAddress(), amount);
    const deadline = (await now()) + days * DAY;
    const tx = await proof.connect(from).createBounty(PAPER, MANIFEST, claims, amount, deadline, "ipfs://paper-and-claims");
    await tx.wait();
    return { id: await proof.bountyCount(), deadline, amount };
  }

  beforeEach(async function () {
    [owner, funder, nodeA, nodeB, nodeC, treasury, other] = await ethers.getSigners();
    token = await ethers.deployContract("TestUSDG");
    proof = await ethers.deployContract("RetraProof", [await token.getAddress(), owner.address, treasury.address, USDG(500)]);
    for (const s of [funder, other]) {
      await token.connect(s).faucet();
    }
    for (const n of [nodeA, nodeB, nodeC]) await proof.addNode(n.address);
    await wait(2 * DAY);
  });

  describe("creating a bounty", function () {
    it("locks exactly the amount and stores the bounty", async function () {
      const before = await bal(funder);
      const { id, deadline } = await create({ amount: USDG(100), claims: 3 });
      assert.equal(id, 1n);
      assert.equal(await bal(funder), before - USDG(100));
      assert.equal(await bal(await proof.getAddress()), USDG(100));
      const b = await proof.getBounty(id);
      assert.equal(b.funder, funder.address);
      assert.equal(b.amount, USDG(100));
      assert.equal(b.claimCount, 3n);
      assert.equal(b.deadline, BigInt(deadline));
      assert.equal(b.status, Status.Open);
      assert.equal(b.paperHash, PAPER);
      assert.equal(b.manifestHash, MANIFEST);
      assert.equal(b.feeBps, 0n);
    });

    it("refuses bad input", async function () {
      const addr = await proof.getAddress();
      await token.connect(funder).approve(addr, USDG(1000));
      const t = await now();
      const ok = t + 30 * DAY;
      await reverts(proof.connect(funder).createBounty(ethers.ZeroHash, MANIFEST, 3, USDG(10), ok, ""), "EmptyHash");
      await reverts(proof.connect(funder).createBounty(PAPER, ethers.ZeroHash, 3, USDG(10), ok, ""), "EmptyHash");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 0, USDG(10), ok, ""), "BadClaimCount");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 33, USDG(10), ok, ""), "BadClaimCount");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 3, 0, ok, ""), "BadAmount");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 3, USDG(500.000001), ok, ""), "OverCap");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 3, USDG(10), t + DAY - 60, ""), "BadDeadline");
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 3, USDG(10), t + 181 * DAY, ""), "BadDeadline");
      // the cap itself is allowed
      await proof.connect(funder).createBounty(PAPER, MANIFEST, 32, USDG(500), ok, "");
    });

    it("refuses tokens that take a fee on transfer", async function () {
      const fee = await ethers.deployContract("FeeToken");
      const p = await ethers.deployContract("RetraProof", [await fee.getAddress(), owner.address, treasury.address, ethers.parseEther("100")]);
      await fee.approve(await p.getAddress(), ethers.parseEther("10"));
      await reverts(p.createBounty(PAPER, MANIFEST, 1, ethers.parseEther("10"), (await now()) + 30 * DAY, ""), "FeeOnTransferToken");
    });
  });

  describe("runs and payout", function () {
    it("pays the two matching nodes half each and writes the verdicts", async function () {
      const { id } = await create({ amount: USDG(100), claims: 3 });
      const verdicts = v(1, 2, 3);
      await proof.connect(nodeA).submitRun(id, RESULT, verdicts);
      assert.equal((await proof.getBounty(id)).status, Status.Open);
      await proof.connect(nodeB).submitRun(id, RESULT, verdicts);

      const b = await proof.getBounty(id);
      assert.equal(b.status, Status.Finalized);
      assert.equal(b.resultHash, RESULT);
      assert.equal(b.verdicts, verdicts);
      assert.equal(b.runner, nodeA.address);
      assert.equal(b.confirmer, nodeB.address);
      assert.equal(await bal(nodeA), USDG(50));
      assert.equal(await bal(nodeB), USDG(50));
      assert.equal(await bal(await proof.getAddress()), 0n);
    });

    it("pays the same whatever the verdict, and the odd unit goes to the runner", async function () {
      const { id } = await create({ amount: 101n, claims: 2 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(3, 4));
      await proof.connect(nodeB).submitRun(id, RESULT, v(3, 4));
      assert.equal(await bal(nodeA), 51n);
      assert.equal(await bal(nodeB), 50n);
    });

    it("takes the fee that applied when the bounty was made", async function () {
      await proof.setFee(250, treasury.address); // 2.5%
      const { id } = await create({ amount: USDG(100), claims: 1 });
      await proof.setFee(500, treasury.address); // later change must not apply
      await proof.connect(nodeA).submitRun(id, RESULT, v(1));
      await proof.connect(nodeB).submitRun(id, RESULT, v(1));
      assert.equal(await bal(treasury), USDG(2.5));
      assert.equal(await bal(nodeA), USDG(48.75));
      assert.equal(await bal(nodeB), USDG(48.75));
    });

    it("does not finalize on mismatched runs; a later match does", async function () {
      const { id } = await create({ claims: 2 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1, 1));
      await proof.connect(nodeB).submitRun(id, OTHER_RESULT, v(1, 1)); // different evidence
      assert.equal((await proof.getBounty(id)).status, Status.Open);
      await proof.connect(nodeC).submitRun(id, RESULT, v(1, 1)); // matches A
      const b = await proof.getBounty(id);
      assert.equal(b.status, Status.Finalized);
      assert.equal(b.runner, nodeA.address);
      assert.equal(b.confirmer, nodeC.address);
      assert.equal(await bal(nodeB), 0n);
    });

    it("treats the same evidence with different verdicts as a mismatch", async function () {
      const { id } = await create({ claims: 2 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1, 1));
      await proof.connect(nodeB).submitRun(id, RESULT, v(1, 3));
      assert.equal((await proof.getBounty(id)).status, Status.Open);
    });

    it("refuses bad runs", async function () {
      const { id } = await create({ claims: 3 });
      await reverts(proof.connect(other).submitRun(id, RESULT, v(1, 1, 1)), "NotNode");
      await reverts(proof.connect(nodeA).submitRun(id, ethers.ZeroHash, v(1, 1, 1)), "EmptyHash");
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1, 1)), "BadVerdicts");
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1, 1, 1, 1)), "BadVerdicts");
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1, 0, 1)), "BadVerdicts");
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1, 5, 1)), "BadVerdicts");
      await reverts(proof.connect(nodeA).submitRun(99, RESULT, v(1, 1, 1)), "NotOpen");
      await proof.connect(nodeA).submitRun(id, RESULT, v(1, 1, 1));
      await reverts(proof.connect(nodeA).submitRun(id, OTHER_RESULT, v(1, 1, 1)), "AlreadySubmitted");
    });

    it("a new node waits two days before it can submit", async function () {
      const { id } = await create({ claims: 1 });
      await proof.addNode(other.address);
      assert.equal(await proof.isActiveNode(other.address), false);
      await reverts(proof.connect(other).submitRun(id, RESULT, v(1)), "NotNode");
      await wait(2 * DAY);
      await proof.connect(other).submitRun(id, RESULT, v(1));
    });

    it("ignores the earlier run of a node that was removed", async function () {
      const { id } = await create({ claims: 1 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1));
      await proof.removeNode(nodeA.address);
      await reverts(proof.connect(nodeA).submitRun(id, OTHER_RESULT, v(1)), "NotNode");
      await proof.connect(nodeB).submitRun(id, RESULT, v(1)); // A no longer counts: B becomes first
      assert.equal((await proof.getBounty(id)).status, Status.Open);
      await proof.connect(nodeC).submitRun(id, RESULT, v(1));
      const b = await proof.getBounty(id);
      assert.equal(b.runner, nodeB.address);
      assert.equal(b.confirmer, nodeC.address);
      assert.equal(await bal(nodeA), 0n);
    });

    it("a removed node cannot submit", async function () {
      const { id } = await create({ claims: 1 });
      await proof.removeNode(nodeA.address);
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1)), "NotNode");
    });
  });

  describe("getting money back", function () {
    it("the funder can cancel while no run is in", async function () {
      const before = await bal(funder);
      const { id } = await create({ amount: USDG(100) });
      await reverts(proof.connect(other).cancel(id), "NotFunder");
      await proof.connect(funder).cancel(id);
      assert.equal(await bal(funder), before);
      assert.equal((await proof.getBounty(id)).status, Status.Refunded);
      await reverts(proof.connect(funder).cancel(id), "NotOpen");
      await reverts(proof.connect(nodeA).submitRun(id, RESULT, v(1, 1, 1)), "NotOpen");
    });

    it("cannot cancel once a node has submitted", async function () {
      const { id } = await create({ claims: 1 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1));
      await reverts(proof.connect(funder).cancel(id), "HasSubmissions");
    });

    it("after the deadline anyone can refund it to the funder", async function () {
      const before = await bal(funder);
      const { id } = await create({ amount: USDG(100), claims: 1, days: 10 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1));
      await reverts(proof.connect(other).refund(id), "DeadlineNotReached");
      await wait(10 * DAY);
      await reverts(proof.connect(nodeB).submitRun(id, RESULT, v(1)), "DeadlinePassed");
      await proof.connect(other).refund(id);
      assert.equal(await bal(funder), before);
      assert.equal(await bal(other), USDG(1000));
      await reverts(proof.connect(other).refund(id), "NotOpen");
    });

    it("a finalized bounty cannot be refunded or cancelled", async function () {
      const { id } = await create({ claims: 1, days: 2 });
      await proof.connect(nodeA).submitRun(id, RESULT, v(1));
      await proof.connect(nodeB).submitRun(id, RESULT, v(1));
      await wait(3 * DAY);
      await reverts(proof.refund(id), "NotOpen");
      await reverts(proof.connect(funder).cancel(id), "NotOpen");
    });
  });

  describe("owner", function () {
    it("pause stops new bounties and runs, never refunds", async function () {
      const a = await create({ claims: 1, days: 5 });
      const b = await create({ claims: 1, days: 5 });
      await proof.setPaused(true);
      await token.connect(funder).approve(await proof.getAddress(), USDG(1));
      await reverts(proof.connect(funder).createBounty(PAPER, MANIFEST, 1, USDG(1), (await now()) + 5 * DAY, ""), "IsPaused");
      await reverts(proof.connect(nodeA).submitRun(a.id, RESULT, v(1)), "IsPaused");
      await proof.connect(funder).cancel(a.id);
      await wait(5 * DAY);
      await proof.refund(b.id);
      assert.equal(await bal(await proof.getAddress()), 0n);
    });

    it("only the owner changes settings, within limits", async function () {
      await reverts(proof.connect(other).addNode(other.address), "OwnableUnauthorizedAccount");
      await reverts(proof.connect(other).removeNode(nodeA.address), "OwnableUnauthorizedAccount");
      await reverts(proof.connect(other).setFee(1, other.address), "OwnableUnauthorizedAccount");
      await reverts(proof.connect(other).setMaxBounty(1), "OwnableUnauthorizedAccount");
      await reverts(proof.connect(other).setPaused(true), "OwnableUnauthorizedAccount");
      await reverts(proof.setFee(501, treasury.address), "FeeTooHigh");
      await reverts(proof.setFee(100, ethers.ZeroAddress), "ZeroAddress");
      await reverts(proof.addNode(nodeA.address), "AlreadyNode");
      await reverts(proof.addNode(ethers.ZeroAddress), "ZeroAddress");
      await reverts(proof.removeNode(other.address), "NotNode");
    });

    it("ownership moves only when the new owner accepts", async function () {
      await proof.transferOwnership(other.address);
      assert.equal(await proof.owner(), owner.address);
      await proof.connect(other).acceptOwnership();
      assert.equal(await proof.owner(), other.address);
      await reverts(proof.setPaused(true), "OwnableUnauthorizedAccount");
    });
  });

  it("keeps exactly the open bounties in escrow across a mixed run", async function () {
    const a = await create({ amount: USDG(120), claims: 2, days: 3 });
    const b = await create({ amount: USDG(80), claims: 1, days: 3 });
    const c = await create({ amount: USDG(33.333333), claims: 1, days: 3 });
    const escrow = () => bal(proof.getAddress());
    assert.equal(await escrow(), USDG(120) + USDG(80) + USDG(33.333333));
    await proof.connect(nodeA).submitRun(a.id, RESULT, v(2, 4));
    await proof.connect(nodeC).submitRun(a.id, RESULT, v(2, 4));
    assert.equal(await escrow(), USDG(80) + USDG(33.333333));
    await proof.connect(funder).cancel(b.id);
    assert.equal(await escrow(), USDG(33.333333));
    await wait(3 * DAY);
    await proof.refund(c.id);
    assert.equal(await escrow(), 0n);
  });

  // Known limitation from the December 2026 self-review (NOTES.md): there is no commit-reveal step.
  it("known limitation: a second node can copy the first run from its event and still gets paid", async function () {
    const { id } = await create({ amount: USDG(100), claims: 3 });
    const rc = await (await proof.connect(nodeA).submitRun(id, RESULT, v(1, 1, 2))).wait();
    const seen = rc.logs.map((l) => { try { return proof.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RunSubmitted").args;
    const before = await bal(nodeB);
    await proof.connect(nodeB).submitRun(id, seen.resultHash, seen.verdicts);
    assert.equal((await bal(nodeB)) - before, USDG(50));
  });
});
