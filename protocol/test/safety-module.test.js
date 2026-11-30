const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseUnits(String(n), 18); // CIRRAVA
const DAY = 24 * 3600;
const COOLDOWN = 7 * DAY;
const WINDOW = 2 * DAY;

async function deploy() {
  const [owner, distributor, alice, bob, mallory, recovery] = await ethers.getSigners();
  const Token = await ethers.getContractFactory("MockERC20");
  const cirrava = await Token.deploy("CIRRAVA (test)", "CIRRAVA", 18, 0);
  const sm = await (await ethers.getContractFactory("SafetyModule")).deploy(
    cirrava,
    owner.address,
    distributor.address,
    COOLDOWN,
    WINDOW,
    3_000
  );
  for (const s of [alice, bob, mallory, distributor]) {
    await cirrava.mint(s.address, E(1_000_000));
    await cirrava.connect(s).approve(sm, ethers.MaxUint256);
  }
  return { owner, distributor, alice, bob, mallory, recovery, cirrava, sm };
}

const redeemAll = async (sm, s) => sm.connect(s).redeem(await sm.balanceOf(s.address), s.address, s.address);
const exitAll = async (f, s) => {
  await f.sm.connect(s).startCooldown();
  await time.increase(COOLDOWN + 60);
  await redeemAll(f.sm, s);
};
const gained = async (f, s) => (await f.cirrava.balanceOf(s.address)) - E(1_000_000);

