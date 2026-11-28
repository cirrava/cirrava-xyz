// Local test chain only: a test CIRRAVA token (with a faucet) and a SafetyModule with a 2-minute cooldown, so the
// app's Stake tab can be tried end to end. Writes deployments/staking-local.json and refreshes app/deployment.js.
//   npx hardhat node                                                  (terminal 1)
//   npx hardhat run scripts/deploy.js --network localhost             (the protocol)
//   npx hardhat run scripts/deploy-staking-local.js --network localhost
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { writeAppConfig } = require("./app-config");

async function main() {
  if (network.config.chainId !== 31337 && network.name !== "localhost") throw new Error("local chain only");
  const [deployer] = await ethers.getSigners();
  const E = (x) => ethers.parseUnits(String(x), 18);
  const token = await (await ethers.getContractFactory("MockERC20")).deploy("CIRRAVA (test)", "CIRRAVA", 18, E(10_000));
  await token.waitForDeployment();
  const sm = await (await ethers.getContractFactory("SafetyModule")).deploy(token, deployer.address, deployer.address, 120, 24 * 3600, 3_000);
  await sm.waitForDeployment();
  // a first staker, so a reward stream can run
  await (await token.mint(deployer.address, E(1_000_000))).wait();
  await (await token.approve(sm, ethers.MaxUint256)).wait();
  await (await sm.deposit(E(100_000), deployer.address)).wait();
  await (await sm.notifyRewardAmount(E(5_000), 30 * 24 * 3600)).wait();
  const out = { chainId: 31337, safetyModule: await sm.getAddress(), stakeToken: await token.getAddress() };
  const dir = path.join(__dirname, "..", "deployments");
  fs.writeFileSync(path.join(dir, "staking-local.json"), JSON.stringify(out, null, 2) + "\n");
  writeAppConfig(JSON.parse(fs.readFileSync(path.join(dir, "localhost.json"), "utf8")));
  console.log(`SafetyModule ${out.safetyModule}  test CIRRAVA ${out.stakeToken}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
