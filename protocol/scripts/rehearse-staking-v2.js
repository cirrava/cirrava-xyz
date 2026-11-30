// Rehearses the whole move to SafetyModuleV2 on a throwaway in-process fork of Robinhood Chain: deploy, Safe seed, the
// two v1 stakers moving, the 13 Dec reward, and a freeze + slash. Nothing is sent to the live chain.
//   FORK=1 npx hardhat run scripts/rehearse-staking-v2.js
const assert = require("assert");
const path = require("path");
const os = require("os");
const { ethers, network } = require("hardhat");
const { time, impersonateAccount, setBalance, takeSnapshot } = require("@nomicfoundation/hardhat-network-helpers");
const batches = require("./safe-staking-v2");

const V1 = "0xd1e4D5E86738F1733D0093f87ef1c5ac0c4b56C0";
const A = "0x227E10d3bb0D3185825ed68bB84943ad714eCdcB";
const B = "0x6dE66e1689E772F689b69De6ebb167aDF19585bD";
const E = (n) => ethers.parseUnits(String(n), 18);
const F = (x) => Number(ethers.formatUnits(x, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 });
const H = 3600, DAY = 24 * H;
const at = (iso) => Date.parse(iso) / 1000;
const as = async (a) => { await impersonateAccount(a); await setBalance(a, E(10)); return ethers.getSigner(a); };

async function main() {
  if (network.name !== "hardhat" || process.env.FORK !== "1") throw new Error("run with FORK=1 and no --network");
  await network.provider.send("evm_setIntervalMining", [0]);
  await network.provider.send("hardhat_mine", ["0x1"]); // calls must run on a local block
  const addr = await require("./deploy-staking-v2").main();
  const d = require(path.join(os.tmpdir(), "staking-v2.json"));
  assert.equal(d.safetyModule, addr);
  const sm = await ethers.getContractAt("SafetyModuleV2", addr);
  const v1 = await ethers.getContractAt("SafetyModule", V1);
  const tok = await ethers.getContractAt("MockERC20", d.stakeToken);
  const safe = await as(d.rewardsDistributor);
  const tl = await ethers.getContractAt("CirravaTimelock", d.owner);
  const ops = (t) => tl.interface.decodeFunctionData("execute", t.data);
  const [, , stranger, recovery] = await ethers.getSigners();
  const send = async (signer, list) => { for (const t of list) await (await signer.sendTransaction({ to: t.to, data: t.data })).wait(); };
  const reverts = async (p, why) => { try { await p; } catch (e) {
      // hardhat can't always name the reason of a reverted require on a fork; the returned data has it
      const hex = JSON.stringify([e.data, e.error?.data, e.info]).match(/0x08c379a0[0-9a-f]*/);
      const text = e.message + (hex ? " " + ethers.AbiCoder.defaultAbiCoder().decode(["string"], "0x" + hex[0].slice(10))[0] : " data=" + JSON.stringify(e.data));
      assert(new RegExp(why).test(text), text);
      return;
    } assert.fail("did not revert: " + why); };

  // CIRRAVA the Safe does not hold yet comes from the burn address (impersonated on the fork only)
  const funds = async (to, n) => {
    const slotHolder = await as("0x000000000000000000000000000000000000dEaD");
    const dead = await tok.balanceOf(slotHolder.address);
    if (dead >= n) return tok.connect(slotHolder).transfer(to, n);
    throw new Error(`no fork funds (burn address has ${F(dead)})`);
  };
  const safeHas = await tok.balanceOf(safe.address);
  console.log(`\nSafe holds ${F(safeHas)} CIRRAVA on chain`);

  console.log("1. Safe seed");
  if (safeHas < E(10_000)) await funds(safe.address, E(10_000));
  await send(safe, batches.seed(d, "10000")[0].transactions);
  assert.equal(await sm.convertToAssets(await sm.balanceOf(safe.address)), E(10_000));
  assert.equal(await sm.cooldownStart(safe.address), 0n);

  console.log("2. stakers move");
  const a = await as(A), b = await as(B);
  const move = async (s) => {
    const sh = await v1.balanceOf(s.address);
    const before = await tok.balanceOf(s.address);
    await v1.connect(s).redeem(sh, s.address, s.address);
    const got = (await tok.balanceOf(s.address)) - before;
    await tok.connect(s).approve(addr, got);
    await sm.connect(s).deposit(got, s.address);
    console.log(`   ${s.address} moved ${F(got)}`);
  };
  await reverts(v1.connect(b).redeem.staticCall(1n, B, B), "ERC4626ExceededMaxRedeem|not withdrawable");
  const open = (x) => time.increaseTo(x);
  if ((await time.latest()) < at("2026-12-04T11:00:00Z")) await open(at("2026-12-04T11:00:00Z"));
  await v1.connect(a).startCooldown();
  await open(at("2026-12-06T04:00:00Z"));
  await move(b);
  await open(at("2026-12-11T12:00:00Z"));
  await move(a);
  assert.equal(await v1.totalSupply(), 0n);

  console.log("3. reward: 10M over 14 days on 13 Dec");
  await open(at("2026-12-13T00:00:00Z"));
  const bal = await tok.balanceOf(safe.address);
  if (bal < E(10_000_000)) await funds(safe.address, E(10_000_000) - bal);
  await send(safe, batches.reward(d, "10000000", 14)[0].transactions);
  const end = Number(await sm.periodFinish());
  assert.equal(end, (await time.latest()) + 14 * DAY);
  await tok.connect(safe).approve(addr, 1n);
  await reverts(sm.connect(safe).notifyRewardAmount(1n, 14 * DAY), "stream running");

  console.log("4. freeze + slash, executed on time");
  const snap = await takeSnapshot();
  await sm.connect(b).startCooldown();
  await time.increase(7 * DAY - 12 * H); // B's window opens in 12 hours
  const [q, x] = batches.slash(d, recovery.address, "rehearsal", ["500000", "500000"], 1);
  await send(safe, q.transactions);
  await time.increase(13 * H);
  assert.equal(await sm.canUnstake(B), false);
  await reverts(tl.connect(stranger).execute.staticCall(...ops(x.transactions[0])), "TimelockUnexpectedOperationState|custom error");
  await time.increase(36 * H);
  await send(stranger, x.transactions); // anyone may execute
  assert.equal(await tok.balanceOf(recovery.address), E(1_000_000));
  await time.increase(24 * H);
  assert.equal(await sm.canUnstake(B), true);
  await reverts(sm.connect(safe).freeze.staticCall(), "too soon");
  await snap.restore();

  console.log("5. stream ends, rewards are with the stakers");
  await time.increaseTo(end + 1);
  for (const w of [A, B, safe.address]) console.log(`   ${w} ${F(await sm.convertToAssets(await sm.balanceOf(w)))}`);
  assert.equal(await sm.totalAssets(), (await sm.held()));
  assert.equal(await sm.unvestedRewards(), 0n);
  const bal2 = await tok.balanceOf(safe.address);
  if (bal2 < E(7)) await funds(safe.address, E(7));
  await send(safe, batches.reward(d, "7", 14)[0].transactions);
  console.log("\nREHEARSAL OK");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