describe("SafetyModule (CIRRAVA staking, Earn vault first-loss layer)", () => {
  it("stakes into non-transferable shares, only for yourself", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    expect(await f.sm.balanceOf(f.alice.address)).to.be.gt(0n);
    expect(await f.sm.totalAssets()).to.equal(E(100));
    await expect(f.sm.connect(f.alice).transfer(f.bob.address, 1)).to.be.revertedWith("non-transferable");
    await expect(f.sm.connect(f.alice).deposit(E(1), f.bob.address)).to.be.revertedWith("self only");
    await expect(f.sm.connect(f.alice).mint(1000n, f.bob.address)).to.be.revertedWith("self only");
  });

  it("unstakes only inside the window after the cooldown", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await expect(redeemAll(f.sm, f.alice)).to.be.revertedWithCustomError(f.sm, "ERC4626ExceededMaxRedeem");
    await f.sm.connect(f.alice).startCooldown();
    await time.increase(COOLDOWN - 60);
    expect(await f.sm.maxWithdraw(f.alice.address)).to.equal(0n);
    await time.increase(120);
    expect(await f.sm.maxWithdraw(f.alice.address)).to.be.closeTo(E(100), 1n);
    await f.sm.connect(f.alice).withdraw(E(40), f.alice.address, f.alice.address); // partial, inside the window
    await time.increase(WINDOW + 60);
    expect(await f.sm.maxRedeem(f.alice.address)).to.equal(0n); // window closed
    await expect(f.sm.connect(f.alice).withdraw(E(1), f.alice.address, f.alice.address)).to.be.reverted;
  });

  it("restarts the cooldown when you stake more, and clears it after a full exit", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.alice).startCooldown();
    await time.increase(COOLDOWN + 60);
    await f.sm.connect(f.alice).deposit(E(1), f.alice.address);
    expect(await f.sm.cooldownStart(f.alice.address)).to.equal(0n);
    expect(await f.sm.canUnstake(f.alice.address)).to.equal(false);
    await exitAll(f, f.alice);
    expect(await f.sm.cooldownStart(f.alice.address)).to.equal(0n);
    expect(await f.cirrava.balanceOf(f.alice.address)).to.be.closeTo(E(1_000_000), 10n);
  });

  it("slashes every staker pro rata, including those in cooldown", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.bob).deposit(E(300), f.bob.address);
    await f.sm.connect(f.alice).startCooldown(); // cooling down does not escape a slash
    await expect(f.sm.slash(E(40), f.recovery.address, "bad debt NVDA/USDG"))
      .to.emit(f.sm, "Slashed")
      .withArgs(E(40), f.recovery.address, "bad debt NVDA/USDG");
    expect(await f.cirrava.balanceOf(f.recovery.address)).to.equal(E(40));
    expect(await f.sm.totalAssets()).to.equal(E(360));
    await time.increase(COOLDOWN + 60);
    await redeemAll(f.sm, f.alice);
    expect(-(await gained(f, f.alice))).to.be.closeTo(E(10), E(0.001)); // lost 10%
  });

  it("caps each slash, and only the owner can slash or change parameters", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await expect(f.sm.slash(E(31), f.recovery.address, "x")).to.be.revertedWith("exceeds slash cap"); // cap 30%
    await expect(f.sm.slash(E(1), ethers.ZeroAddress, "x")).to.be.revertedWith("zero recipient");
    for (const call of [
      f.sm.connect(f.mallory).slash(E(1), f.mallory.address, "x"),
      f.sm.connect(f.distributor).slash(E(1), f.distributor.address, "x"),
      f.sm.connect(f.mallory).setParams(0, WINDOW, 5_000),
      f.sm.connect(f.mallory).setRewardsDistributor(f.mallory.address),
    ]) {
      await expect(call).to.be.revertedWithCustomError(f.sm, "OwnableUnauthorizedAccount");
    }
    await expect(f.sm.setParams(COOLDOWN, WINDOW, 5_001)).to.be.revertedWith("slash cap");
    await expect(f.sm.setParams(31 * DAY, WINDOW, 3_000)).to.be.revertedWith("cooldown");
    await expect(f.sm.setParams(COOLDOWN, 3600, 3_000)).to.be.revertedWith("window");
  });

  it("vests CIRRAVA rewards into the stake linearly, pro rata to shares", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.bob).deposit(E(300), f.bob.address);
    await expect(f.sm.connect(f.distributor).notifyRewardAmount(E(1_000), 10 * DAY)).to.emit(f.sm, "RewardAdded");
    // nothing vested yet: the share price has not moved
    expect(await f.sm.totalAssets()).to.be.closeTo(E(400), E(0.01));
    expect(await f.sm.unvestedRewards()).to.be.closeTo(E(1_000), E(0.01));
    await time.increase(5 * DAY);
    expect(await f.sm.totalAssets()).to.be.closeTo(E(900), E(0.01)); // half vested
    await time.increase(5 * DAY + 60);
    expect(await f.sm.unvestedRewards()).to.equal(0n);
    await exitAll(f, f.alice);
    await exitAll(f, f.bob);
    expect(await gained(f, f.alice)).to.be.closeTo(E(250), E(0.01));
    expect(await gained(f, f.bob)).to.be.closeTo(E(750), E(0.01));
  });

  it("keeps rewards fair for late joiners", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.distributor).notifyRewardAmount(E(1_000), 10 * DAY);
    await time.increase(5 * DAY);
    await f.sm.connect(f.bob).deposit(E(600), f.bob.address); // joins halfway at the current share price
    await time.increase(5 * DAY + 60);
    await exitAll(f, f.alice);
    await exitAll(f, f.bob);
    // alice: 500 alone, then 1/2 of the second half (600 of 1200 assets)
    expect(await gained(f, f.alice)).to.be.closeTo(E(750), E(0.1));
    expect(await gained(f, f.bob)).to.be.closeTo(E(250), E(0.1));
  });

  it("does not let unvested rewards be withdrawn or slashed", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.alice).startCooldown();
    await f.sm.connect(f.distributor).notifyRewardAmount(E(10_000), 100 * DAY);
    await time.increase(COOLDOWN + 60); // ~7% of the stream vested
    const vested = E(10_000) * BigInt(COOLDOWN + 61) / BigInt(100 * DAY);
    // the slash cap is 30% of the stake, not of the unvested rewards held by the contract
    const cap = (await f.sm.totalAssets()) * 3_000n / 10_000n;
    await expect(f.sm.slash(cap + E(1), f.recovery.address, "x")).to.be.revertedWith("exceeds slash cap");
    await redeemAll(f.sm, f.alice);
    expect(await gained(f, f.alice)).to.be.closeTo(vested, E(1));
    expect(await f.cirrava.balanceOf(await f.sm.getAddress())).to.be.closeTo(E(10_000) - vested, E(1));
  });

  it("carries the unvested part of a stream into the next one", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await f.sm.connect(f.distributor).notifyRewardAmount(E(1_000), 10 * DAY);
    await time.increase(4 * DAY);
    await f.sm.connect(f.distributor).notifyRewardAmount(E(400), 10 * DAY); // 600 left + 400 new over 10 days
    expect(await f.sm.unvestedRewards()).to.be.closeTo(E(1_000), E(0.01));
    await time.increase(10 * DAY + 60);
    await exitAll(f, f.alice);
    expect(await gained(f, f.alice)).to.be.closeTo(E(1_400), E(0.01));
  });

  it("only the distributor adds rewards, within bounds, and only with stakers", async () => {
    const f = await loadFixture(deploy);
    await expect(f.sm.connect(f.distributor).notifyRewardAmount(E(1), 10 * DAY)).to.be.revertedWith("no stakers");
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await expect(f.sm.connect(f.mallory).notifyRewardAmount(E(1), 10 * DAY)).to.be.revertedWith("not distributor");
    await expect(f.sm.notifyRewardAmount(E(1), 10 * DAY)).to.be.revertedWith("not distributor"); // owner too
    await expect(f.sm.connect(f.distributor).notifyRewardAmount(E(1), 3600)).to.be.revertedWith("duration");
    await expect(f.sm.connect(f.distributor).notifyRewardAmount(E(1), 366 * DAY)).to.be.revertedWith("duration");
    await expect(f.sm.connect(f.distributor).notifyRewardAmount(0, 10 * DAY)).to.be.revertedWith("zero reward");
    await expect(f.sm.setRewardsDistributor(ethers.ZeroAddress)).to.be.revertedWith("zero distributor");
    await expect(f.sm.setRewardsDistributor(f.bob.address))
      .to.emit(f.sm, "RewardsDistributorSet")
      .withArgs(f.bob.address);
    await f.cirrava.connect(f.bob).approve(f.sm, ethers.MaxUint256);
    await f.sm.connect(f.bob).notifyRewardAmount(E(10), 10 * DAY);
  });

  it("resists the first-depositor inflation attack", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.mallory).deposit(1n, f.mallory.address);
    await f.cirrava.connect(f.mallory).transfer(await f.sm.getAddress(), E(10_000)); // donation
    await f.sm.connect(f.alice).deposit(E(1_000), f.alice.address);
    await exitAll(f, f.alice);
    // alice loses at most a rounding fraction, not her deposit
    expect(-(await gained(f, f.alice))).to.be.lt(E(15));
  });

  it("uses two-step ownership", async () => {
    const f = await loadFixture(deploy);
    await f.sm.transferOwnership(f.bob.address);
    expect(await f.sm.owner()).to.equal(f.owner.address);
    await f.sm.connect(f.bob).acceptOwnership();
    expect(await f.sm.owner()).to.equal(f.bob.address);
  });

  it("slashes through the 48h timelock; a staker who starts cooling down when it is queued cannot leave first", async () => {
    const f = await loadFixture(deploy);
    const [, safe] = await ethers.getSigners(); // stands in for the Cirrava Safe
    const tl = await (await ethers.getContractFactory("CirravaTimelock")).deploy(2 * DAY, [safe.address], [ethers.ZeroAddress], ethers.ZeroAddress);
    const sm = await (await ethers.getContractFactory("SafetyModule")).deploy(f.cirrava, tl, safe.address, COOLDOWN, WINDOW, 3_000);
    await f.cirrava.connect(f.alice).approve(sm, ethers.MaxUint256);
    await sm.connect(f.alice).deposit(E(100), f.alice.address);
    await expect(sm.slash(E(1), f.recovery.address, "x")).to.be.revertedWithCustomError(sm, "OwnableUnauthorizedAccount");
    const data = sm.interface.encodeFunctionData("slash", [E(30), f.recovery.address, "bad debt"]);
    const salt = ethers.id("slash-1");
    await tl.connect(safe).schedule(sm, 0, data, ethers.ZeroHash, salt, 2 * DAY);
    await sm.connect(f.alice).startCooldown(); // sees the queued slash and tries to leave
    await time.increase(2 * DAY + 1);
    expect(await sm.maxRedeem(f.alice.address)).to.equal(0n); // 7-day cooldown > 48h delay
    await tl.connect(f.mallory).execute(sm, 0, data, ethers.ZeroHash, salt); // anyone may execute after the delay
    expect(await f.cirrava.balanceOf(f.recovery.address)).to.equal(E(30));
    expect(await sm.totalAssets()).to.equal(E(70));
  });

  it("known limit: a staker already cooling down can leave during the 48h delay, and the others carry the slash", async () => {
    const f = await loadFixture(deploy);
    const [, safe] = await ethers.getSigners();
    const tl = await (await ethers.getContractFactory("CirravaTimelock")).deploy(2 * DAY, [safe.address], [ethers.ZeroAddress], ethers.ZeroAddress);
    const sm = await (await ethers.getContractFactory("SafetyModule")).deploy(f.cirrava, tl, safe.address, COOLDOWN, WINDOW, 3_000);
    for (const s of [f.alice, f.bob]) {
      await f.cirrava.connect(s).approve(sm, ethers.MaxUint256);
      await sm.connect(s).deposit(E(100), s.address);
    }
    await sm.connect(f.alice).startCooldown();
    await time.increase(COOLDOWN - DAY); // her window opens one day into the delay
    const data = sm.interface.encodeFunctionData("slash", [E(30), f.recovery.address, "bad debt"]);
    await tl.connect(safe).schedule(sm, 0, data, ethers.ZeroHash, ethers.id("slash-2"), 2 * DAY);
    await time.increase(DAY + 60);
    await redeemAll(sm, f.alice); // out before the slash, with everything
    expect(await f.cirrava.balanceOf(f.alice.address)).to.be.closeTo(E(1_000_000), 10n);
    await time.increase(DAY);
    await tl.execute(sm, 0, data, ethers.ZeroHash, ethers.id("slash-2"));
    expect(await sm.convertToAssets(await sm.balanceOf(f.bob.address))).to.be.closeTo(E(70), E(0.001)); // bob alone lost 30
  });

  it("known limit: staking a week before a payout and leaving right after still takes a full share", async () => {
    const f = await loadFixture(deploy);
    await f.sm.connect(f.alice).deposit(E(100), f.alice.address);
    await time.increase(6 * DAY);
    await f.sm.connect(f.bob).deposit(E(100), f.bob.address);
    await f.sm.connect(f.bob).startCooldown();
    await time.increase(COOLDOWN - DAY);
    await f.sm.connect(f.distributor).notifyRewardAmount(E(1_000), DAY);
    await time.increase(DAY + 60);
    await redeemAll(f.sm, f.bob);
    expect(await gained(f, f.bob)).to.be.closeTo(E(500), E(0.1));
  });
});
