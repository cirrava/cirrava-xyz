// Safe Transaction Builder batches for SafetyModuleV2. No key, no RPC: it only writes JSON files.
// Upload one in Safe → Apps → Transaction Builder → drag & drop.
//
//   node scripts/safe-staking-v2.js seed 10000                  approve + stake from the Safe (never start a cooldown on it)
//   node scripts/safe-staking-v2.js reward 10000000 14          approve + start a reward stream (amount, days)
//   node scripts/safe-staking-v2.js slash <recipient> <reason> <amount> [<amount> ...]
//        writes two files: 1 = freeze now and queue every slash (48h timelock), 2 = execute them (48h to 72h later)
//
// Amounts are whole CIRRAVA. See STAKING-RUNBOOK.md for when to use each.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const DIR = path.join(__dirname, "..", "deployments");
const DELAY = 48 * 3600;
const IF = new ethers.Interface([
  "function approve(address spender, uint256 value)",
  "function deposit(uint256 assets, address receiver)",
  "function notifyRewardAmount(uint256 reward, uint256 duration)",
  "function freeze()",
  "function slash(uint256 maxAssets, address recipient, string reason)",
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt)",
]);

function call(to, name, args) {
  const f = IF.getFunction(name);
  return {
    to, value: "0", data: IF.encodeFunctionData(name, args),
    contractMethod: { inputs: f.inputs.map((i) => ({ name: i.name, type: i.type, internalType: i.type })), name, payable: false },
    contractInputsValues: Object.fromEntries(f.inputs.map((i, k) => [i.name, String(args[k])])),
  };
}

function amount(s) {
  if (!/^\d+(\.\d+)?$/.test(String(s))) throw new Error(`amount: ${s}`);
  const v = ethers.parseUnits(String(s), 18);
  if (v <= 0n) throw new Error("amount must be above 0");
  return v;
}

const fmt = (s) => Number(s).toLocaleString("en-US");

function seed(d, whole) {
  if (amount(whole) < amount(1000)) throw new Error("seed at least 1,000 CIRRAVA (10,000 recommended)");
  return [{
    file: "safe-staking-v2-seed.json",
    name: `Cirrava staking v2: stake ${fmt(whole)} CIRRAVA from the Safe`,
    description: `Approve and stake ${whole} CIRRAVA in SafetyModuleV2 ${d.safetyModule}. This stake must never start a cooldown.`,
    transactions: [call(d.stakeToken, "approve", [d.safetyModule, amount(whole)]), call(d.safetyModule, "deposit", [amount(whole), d.rewardsDistributor])],
  }];
}

function reward(d, whole, days) {
  days = Number(days);
  if (!(Number.isInteger(days) && days >= 7 && days <= 365)) throw new Error("days must be a whole number, 7 to 365 (contract limit)");
  return [{
    file: `safe-staking-v2-reward-${whole}-${days}d.json`,
    name: `Cirrava staking v2: ${fmt(whole)} CIRRAVA over ${days} days`,
    description: `Approve ${whole} CIRRAVA and start a ${days}-day stream on SafetyModuleV2 ${d.safetyModule}. Reverts while a stream is still running, or with no stakers.`,
    transactions: [call(d.stakeToken, "approve", [d.safetyModule, amount(whole)]), call(d.safetyModule, "notifyRewardAmount", [amount(whole), days * 86400])],
  }];
}

function slash(d, recipient, reason, amounts, stamp = Date.now()) {
  if (!ethers.isAddress(recipient) || recipient === ethers.ZeroAddress) throw new Error(`recipient: ${recipient}`);
  recipient = ethers.getAddress(recipient);
  if (recipient === d.safetyModule) throw new Error("recipient cannot be the staking contract");
  if (!reason) throw new Error("reason is empty");
  if (!amounts.length) throw new Error("no amounts");
  const ops = amounts.map((a, i) => ({
    data: IF.encodeFunctionData("slash", [amount(a), recipient, reason]),
    salt: ethers.id(`cirrava staking v2 slash ${stamp} ${i}`),
  }));
  const total = amounts.map(fmt).join(" + ");
  return [
    {
      file: "safe-staking-v2-slash-1-freeze-and-queue.json",
      name: "Cirrava staking v2: freeze withdrawals and queue slash",
      description: `Freeze withdrawals for 3 days and queue ${total} CIRRAVA to ${recipient} (${reason}) in the 48h timelock. Execute file 2 between 48 and 72 hours after this one.`,
      transactions: [
        call(d.safetyModule, "freeze", []),
        ...ops.map((o) => call(d.owner, "schedule", [d.safetyModule, 0, o.data, ethers.ZeroHash, o.salt, DELAY])),
      ],
    },
    {
      file: "safe-staking-v2-slash-2-execute.json",
      name: "Cirrava staking v2: execute queued slash",
      description: `Execute the queued slash of ${total} CIRRAVA. Only between 48 and 72 hours after file 1: from 72 hours, stakers the freeze held can leave first.`,
      transactions: ops.map((o) => call(d.owner, "execute", [d.safetyModule, 0, o.data, ethers.ZeroHash, o.salt])),
    },
  ];
}

function toFile(d, b) {
  return {
    version: "1.0", chainId: String(d.chainId), createdAt: Date.now(),
    meta: { name: b.name, description: b.description, txBuilderVersion: "1.18.0", createdFromSafeAddress: d.rewardsDistributor },
    transactions: b.transactions,
  };
}

module.exports = { seed, reward, slash, toFile };

if (require.main === module) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(DIR, "staking-v2.json"), "utf8"));
    const [cmd, ...a] = process.argv.slice(2);
    const out = cmd === "seed" ? seed(d, a[0] || "10000")
      : cmd === "reward" ? reward(d, a[0] || "10000000", a[1] || 14)
      : cmd === "slash" ? slash(d, a[0], a[1], a.slice(2))
      : null;
    if (!out) throw new Error("use: seed | reward | slash (see the top of this file)");
    for (const b of out) {
      const f = path.join(DIR, b.file);
      fs.writeFileSync(f, JSON.stringify(toFile(d, b), null, 2) + "\n");
      console.log(`Wrote ${path.relative(process.cwd(), f)}\n  ${b.description}`);
    }
  } catch (e) {
    console.error(e.code === "ENOENT" ? "deployments/staking-v2.json is missing: deploy first" : e.message);
    process.exit(1);
  }
}
