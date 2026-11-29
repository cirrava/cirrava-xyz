// Adding markets now that the vault is owned by the 48h timelock (shared by deploy-markets.js, finalize-markets.js
// and the tests).
//
//  1. Any wallet deploys the StockOracle + LendingMarket. Owner = timelock and treasury = Safe from the constructor,
//     so the deployer never has a role. Nothing can be borrowed: the market is not in the vault yet.
//  2. The Safe schedules ONE timelock batch: setPauser(Safe) on every new market, then vault.addMarket(market, cap).
//  3. 48 hours later anyone executes it.
const { ethers } = require("ethers");
const { TIMELOCK, DELAY } = require("./governance");

const WAD = (x) => ethers.parseUnits(String(x), 18);
const MARKET = new ethers.Interface(["function setPauser(address)"]);
const VAULT = new ethers.Interface(["function addMarket(address,uint256)"]);
const IN_SESSION = 26 * 3600, HARD = 97 * 3600; // same windows as the live NYSE markets

const oracleArgs = (m, dep, gov) => [gov.timelock, m.feed, dep.calendar, IN_SESSION, HARD, m.token];
const marketConfig = (m, oracle, dep, gov) => ({
  owner: gov.timelock, vault: dep.vault, treasury: gov.safe, collateralToken: m.token, borrowToken: dep.usdg.address,
  collateralOracle: oracle, borrowOracle: dep.usdg.oracle, irm: dep.irm,
  ltv: WAD(m.ltv), liquidationThreshold: WAD(m.lt), liquidationBonus: WAD(m.bonus ?? 0.05), reserveFactor: WAD(0.1), borrowFee: WAD(0.001),
});

/** the timelock batch for `list` ([{ market, cap }], cap in whole USDG) */
function addBatch(list, vault, safe) {
  const targets = [...list.map((m) => m.market), ...list.map(() => vault)];
  const payloads = [
    ...list.map(() => MARKET.encodeFunctionData("setPauser", [safe])),
    ...list.map((m) => VAULT.encodeFunctionData("addMarket", [m.market, ethers.parseUnits(String(m.cap), 6)])),
  ];
  // the salt is derived from the market addresses, so the same set always gives the same operation id
  const salt = ethers.keccak256(ethers.solidityPacked(["string", ...list.map(() => "address")], ["cirrava: add markets", ...list.map((m) => m.market)]));
  return { targets, values: targets.map(() => 0n), payloads, predecessor: ethers.ZeroHash, salt };
}

const argsOf = (b) => [b.targets, b.values, b.payloads, b.predecessor, b.salt];
const scheduleData = (b) => TIMELOCK.encodeFunctionData("scheduleBatch", [...argsOf(b), DELAY]);
const executeData = (b) => TIMELOCK.encodeFunctionData("executeBatch", argsOf(b));
const operationId = (b) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address[]", "uint256[]", "bytes[]", "bytes32", "bytes32"], argsOf(b)));

/** a Safe Transaction Builder file with one call to the timelock */
const safeFile = (name, description, gov, chainId, data) => ({
  version: "1.0", chainId: String(chainId), createdAt: Date.now(),
  meta: { name, description, txBuilderVersion: "1.18.0", createdFromSafeAddress: gov.safe },
  transactions: [{ to: gov.timelock, value: "0", data, contractMethod: null, contractInputsValues: null }],
});

module.exports = { oracleArgs, marketConfig, addBatch, scheduleData, executeData, operationId, safeFile, DELAY };
