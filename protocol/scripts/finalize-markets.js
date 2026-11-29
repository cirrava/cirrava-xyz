// Read-only on chain. Shows where the pending markets are (deployed / scheduled / ready / executed). Once the timelock
// batch has run and every check passes, moves them from pending-markets.json into robinhood.json and the app config.
//   npx hardhat run scripts/finalize-markets.js --network robinhood
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const M = require("./lib/markets");

const DIR = path.join(__dirname, "..", "deployments");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
const save = (f, o) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(o, null, 2) + "\n");
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function main() {
  const dep = read("robinhood.json"), gov = read("governance.json"), pending = read("pending-markets.json");
  if (pending.status === "live") return console.log("Already finalized.");
  const tl = await ethers.getContractAt("CirravaTimelock", gov.timelock), vault = await ethers.getContractAt("EarnVault", dep.vault);
  const id = M.operationId(M.addBatch(pending.markets, dep.vault, gov.safe));
  if (id !== pending.operation) throw new Error("operation id does not match the recorded one");
  const state = ["Unset (not scheduled yet)", "Waiting (48h delay running)", "Ready (can be executed)", "Done"][Number(await tl.getOperationState(id))];
  console.log(`operation ${id}: ${state}`);
  const ts = Number(await tl.getTimestamp(id));
  if (ts > 1) console.log(`  executable from ${new Date(ts * 1000).toISOString()}`);
  if (state !== "Done") return;
  for (const m of pending.markets) {
    const k = await ethers.getContractAt("LendingMarket", m.market);
    const ok = (await vault.isMarket(m.market)) && (await vault.cap(m.market)) === ethers.parseUnits(m.cap, 6) && same(await k.pauser(), gov.safe) && same(await k.treasury(), gov.safe) && same(await k.owner(), gov.timelock);
    console.log(`${ok ? "✓" : "✗"} ${m.symbol} in vault, cap ${m.cap}, pauser + treasury = Safe, owner = timelock`);
    if (!ok) throw new Error(`${m.symbol}: check failed. Nothing written.`);
  }
  for (const m of pending.markets) if (!dep.markets.some((x) => same(x.market, m.market))) dep.markets.push(m);
  dep.marketsAddedAt = new Date().toISOString();
  save("robinhood.json", dep);
  save("pending-markets.json", { ...pending, status: "live" });
  require("./app-config").writeAppConfig(dep);
  console.log("Wrote robinhood.json, pending-markets.json and app/deployment.js");
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
