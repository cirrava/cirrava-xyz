const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseUnits(String(n), 18);
const DAY = 24 * 3600, HOUR = 3600;
const COOLDOWN = 7 * DAY, WINDOW = 2 * DAY;
const START = E(100_000_000);

async function deploy() {
  const [eoa, safe, alice, bob, carol, mallory, recovery] = await ethers.getSigners();
  const cirrava = await (await ethers.getContractFactory("MockERC20")).deploy("CIRRAVA (test)", "CIRRAVA", 18, 0);
  const tl = await (await ethers.getContractFactory("CirravaTimelock")).deploy(2 * DAY, [safe.address], [ethers.ZeroAddress], ethers.ZeroAddress);
  const sm = await (await ethers.getContractFactory("SafetyModuleV2")).deploy(cirrava, tl, safe.address, safe.address, COOLDOWN, WINDOW, 3_000);
  const addr = await sm.getAddress();
  for (const s of [safe, alice, bob, carol, mallory]) {
    await cirrava.mint(s.address, START);
    await cirrava.connect(s).approve(sm, ethers.MaxUint256);
  }
  const queue = async (name, args, salt) => {
    const data = sm.interface.encodeFunctionData(name, args);
    const id = ethers.id(salt);
    await tl.connect(safe).schedule(addr, 0, data, ethers.ZeroHash, id, 2 * DAY);
    return () => tl.connect(mallory).execute(addr, 0, data, ethers.ZeroHash, id);
  };
  const owner = async (name, args) => { const run = await queue(name, args, name + Math.random()); await time.increase(2 * DAY); return run(); };
  const stake = (s, n) => sm.connect(s).deposit(E(n), s.address);
  const all = async (s) => sm.connect(s).redeem(await sm.balanceOf(s.address), s.address, s.address);
  const worth = async (s) => sm.convertToAssets(await sm.balanceOf(s.address));
  const gain = async (s) => (await cirrava.balanceOf(s.address)) - START;
  return { eoa, safe, alice, bob, carol, mallory, recovery, cirrava, tl, sm, addr, queue, owner, stake, all, worth, gain };
}

