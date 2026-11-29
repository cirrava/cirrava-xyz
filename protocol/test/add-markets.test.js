const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const M = require("../scripts/lib/markets");

const E = (n) => ethers.parseUnits(String(n), 18);
const U = (n) => ethers.parseUnits(String(n), 6);
const DAY = 24 * 3600;

// A vault owned by a 48h timelock, as on mainnet; `safe` stands in for the multisig, `deployer` is any wallet.
async function deploy() {
  const [deployer, safe, stranger, lender] = await ethers.getSigners();
  const tl = await (await ethers.getContractFactory("CirravaTimelock")).deploy(M.DELAY, [safe.address], [ethers.ZeroAddress], ethers.ZeroAddress);
  const gov = { timelock: await tl.getAddress(), safe: safe.address };
  const Token = await ethers.getContractFactory("MockERC20"), Agg = await ethers.getContractFactory("MockAggregator"), Oracle = await ethers.getContractFactory("StockOracle");
  const usdg = await Token.deploy("USDG", "USDG", 6, 0);
  const now = await time.latest();
  const feed = async (px) => { const f = await Agg.deploy(8, "X / USD", deployer.address); await f.push(ethers.parseUnits(String(px), 8), now); return f; };
  const usdgFeed = await feed(1);
  const calendar = await (await ethers.getContractFactory("MarketCalendar")).deploy(gov.timelock);
  const usdgOracle = await Oracle.deploy(gov.timelock, usdgFeed, ethers.ZeroAddress, 400 * DAY, 400 * DAY, ethers.ZeroAddress);
  const irm = await (await ethers.getContractFactory("InterestRateModel")).deploy(E(0.02), E(0.08), E(1), E(0.8));
  const vault = await (await ethers.getContractFactory("EarnVault")).deploy(usdg, gov.timelock);
  const dep = { calendar: await calendar.getAddress(), irm: await irm.getAddress(), vault: await vault.getAddress(), usdg: { address: await usdg.getAddress(), oracle: await usdgOracle.getAddress() } };
  const list = [];
  for (const [symbol, px, ltv, lt, cap] of [["META", 630, 0.55, 0.6, 5000], ["AMD", 420, 0.45, 0.5, 5000]]) {
    const token = await Token.deploy(symbol, symbol, 18, 0);
    const m = { symbol, token: await token.getAddress(), feed: await (await feed(px)).getAddress(), ltv, lt, bonus: 0.075, cap };
    const o = await Oracle.deploy(...M.oracleArgs(m, dep, gov));
    const k = await (await ethers.getContractFactory("LendingMarket")).deploy(M.marketConfig(m, await o.getAddress(), dep, gov));
    list.push({ ...m, oracle: o, c: k, market: await k.getAddress() });
  }
  return { deployer, safe, stranger, lender, tl, gov, usdg, vault, dep, list, batch: M.addBatch(list, dep.vault, safe.address) };
}

describe("Adding markets through the 48h timelock", () => {
  it("gives the deployer no role, and leaves the market outside the vault until the batch runs", async () => {
    const f = await loadFixture(deploy);
    for (const m of f.list) {
      expect(await m.c.owner()).to.equal(f.gov.timelock);
      expect(await m.oracle.owner()).to.equal(f.gov.timelock);
      expect(await m.c.treasury()).to.equal(f.safe.address);
      expect(await f.vault.isMarket(m.market)).to.equal(false);
      await expect(m.c.connect(f.deployer).pause()).to.be.revertedWith("not pauser");
    }
    await expect(f.vault.connect(f.deployer).addMarket(f.list[0].market, 1)).to.be.revertedWithCustomError(f.vault, "OwnableUnauthorizedAccount");
    await expect(f.vault.connect(f.safe).addMarket(f.list[0].market, 1)).to.be.revertedWithCustomError(f.vault, "OwnableUnauthorizedAccount");
  });

  it("runs only 48 hours after the Safe schedules it, then sets caps and the Safe as pauser", async () => {
    const f = await loadFixture(deploy);
    const schedule = { to: f.gov.timelock, data: M.scheduleData(f.batch) }, execute = { to: f.gov.timelock, data: M.executeData(f.batch) };
    await expect(f.stranger.sendTransaction(schedule)).to.be.reverted; // only the Safe proposes
    await f.safe.sendTransaction(schedule);
    expect(await f.tl.isOperationPending(M.operationId(f.batch))).to.equal(true);
    await time.increase(M.DELAY - 60);
    await expect(f.stranger.sendTransaction(execute)).to.be.reverted;
    await time.increase(61);
    await f.stranger.sendTransaction(execute); // anyone, after the delay
    expect(await f.tl.isOperationDone(M.operationId(f.batch))).to.equal(true);
    for (const m of f.list) {
      expect(await f.vault.isMarket(m.market)).to.equal(true);
      expect(await f.vault.cap(m.market)).to.equal(U(m.cap));
      expect(await m.c.pauser()).to.equal(f.safe.address);
      await m.c.connect(f.safe).pause();
      expect(await m.c.paused()).to.equal(true);
    }
    await expect(f.stranger.sendTransaction(execute)).to.be.reverted; // once only
  });

  it("lets the Safe cancel while it waits", async () => {
    const f = await loadFixture(deploy);
    await f.safe.sendTransaction({ to: f.gov.timelock, data: M.scheduleData(f.batch) });
    await f.tl.connect(f.safe).cancel(M.operationId(f.batch));
    await time.increase(M.DELAY + 1);
    await expect(f.stranger.sendTransaction({ to: f.gov.timelock, data: M.executeData(f.batch) })).to.be.reverted;
    expect(await f.vault.isMarket(f.list[0].market)).to.equal(false);
  });

  it("deploys with the risk parameters that were asked for", async () => {
    const f = await loadFixture(deploy);
    for (const m of f.list) {
      expect(await m.c.ltv()).to.equal(E(m.ltv));
      expect(await m.c.liquidationThreshold()).to.equal(E(m.lt));
      expect(await m.c.liquidationBonus()).to.equal(E(0.075));
      expect(await m.oracle.token()).to.equal(m.token);
    }
  });
});
