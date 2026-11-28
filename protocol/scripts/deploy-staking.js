// Deploys the $CIRRAVA Safety Module (staking, first-loss layer for the Earn vault) on Robinhood Chain.
//
//   owner              = CirravaTimelock (48h): every slash and parameter change waits 48 hours, in public
//   rewardsDistributor = Cirrava Safe (2 of 3): adds CIRRAVA rewards (from Pons creator fees), nothing else
//   cooldown 7 days, unstake window 2 days, max 30% per slash
//
// The deployer only pays gas; it gets no role. Nothing needs to be handed over afterwards.
//
//   Checks (read-only, no key):   npx hardhat run scripts/deploy-staking.js --network robinhood
//   Real (costs gas, final):      bash scripts/run-deploy-staking.sh deploy
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");

const CIRRAVA = "0x0267939aCc8C236e0eB2bd425c026c9180e7446A";
const DAY = 24 * 3600;
const PARAMS = { cooldown: 7 * DAY, window: 2 * DAY, maxSlashBps: 3_000 };
const DIR = path.join(__dirname, "..", "deployments");
const OUT = path.join(DIR, "staking.json");

async function main() {
  if (network.name !== "robinhood") throw new Error("Run with --network robinhood");
  if (fs.existsSync(OUT)) return console.log(`deployments/staking.json exists (${require(OUT).safetyModule}). Nothing to do.`);
  const gov = require(path.join(DIR, "governance.json"));
  const p = ethers.provider;
  const [signer] = await ethers.getSigners();
  const confirm = process.env.CONFIRM_MAINNET === "yes";
  if (confirm && !signer) throw new Error("No signer. Run: bash scripts/run-deploy-staking.sh deploy");
  const from = signer ? signer.address : gov.owners[2];

  // 1. on-chain checks before anything is sent
  const tok = new ethers.Contract(CIRRAVA, ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"], p);
  const [sym, dec, supply] = await Promise.all([tok.symbol(), tok.decimals(), tok.totalSupply()]);
  if (sym !== "CIRRAVA" || Number(dec) !== 18) throw new Error(`token ${CIRRAVA} is ${sym}/${dec}`);
  const tl = await ethers.getContractAt("CirravaTimelock", gov.timelock);
  const delay = await tl.getMinDelay();
  const PROPOSER = await tl.PROPOSER_ROLE();
  if (delay !== BigInt(gov.delay) || !(await tl.hasRole(PROPOSER, gov.safe))) throw new Error(`timelock ${gov.timelock}: delay ${delay}, Safe proposer?`);
  const safe = new ethers.Contract(gov.safe, ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"], p);
  const [th, owners] = await Promise.all([safe.getThreshold(), safe.getOwners()]);
  if (Number(th) < 2) throw new Error(`Safe threshold ${th}`);
  console.log(`${confirm ? "MAINNET DEPLOY" : "CHECKS ONLY (read-only)"}: SafetyModule`);
  console.log(`  stake + reward token  ${sym} ${CIRRAVA} (supply ${ethers.formatUnits(supply, 18)})`);
  console.log(`  owner                 CirravaTimelock ${gov.timelock} (delay ${Number(delay) / 3600}h)`);
  console.log(`  rewards distributor   Cirrava Safe ${gov.safe} (${th} of ${owners.length})`);
  console.log(`  cooldown ${PARAMS.cooldown / DAY}d, unstake window ${PARAMS.window / DAY}d, max slash ${PARAMS.maxSlashBps / 100}%`);

  const F = await ethers.getContractFactory("SafetyModule", signer);
  const args = [CIRRAVA, gov.timelock, gov.safe, PARAMS.cooldown, PARAMS.window, PARAMS.maxSlashBps];
  const gas = await p.estimateGas({ ...(await F.getDeployTransaction(...args)), from });
  const fee = await p.getFeeData();
  const price = fee.gasPrice ?? fee.maxFeePerGas;
  const bal = await p.getBalance(from);
  const need = (gas * 13n) / 10n * price * 2n;
  console.log(`  deployer ${from} (${ethers.formatEther(bal)} ETH)`);
  console.log(`  estimate ${gas} gas = ${ethers.formatEther(gas * price)} ETH at ${ethers.formatUnits(price, "gwei")} gwei`);
  if (!confirm) return console.log("\nChecks passed. Nothing sent.");
  if (bal < need) throw new Error(`Deployer has ${ethers.formatEther(bal)} ETH; needs ~${ethers.formatEther(need)}. Nothing was sent.`);

  // 2. deploy
  const sm = await F.deploy(...args, { maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n });
  await sm.waitForDeployment();
  const rcpt = await sm.deploymentTransaction().wait();
  const addr = await sm.getAddress();
  console.log(`  SafetyModule ${addr}  tx ${rcpt.hash}  gas ${rcpt.gasUsed}`);

  // 3. read back
  const got = {
    asset: await sm.asset(), owner: await sm.owner(), distributor: await sm.rewardsDistributor(),
    cooldown: Number(await sm.cooldownPeriod()), window: Number(await sm.unstakeWindow()), maxSlashBps: Number(await sm.maxSlashBps()),
  };
  const ok = got.asset === CIRRAVA && got.owner === gov.timelock && got.distributor === gov.safe &&
    got.cooldown === PARAMS.cooldown && got.window === PARAMS.window && got.maxSlashBps === PARAMS.maxSlashBps;
  console.log(ok ? "  read back: ok" : `  READ BACK MISMATCH ${JSON.stringify(got)}`);

  fs.writeFileSync(OUT, JSON.stringify({
    network: "robinhood", chainId: 4663, safetyModule: addr, stakeToken: CIRRAVA, rewardToken: CIRRAVA,
    owner: gov.timelock, rewardsDistributor: gov.safe, ...PARAMS,
    deployer: signer.address, tx: rcpt.hash, block: rcpt.blockNumber, deployedAt: new Date().toISOString(),
  }, null, 2) + "\n");
  console.log("  wrote deployments/staking.json");
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