describe("SafetyModuleV2", () => {
  describe("staking", () => {
    it("is non-transferable, self-only, and refuses tiny or zero-share stakes", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await expect(f.sm.connect(f.alice).transfer(f.bob.address, 1)).to.be.revertedWith("non-transferable");
      await expect(f.sm.connect(f.alice).deposit(E(1), f.bob.address)).to.be.revertedWith("self only");
      await expect(f.sm.connect(f.bob).deposit(0, f.bob.address)).to.be.revertedWith("too small");
      await expect(f.sm.connect(f.alice).deposit(0, f.alice.address)).to.be.revertedWith("zero shares");
      await expect(f.sm.connect(f.bob).deposit(10n ** 12n - 1n, f.bob.address)).to.be.revertedWith("too small");
      await f.sm.connect(f.bob).deposit(10n ** 12n, f.bob.address);
      expect(await f.sm.balanceOf(f.bob.address)).to.equal(10n ** 15n);
    });

    it("opens the window after the cooldown, closes it, and restarts on a new stake or a new cooldown", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await expect(f.all(f.alice)).to.be.revertedWithCustomError(f.sm, "ERC4626ExceededMaxRedeem");
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN - 10);
      expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
      await time.increase(20);
      expect(await f.sm.maxWithdraw(f.alice.address)).to.be.closeTo(E(100), 1n);
      await f.sm.connect(f.alice).withdraw(E(40), f.alice.address, f.alice.address);
      await time.increase(WINDOW);
      expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + 10);
      await f.stake(f.alice, 1);
      expect(await f.sm.cooldownStart(f.alice.address)).to.equal(0n);
    });

    it("withdraw(maxWithdraw) always works and leaves no dust", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 33);
      await f.stake(f.bob, 67);
      await f.sm.connect(f.safe).notifyRewardAmount(E(7), 7 * DAY);
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + 1234);
      await f.sm.connect(f.alice).withdraw(await f.sm.maxWithdraw(f.alice.address), f.alice.address, f.alice.address);
      expect(await f.sm.balanceOf(f.alice.address)).to.equal(0n);
      expect(await f.sm.cooldownStart(f.alice.address)).to.equal(0n);
    });

    it("burns a leftover too small to count, so a 1-share holder can't keep a stream", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.sm.connect(f.safe).notifyRewardAmount(E(1_000), 14 * DAY);
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + 10);
      await f.sm.connect(f.alice).redeem((await f.sm.balanceOf(f.alice.address)) - 1n, f.alice.address, f.alice.address);
      expect(await f.sm.totalSupply()).to.equal(0n);
      expect(await f.sm.parkedRewards()).to.be.closeTo(E(500), E(0.1));
    });
  });

  describe("leaving ahead of a queued slash", () => {
    it("freeze with the queue: a staker whose window opens in the delay can't leave, is slashed, then gets a full window", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 2_500_000);
      await f.stake(f.carol, 1_000_000);
      await f.sm.connect(f.carol).startCooldown();
      await time.increase(COOLDOWN - 12 * HOUR);
      const run = await f.queue("slash", [E(1_050_000), f.recovery.address, "bad debt"], "s");
      await f.sm.connect(f.safe).freeze();
      await time.increase(12 * HOUR + 1);
      expect(await f.sm.canUnstake(f.carol.address)).to.equal(false);
      await time.increase(36 * HOUR);
      await expect(f.all(f.carol)).to.be.revertedWithCustomError(f.sm, "ERC4626ExceededMaxRedeem");
      await run();
      expect(await f.cirrava.balanceOf(f.recovery.address)).to.equal(E(1_050_000));
      await time.increase(DAY);
      const [, end] = await f.sm.windowOf(f.carol.address);
      expect(end).to.equal((await f.sm.frozenUntil()) + BigInt(WINDOW));
      await time.increaseTo(end);
      expect(await f.sm.canUnstake(f.carol.address)).to.equal(true);
    });

    it("a window that was open when the freeze started is given back in full", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + WINDOW - 60);
      await f.sm.connect(f.safe).freeze();
      await time.increase(3 * DAY + 1);
      await f.all(f.alice);
      expect(await f.gain(f.alice)).to.be.closeTo(0n, 10n);
    });

    it("does not reopen a window that had closed before the freeze, nor one after it", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + WINDOW + 10);
      await f.sm.connect(f.safe).freeze();
      await time.increase(3 * DAY + 10);
      expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
      await f.sm.connect(f.alice).startCooldown();
      const [open, end] = await f.sm.windowOf(f.alice.address);
      expect(end - open).to.equal(BigInt(WINDOW));
    });

    it("unfreeze outside a freeze is refused (it would reopen old windows)", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await expect(f.sm.connect(f.safe).unfreeze()).to.be.revertedWith("not frozen");
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + 60);
      await f.sm.connect(f.safe).freeze();
      await expect(f.sm.connect(f.mallory).unfreeze()).to.be.revertedWith("not allowed");
      await time.increase(3 * DAY + WINDOW + 60); // freeze over, given-back window over
      expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
      await expect(f.sm.connect(f.safe).unfreeze()).to.be.revertedWith("not frozen");
      expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
    });

    it("can be frozen at most 3 days in 7, also after an early unfreeze, and only by the guardian", async () => {
      const f = await loadFixture(deploy);
      for (const s of [f.eoa, f.alice]) await expect(f.sm.connect(s).freeze()).to.be.revertedWith("not guardian");
      await f.sm.connect(f.safe).freeze();
      await f.sm.connect(f.safe).unfreeze();
      await time.increase(7 * DAY - 60);
      await expect(f.sm.connect(f.safe).freeze()).to.be.revertedWith("too soon");
      await time.increase(60);
      await f.sm.connect(f.safe).freeze();
    });

    it("with a freeze every week, every staker still gets a full window (worst case, every start hour)", async () => {
      const f = await loadFixture(deploy);
      await f.owner("setParams", [COOLDOWN, 4 * DAY, 3_000]); // the widest window allowed
      await f.stake(f.alice, 100);
      const t0 = (await time.latest()) + 100;
      for (let h = 0; h < 7 * 24; h += 5) {
        const snap = await ethers.provider.send("evm_snapshot", []);
        await time.increaseTo(t0 + h * HOUR);
        await f.sm.connect(f.alice).startCooldown();
        let openHours = 0, t = t0 + 7 * DAY;
        while (t < t0 + h * HOUR + COOLDOWN + 12 * DAY) {
          await time.increaseTo(t);
          await f.sm.connect(f.safe).freeze();
          for (let k = 1; k <= 13; k++) { await time.increaseTo(t + k * 12 * HOUR); if (await f.sm.canUnstake(f.alice.address)) openHours += 12; }
          t += 7 * DAY;
        }
        expect(openHours, `start hour ${h}`).to.be.gte(84);
        await ethers.provider.send("evm_revert", [snap]);
      }
    });

    it("a slash queued at the cap still runs if someone leaves first (no freeze), at what is left", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 3_500_000);
      await f.stake(f.carol, 1_000_000);
      await f.sm.connect(f.carol).startCooldown();
      await time.increase(COOLDOWN - 12 * HOUR);
      const run = await f.queue("slash", [E(1_350_000), f.recovery.address, "x"], "n1");
      await time.increase(13 * HOUR);
      await f.all(f.carol);
      await time.increase(36 * HOUR);
      await run();
      expect(await f.cirrava.balanceOf(f.recovery.address)).to.equal(E(1_050_000)); // 30% of 3.5M
    });

    it("known limit: a window already open before the freeze can be used first", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.stake(f.carol, 100);
      await f.sm.connect(f.carol).startCooldown();
      await time.increase(COOLDOWN + 60);
      await f.all(f.carol);
      await f.sm.connect(f.safe).freeze();
      expect(await f.gain(f.carol)).to.be.closeTo(0n, 10n);
    });
  });

  it("known limit: a re-arming staker can leave ahead of a slash 22% of the time (44% without the freeze)", async () => {
    const f = await loadFixture(deploy);
    await f.stake(f.alice, 100);
    await f.sm.connect(f.alice).startCooldown();
    const s0 = await time.latest();
    let out = 0, outNoFreeze = 0;
    for (let q = 1; q <= 216; q++) {
      const into = q * 3600; // hours since the last re-arm
      if (into >= COOLDOWN && into <= COOLDOWN + WINDOW) out++; // open when the freeze lands
      if (into + 2 * DAY >= COOLDOWN && into <= COOLDOWN + WINDOW) outNoFreeze++;
    }
    await time.increaseTo(s0 + COOLDOWN + 3600);
    expect(await f.sm.canUnstake(f.alice.address)).to.equal(true);
    expect(out / 216).to.be.closeTo(0.22, 0.01);
    expect(outNoFreeze / 216).to.be.closeTo(0.45, 0.01);
  });

  describe("everyone leaves mid-stream", () => {
    it("parks the rest, restarts the price, and streams it again with the next reward", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 2_500_000);
      await f.stake(f.bob, 1_000_000);
      for (const s of [f.alice, f.bob]) await f.sm.connect(s).startCooldown();
      await time.increase(COOLDOWN);
      await f.sm.connect(f.safe).notifyRewardAmount(E(10_000_000), 14 * DAY);
      await time.increase(DAY);
      for (const s of [f.alice, f.bob]) await f.all(s);
      expect(await f.sm.totalSupply()).to.equal(0n);
      expect(await f.sm.totalAssets()).to.equal(0n);
      expect(await f.sm.parkedRewards()).to.be.closeTo(E(10_000_000) * 13n / 14n, E(1_000));
      await time.increase(20 * DAY);
      expect(await f.sm.totalAssets()).to.equal(0n);
      await f.stake(f.carol, 4_000); // the stake that was lost in v1
      expect(await f.worth(f.carol)).to.be.closeTo(E(4_000), 10n);
      const parked = await f.sm.parkedRewards();
      await f.sm.connect(f.safe).notifyRewardAmount(E(1_000_000), 14 * DAY);
      await time.increase(14 * DAY + 1);
      expect(await f.worth(f.carol)).to.be.closeTo(E(4_000) + E(1_000_000) + parked, E(0.001));
    });

    it("lets only the distributor sweep, and only with no shares", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.sm.connect(f.safe).notifyRewardAmount(E(1_400), 14 * DAY);
      await expect(f.sm.connect(f.safe).sweep()).to.be.revertedWith("stakers");
      await f.sm.connect(f.alice).startCooldown();
      await time.increase(COOLDOWN + 10);
      await f.all(f.alice);
      await expect(f.sm.connect(f.mallory).sweep()).to.be.revertedWith("not distributor");
      await f.sm.connect(f.safe).sweep();
      expect(await f.cirrava.balanceOf(f.addr)).to.equal(0n);
      expect(await f.sm.held()).to.equal(0n);
      expect((await f.gain(f.safe)) + (await f.gain(f.alice))).to.equal(0n);
      await f.stake(f.bob, 5);
      expect(await f.worth(f.bob)).to.equal(E(5));
    });

    it("ignores tokens sent directly: no price change, no way to block stakes", async () => {
      const f = await loadFixture(deploy);
      await f.cirrava.connect(f.mallory).transfer(f.addr, E(1_000_000)); // onto an empty module
      await f.stake(f.alice, 1);
      expect(await f.worth(f.alice)).to.equal(E(1));
      await f.cirrava.connect(f.mallory).transfer(f.addr, E(1_000_000));
      expect(await f.worth(f.alice)).to.equal(E(1));
      await f.stake(f.bob, 1);
      expect(await f.worth(f.bob)).to.equal(E(1));
    });
  });

  describe("rewards", () => {
    it("a stake made a week before a payout takes about 1/14th, not a full share", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 3_500_000);
      await time.increase(6 * DAY);
      await f.stake(f.mallory, 3_500_000);
      await f.sm.connect(f.mallory).startCooldown();
      await time.increase(COOLDOWN);
      await f.sm.connect(f.safe).notifyRewardAmount(E(10_000_000), 14 * DAY);
      await time.increase(WINDOW - 60);
      await f.all(f.mallory);
      expect(await f.gain(f.mallory)).to.be.lt(E(720_000));
    });

    it("one stream at a time, 7 days to 365, by the distributor only", async () => {
      const f = await loadFixture(deploy);
      await expect(f.sm.connect(f.safe).notifyRewardAmount(E(1), 14 * DAY)).to.be.revertedWith("no stakers");
      await f.stake(f.alice, 100);
      const n = (s, r, d) => f.sm.connect(s).notifyRewardAmount(r, d);
      await expect(n(f.mallory, 1, 14 * DAY)).to.be.revertedWith("not distributor");
      await expect(n(f.safe, E(1), DAY)).to.be.revertedWith("duration");
      await expect(n(f.safe, E(1), 366 * DAY)).to.be.revertedWith("duration");
      await expect(n(f.safe, 0, 14 * DAY)).to.be.revertedWith("zero reward");
      await n(f.safe, E(1_400), 14 * DAY);
      await time.increase(7 * DAY);
      await expect(n(f.safe, 1, 365 * DAY)).to.be.revertedWith("stream running");
      expect(await f.worth(f.alice)).to.be.closeTo(E(800), E(0.1));
      await time.increase(7 * DAY);
      await n(f.safe, E(1_400), 14 * DAY);
    });

    it("pays pro rata and never slashes or pays out unvested rewards", async () => {
      const f = await loadFixture(deploy);
      await f.stake(f.alice, 100);
      await f.stake(f.bob, 300);
      await f.sm.connect(f.safe).notifyRewardAmount(E(1_000), 14 * DAY);
      expect(await f.sm.totalAssets()).to.be.closeTo(E(400), E(0.01));
      await f.owner("slash", [ethers.MaxUint256, f.recovery.address, "x"]);
      expect(await f.cirrava.balanceOf(f.recovery.address)).to.be.lt(E(170)); // 30% of stake + ~2 days vested
      await time.increase(14 * DAY);
      const a = await f.worth(f.alice), b = await f.worth(f.bob);
      expect(b).to.be.closeTo(a * 3n, E(0.001));
    });
  });

  describe("owner", () => {
    it("bounds parameters, and only the timelock changes anything", async () => {
      const f = await loadFixture(deploy);
      await expect(f.owner("setParams", [0, WINDOW, 3_000])).to.be.reverted;
      await expect(f.owner("setParams", [3 * DAY - 1, WINDOW, 3_000])).to.be.reverted;
      await expect(f.owner("setParams", [COOLDOWN, 4 * DAY + 1, 3_000])).to.be.reverted;
      await expect(f.owner("setParams", [COOLDOWN, WINDOW, 5_001])).to.be.reverted;
      await f.owner("setParams", [3 * DAY, 4 * DAY, 5_000]);
      for (const s of [f.eoa, f.safe, f.mallory]) {
        for (const [n, a] of [["slash", [1, f.recovery.address, ""]], ["setParams", [COOLDOWN, WINDOW, 0]], ["setGuardian", [s.address]], ["setRewardsDistributor", [s.address]], ["transferOwnership", [s.address]]]) {
          await expect(f.sm.connect(s)[n](...a)).to.be.revertedWithCustomError(f.sm, "OwnableUnauthorizedAccount");
        }
      }
      await expect(f.owner("slash", [1, f.recovery.address, "empty"])).to.be.reverted;
      await f.owner("setGuardian", [f.bob.address]);
      await f.sm.connect(f.bob).freeze();
    });
  });

  describe("random actions", () => {
    const total = {};
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      it(`keeps the books (seed ${seed})`, async function () {
        this.timeout(240_000);
        const f = await deploy();
        let z = seed * 0x9e3779b9;
        const rnd = (n) => { z = (z + 0x6d2b79f5) | 0; let t = Math.imul(z ^ (z >>> 15), 1 | z); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
        const who = [f.alice, f.bob, f.carol, f.mallory];
        const acts = ["stake", "stake", "cool", "cool", "cool", "leave", "leave", "part", "everyone", "notify", "notify", "freeze", "unfreeze", "slash", "donate", "sweep", "wait"];
        for (let i = 0; i < 260; i++) {
          const s = who[rnd(4)];
          const a = acts[rnd(acts.length)];
          try {
            if (a === "stake") await f.sm.connect(s).deposit(BigInt(1 + rnd(1e9)) * 10n ** BigInt(4 + rnd(13)), s.address);
            if (a === "cool") await f.sm.connect(s).startCooldown();
            if (a === "leave" || a === "part") {
              const [open] = await f.sm.windowOf(s.address);
              const at = Math.max(Number(open), Number(await f.sm.frozenUntil())) + rnd(WINDOW);
              if (open > 0n && at > (await time.latest())) await time.increaseTo(at);
              const sh = await f.sm.maxRedeem(s.address);
              if (sh === 0n) continue;
              if (a === "part") await f.sm.connect(s).redeem(rnd(3) ? sh * BigInt(1 + rnd(99)) / 100n : sh - 1n, s.address, s.address);
              else if (rnd(2)) await f.sm.connect(s).withdraw(await f.sm.maxWithdraw(s.address), s.address, s.address);
              else await f.sm.connect(s).redeem(sh, s.address, s.address);
            }
            if (a === "everyone") {
              if (rnd(3)) continue;
              const live = [];
              for (const w of who) if (await f.sm.balanceOf(w.address) > 0n) { await f.sm.connect(w).startCooldown(); live.push(w); }
              await time.increase(COOLDOWN + 3 * DAY + 600);
              if (rnd(2) && live.length) await f.sm.connect(f.safe).notifyRewardAmount(E(1 + rnd(1_000)), 14 * DAY).catch(() => {});
              for (const w of live) if (await f.sm.canUnstake(w.address)) await f.all(w);
              if (rnd(2) && (await f.sm.totalSupply()) === 0n && (await f.cirrava.balanceOf(f.addr)) > 0n) { await f.sm.connect(f.safe).sweep(); total.sweep = (total.sweep || 0) + 1; }
            }
            if (a === "notify") await f.sm.connect(f.safe).notifyRewardAmount(rnd(4) ? E(1 + rnd(100_000)) : BigInt(rnd(50)), (7 + rnd(20)) * DAY);
            if (a === "freeze") await f.sm.connect(f.safe).freeze();
            if (a === "unfreeze") await f.sm.connect(f.safe).unfreeze();
            if (a === "slash") await f.owner("slash", [rnd(2) ? ethers.MaxUint256 : E(rnd(1_000)), f.recovery.address, "r"]);
            if (a === "donate") await f.cirrava.connect(f.mallory).transfer(f.addr, BigInt(rnd(1e9)) * 10n ** 9n);
            if (a === "sweep") await f.sm.connect(f.safe).sweep();
            if (a === "wait") await time.increase(1 + rnd(2 * DAY));
            total[a] = (total[a] || 0) + 1;
          } catch (e) {
            if (/panic|overflow|underflow/i.test(e.message) || !/revert/i.test(e.message)) throw e;
          }
          const at = { blockTag: await ethers.provider.getBlockNumber() }; // one block for every read
          const [held, bal, ta, un, pk, ts] = await Promise.all([f.sm.held(at), f.cirrava.balanceOf(f.addr, at), f.sm.totalAssets(at), f.sm.unvestedRewards(at), f.sm.parkedRewards(at), f.sm.totalSupply(at)]);
          expect(bal, "holds what it accounts for").to.be.gte(held);
          expect(ta + un + pk, "held splits exactly").to.equal(held);
          if (ts === 0n) {
            expect(ta, "no shares, no assets").to.equal(0n);
            expect(un, "no shares, no stream").to.equal(0n);
            if (pk > 0n) total.parked = (total.parked || 0) + 1;
          } else expect(ts, "supply is never tiny").to.be.gte(10n ** 15n);
          let sum = 0n;
          for (const w of who) { const b = await f.sm.balanceOf(w.address, at); sum += await f.sm.convertToAssets(b, at); expect(b === 0n || b >= 10n ** 15n, "no dust holder").to.equal(true); }
          expect(sum, "shares never promise more than the stake").to.be.lte(ta);
        }
        // at the end everyone can leave and the Safe can take back the rest
        await time.increase(8 * DAY);
        for (const w of who) if (await f.sm.balanceOf(w.address) > 0n) await f.sm.connect(w).startCooldown();
        await time.increase(COOLDOWN + 60);
        for (const w of who) if (await f.sm.balanceOf(w.address) > 0n) await f.all(w);
        expect(await f.sm.totalSupply()).to.equal(0n);
        if (await f.cirrava.balanceOf(f.addr) > 0n) { await f.sm.connect(f.safe).sweep(); total.sweep = (total.sweep || 0) + 1; }
        expect(await f.cirrava.balanceOf(f.addr)).to.equal(0n);
      });
    }
    it("the random runs did exercise every action", () => {
      for (const a of ["stake", "cool", "leave", "part", "everyone", "notify", "freeze", "unfreeze", "slash", "donate", "sweep", "parked"]) expect(total[a] || 0, `${a} ${JSON.stringify(total)}`).to.be.gte(3);
    });
  });
});
