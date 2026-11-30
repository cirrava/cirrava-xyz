// Deploys SafetyModuleV2 ($CIRRAVA staking) on Robinhood Chain: this exact source, nothing else.
//
//   owner                            = CirravaTimelock (48h)
//   guardian and rewards distributor = Cirrava Safe (2 of 3)
//   cooldown 7 days, unstake window 2 days, max 30% per slash
//
// The deployer only pays gas; it gets no role. Nothing needs to be handed over afterwards.
//
//   Checks (read-only, no key):   npx hardhat run scripts/deploy-staking-v2.js --network robinhood
//   Real (costs gas, final):      bash scripts/run-deploy-staking-v2.sh deploy
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ethers, network, artifacts } = require("hardhat");

const CIRRAVA = "0x0267939aCc8C236e0eB2bd425c026c9180e7446A";
const DAY = 24 * 3600;
const PARAMS = { cooldown: 7 * DAY, window: 2 * DAY, maxSlashBps: 3_000 };
const COMMIT = "3317c09e7d1362f9613d4b7254d44b791a81c639";
// SafetyModuleV2.sol at that commit (LF), and the creation code it compiles to with hardhat.config.js
const SOURCE_SHA256 = "f081fe6a12e4517364513788321669d3e314f3c87832dcd5edd7cb10bedc3a8d";
const CREATION_KECCAK = "0x4674419096fba388aa45fc485de698a26079505abe04b7da1bf9570336df37fd";
const DIR = path.join(__dirname, "..", "deployments");
const REHEARSAL = network.name === "hardhat" && process.env.FORK === "1"; // a throwaway fork in this process
const OUT = path.join(REHEARSAL ? require("os").tmpdir() : DIR, "staking-v2.json");

// the deployed code must equal the compiled code everywhere except the immutables
function sameCode(artifact, refs, code) {
  let a = artifact.deployedBytecode, b = code;
  if (a.length !== b.length) return false;
  for (const list of Object.values(refs)) {
    for (const { start, length } of list) {
      const i = 2 + start * 2, n = length * 2;
      a = a.slice(0, i) + "0".repeat(n) + a.slice(i + n);
      b = b.slice(0, i) + "0".repeat(n) + b.slice(i + n);
    }
  }
  return a.toLowerCase() === b.toLowerCase();
}

