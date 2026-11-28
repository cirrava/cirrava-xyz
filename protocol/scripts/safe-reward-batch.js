// Builds a Safe Transaction Builder batch that funds a $CIRRAVA staking reward stream from the Cirrava Safe:
//   1. CIRRAVA.approve(SafetyModule, amount)
//   2. SafetyModule.notifyRewardAmount(amount, days * 86400)
// No key, no RPC: it only writes a JSON file. Upload it in Safe → Apps → Transaction Builder → drag & drop.
//   node scripts/safe-reward-batch.js 10000000 90      (amount in whole CIRRAVA, duration in days)
// Executing it needs: the Safe holds at least `amount` CIRRAVA, and at least one CIRRAVA is staked.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const amountWhole = process.argv[2] || "10000000";
const days = Number(process.argv[3] || 90);
if (!(days >= 1 && days <= 365)) throw new Error("days must be 1..365 (contract limit)");
const dep = require("../deployments/staking.json");
const gov = require("../deployments/governance.json");
const amount = ethers.parseUnits(amountWhole, 18);
const duration = days * 86400;

const erc20 = new ethers.Interface(["function approve(address spender, uint256 value) returns (bool)"]);
const sm = new ethers.Interface(["function notifyRewardAmount(uint256 reward, uint256 duration)"]);

const batch = {
  version: "1.0",
  chainId: String(dep.chainId),
  createdAt: Date.now(),
  meta: {
    name: `Cirrava: ${Number(amountWhole).toLocaleString("en-US")} CIRRAVA staking rewards over ${days} days`,
    description: `Approve ${amountWhole} CIRRAVA to the SafetyModule ${dep.safetyModule}, then notifyRewardAmount(${amount}, ${duration}). The Safe must hold the CIRRAVA and at least one CIRRAVA must be staked.`,
    txBuilderVersion: "1.18.0",
    createdFromSafeAddress: gov.safe,
  },
  transactions: [
    {
      to: dep.stakeToken, value: "0", data: erc20.encodeFunctionData("approve", [dep.safetyModule, amount]),
      contractMethod: { inputs: [{ name: "spender", type: "address", internalType: "address" }, { name: "value", type: "uint256", internalType: "uint256" }], name: "approve", payable: false },
      contractInputsValues: { spender: dep.safetyModule, value: amount.toString() },
    },
    {
      to: dep.safetyModule, value: "0", data: sm.encodeFunctionData("notifyRewardAmount", [amount, duration]),
      contractMethod: { inputs: [{ name: "reward", type: "uint256", internalType: "uint256" }, { name: "duration", type: "uint256", internalType: "uint256" }], name: "notifyRewardAmount", payable: false },
      contractInputsValues: { reward: amount.toString(), duration: String(duration) },
    },
  ],
};

const out = path.join(__dirname, "..", "deployments", `safe-reward-batch-${amountWhole / 1e6}m-${days}d.json`);
fs.writeFileSync(out, JSON.stringify(batch, null, 2) + "\n");
console.log(`Wrote ${path.relative(process.cwd(), out)}`);
console.log(`  ${amountWhole} CIRRAVA over ${days} days = ${(Number(amountWhole) / days).toLocaleString("en-US", { maximumFractionDigits: 0 })} CIRRAVA a day`);