async function main() {
  if (network.name !== "robinhood" && !REHEARSAL) throw new Error("Run with --network robinhood");
  if (!REHEARSAL && fs.existsSync(OUT)) {
    console.log(`deployments/staking-v2.json exists (${require(OUT).safetyModule}). Nothing to do.`);
    return null;
  }
  const gov = require(path.join(DIR, "governance.json"));
  const p = ethers.provider;
  const [signer] = await ethers.getSigners();
  const confirm = REHEARSAL || process.env.CONFIRM_MAINNET === "yes";
  if (confirm && !signer) throw new Error("No signer. Run: bash scripts/run-deploy-staking-v2.sh deploy");
  const from = signer ? signer.address : gov.owners[2];

  // 1. the code is the reviewed source
  const src = fs.readFileSync(path.join(__dirname, "..", "contracts", "SafetyModuleV2.sol"));
  const sha = crypto.createHash("sha256").update(src).digest("hex");
  if (sha !== SOURCE_SHA256) throw new Error(`SafetyModuleV2.sol is not the file at ${COMMIT.slice(0, 7)} (sha256 ${sha})`);
  const artifact = await artifacts.readArtifact("SafetyModuleV2");
  const creation = ethers.keccak256(artifact.bytecode);
  if (creation !== CREATION_KECCAK) throw new Error(`compiled code differs (keccak ${creation})`);
  const info = await artifacts.getBuildInfo("contracts/SafetyModuleV2.sol:SafetyModuleV2");
  const refs = info.output.contracts["contracts/SafetyModuleV2.sol"].SafetyModuleV2.evm.deployedBytecode.immutableReferences;

  // 2. on-chain checks before anything is sent
  const chainId = Number((await p.getNetwork()).chainId);
  if (chainId !== 4663) throw new Error(`chain ${chainId}`);
  const tok = new ethers.Contract(CIRRAVA, ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"], p);
  const [sym, dec, supply] = await Promise.all([tok.symbol(), tok.decimals(), tok.totalSupply()]);
  if (sym !== "CIRRAVA" || Number(dec) !== 18) throw new Error(`token ${CIRRAVA} is ${sym}/${dec}`);
  const tl = await ethers.getContractAt("CirravaTimelock", gov.timelock);
  const delay = await tl.getMinDelay();
  if (delay !== BigInt(gov.delay) || !(await tl.hasRole(await tl.PROPOSER_ROLE(), gov.safe))) throw new Error(`timelock ${gov.timelock}: delay ${delay}, Safe proposer?`);
  const safe = new ethers.Contract(gov.safe, ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"], p);
  const [th, owners] = await Promise.all([safe.getThreshold(), safe.getOwners()]);
  if (Number(th) < 2) throw new Error(`Safe threshold ${th}`);
  console.log(`${REHEARSAL ? "REHEARSAL ON A FORK" : confirm ? "MAINNET DEPLOY" : "CHECKS ONLY (read-only)"}: SafetyModuleV2`);
  console.log(`  code                  commit ${COMMIT.slice(0, 7)}, source and compiled code match`);
  console.log(`  stake + reward token  ${sym} ${CIRRAVA} (supply ${ethers.formatUnits(supply, 18)})`);
  console.log(`  owner                 CirravaTimelock ${gov.timelock} (delay ${Number(delay) / 3600}h)`);
  console.log(`  guardian, distributor Cirrava Safe ${gov.safe} (${th} of ${owners.length})`);
  console.log(`  cooldown ${PARAMS.cooldown / DAY}d, unstake window ${PARAMS.window / DAY}d, max slash ${PARAMS.maxSlashBps / 100}%`);

  const F = await ethers.getContractFactory("SafetyModuleV2", signer);
  const args = [CIRRAVA, gov.timelock, gov.safe, gov.safe, PARAMS.cooldown, PARAMS.window, PARAMS.maxSlashBps];
  const gas = await p.estimateGas({ ...(await F.getDeployTransaction(...args)), from });
  const fee = await p.getFeeData();
  const price = fee.gasPrice ?? fee.maxFeePerGas;
  const bal = await p.getBalance(from);
  const need = ((gas * 13n) / 10n) * price * 2n;
  console.log(`  deployer ${from} (${ethers.formatEther(bal)} ETH)`);
  console.log(`  estimate ${gas} gas = ${ethers.formatEther(gas * price)} ETH at ${ethers.formatUnits(price, "gwei")} gwei`);
  if (!confirm) {
    console.log("\nChecks passed. Nothing sent.");
    return null;
  }
  if (bal < need) throw new Error(`Deployer has ${ethers.formatEther(bal)} ETH; needs ~${ethers.formatEther(need)}. Nothing was sent.`);

  // 3. deploy; the record is written before the read-back, so a failed check never hides a deployed contract
  const sm = await F.deploy(...args, { maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n });
  console.log(`  sent tx ${sm.deploymentTransaction().hash}`);
  await sm.waitForDeployment();
  const rcpt = await sm.deploymentTransaction().wait();
  const addr = await sm.getAddress();
  console.log(`  SafetyModuleV2 ${addr}  gas ${rcpt.gasUsed}`);
  fs.writeFileSync(OUT, JSON.stringify({
    network: "robinhood", chainId: 4663, safetyModule: addr, stakeToken: CIRRAVA, rewardToken: CIRRAVA,
    owner: gov.timelock, guardian: gov.safe, rewardsDistributor: gov.safe, ...PARAMS, commit: COMMIT,
    deployer: signer.address, tx: rcpt.hash, block: rcpt.blockNumber, deployedAt: new Date().toISOString(),
  }, null, 2) + "\n");
  console.log(`  wrote ${OUT}`);

  // 4. read back
  const got = {
    code: sameCode(artifact, refs, await p.getCode(addr)),
    asset: (await sm.asset()) === CIRRAVA,
    owner: (await sm.owner()) === gov.timelock,
    pendingOwner: (await sm.pendingOwner()) === ethers.ZeroAddress,
    guardian: (await sm.guardian()) === gov.safe,
    distributor: (await sm.rewardsDistributor()) === gov.safe,
    cooldown: Number(await sm.cooldownPeriod()) === PARAMS.cooldown,
    window: Number(await sm.unstakeWindow()) === PARAMS.window,
    maxSlash: Number(await sm.maxSlashBps()) === PARAMS.maxSlashBps,
    notFrozen: (await sm.frozenFrom()) === 0n,
  };
  const bad = Object.entries(got).filter(([, v]) => !v).map(([k]) => k);
  if (bad.length) throw new Error(`READ BACK MISMATCH: ${bad.join(", ")}`);
  console.log("  read back: ok (code, owner, guardian, distributor, parameters)");
  return addr;
}

module.exports = { main, sameCode };
// `hardhat run` starts this file as the main module; the rehearsal requires it instead
if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
