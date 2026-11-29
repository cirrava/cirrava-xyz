// Deploys the markets in mainnet-assets.js `timelockMarkets` for the LIVE vault, and writes the Safe batch that
// registers them through the 48h timelock. See lib/markets.js for the steps. The deployer gets no role.
//
//   Checks (read-only, no key):  npx hardhat run scripts/deploy-markets.js --network robinhood
//   Real (costs gas, final):     bash scripts/run-deploy-markets.sh deploy
// Progress is kept in deployments/pending-markets.json, so a run that stops half-way continues where it was.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const A = require("./mainnet-assets");
const M = require("./lib/markets");

const DIR = path.join(__dirname, "..", "deployments");
const PENDING = path.join(DIR, "pending-markets.json");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
const save = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
const TOKEN = ["function symbol() view returns (string)", "function name() view returns (string)", "function decimals() view returns (uint8)", "function oraclePaused() view returns (bool)", "function paused() view returns (bool)"];
const FEED = ["function decimals() view returns (uint8)", "function description() view returns (string)", "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function owner() view returns (address)"];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function main() {
  if (network.name !== "robinhood") throw new Error("Run with --network robinhood");
  const dep = read("robinhood.json"), gov = read("governance.json"), p = ethers.provider;
  const chainId = Number((await p.getNetwork()).chainId);
  if (chainId !== dep.chainId) throw new Error(`chain ${chainId}`);
  const have = new Set(dep.markets.filter((m) => !m.hours).map((m) => m.symbol));
  const list = A.timelockMarkets.filter((m) => !have.has(m.symbol));
  if (!list.length) return console.log("Nothing to do: every market is already live.");
  const pending = fs.existsSync(PENDING) ? JSON.parse(fs.readFileSync(PENDING, "utf8")) : { markets: [] };

  const [signer] = await ethers.getSigners();
  const confirm = process.env.CONFIRM_MAINNET === "yes";
  if (confirm && !signer) throw new Error("No signer. Run: bash scripts/run-deploy-markets.sh deploy");
  const from = signer ? signer.address : gov.owners[2];
  console.log(`${confirm ? "MAINNET DEPLOY" : "CHECKS ONLY (read-only)"}: ${list.map((m) => m.symbol).join(", ")}`);

  // 1. governance is what we expect
  const vault = await ethers.getContractAt("EarnVault", dep.vault);
  const tl = await ethers.getContractAt("CirravaTimelock", gov.timelock);
  if (!same(await vault.owner(), gov.timelock)) throw new Error("vault owner is not the timelock");
  if ((await tl.getMinDelay()) !== BigInt(M.DELAY) || !(await tl.hasRole(await tl.PROPOSER_ROLE(), gov.safe))) throw new Error("timelock delay or Safe proposer role is not as recorded");
  console.log(`  ok vault owner = timelock (48h), Safe is proposer`);

  // 2. every token is an official Stock Token (same beacon as the live ones) and every feed matches it
  const ref = A.markets[0];
  const beacon = await p.getStorage(ref.token, BEACON_SLOT);
  const feedOwner = await new ethers.Contract(ref.feed, FEED, p).owner();
  const now = Math.floor(Date.now() / 1000);
  for (const m of list) {
    const t = new ethers.Contract(m.token, TOKEN, p), f = new ethers.Contract(m.feed, FEED, p);
    const [sym, name, dec, op, pa, desc, fdec, r, fo, b] = await Promise.all([t.symbol(), t.name(), t.decimals(), t.oraclePaused(), t.paused(), f.description(), f.decimals(), f.latestRoundData(), f.owner(), p.getStorage(m.token, BEACON_SLOT)]);
    if (sym !== m.symbol || Number(dec) !== 18 || b !== beacon) throw new Error(`${m.symbol}: not an official Stock Token (${sym}, ${dec}, beacon ${b})`);
    if (op || pa) throw new Error(`${m.symbol}: token reports oraclePaused=${op} paused=${pa}`);
    if (!new RegExp(`(^|[^A-Z])(RH)?${m.symbol}([^A-Z]|$)`).test(desc) || fo !== feedOwner) throw new Error(`${m.symbol}: feed "${desc}" owner ${fo}`);
    if (!(r[1] > 0n) || now - Number(r[3]) > 97 * 3600) throw new Error(`${m.symbol}: feed price ${r[1]} updated ${r[3]}`);
    console.log(`  ok ${m.symbol.padEnd(5)} ${name}  feed "${desc}" $${ethers.formatUnits(r[1], fdec)}  LTV ${m.ltv} / ${m.lt}  bonus ${m.bonus ?? 0.05}  cap ${m.cap} USDG`);
  }

  // 3. gas
  const fee = await p.getFeeData();
  const price = fee.gasPrice ?? fee.maxFeePerGas;
  const ov = { maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n };
  const OF = await ethers.getContractFactory("StockOracle", signer), LF = await ethers.getContractFactory("LendingMarket", signer);
  const todo = list.filter((m) => !pending.markets.some((x) => x.symbol === m.symbol && x.market));
  if (todo.length) {
    const gO = await p.estimateGas({ ...(await OF.getDeployTransaction(...M.oracleArgs(todo[0], dep, gov))), from });
    const gM = await p.estimateGas({ ...(await LF.getDeployTransaction(M.marketConfig(todo[0], dep.markets[0].oracle, dep, gov))), from });
    const total = (gO + gM) * BigInt(todo.length), bal = await p.getBalance(from);
    const need = total * 13n / 10n * price * 2n;
    console.log(`  deployer ${from} (${ethers.formatEther(bal)} ETH); estimate ${total} gas = ${ethers.formatEther(total * price)} ETH; required with headroom ${ethers.formatEther(need)} ETH`);
    if (!confirm) return console.log("\nChecks passed. Nothing sent.");
    if (bal < need) throw new Error("Not enough ETH. Nothing was sent.");
  } else if (!confirm) return console.log("\nAlready deployed; see deployments/pending-markets.json. Nothing sent.");

  // 4. deploy, recording after every contract
  for (const m of todo) {
    let rec = pending.markets.find((x) => x.symbol === m.symbol);
    if (!rec) pending.markets.push((rec = { symbol: m.symbol, name: m.name, decimals: 18, token: m.token, feed: m.feed }));
    if (!rec.oracle) {
      const o = await OF.deploy(...M.oracleArgs(m, dep, gov), ov);
      await o.waitForDeployment();
      rec.oracle = await o.getAddress();
      save(PENDING, pending);
      console.log(`  ${m.symbol} StockOracle   ${rec.oracle}`);
    }
    const k = await LF.deploy(M.marketConfig(m, rec.oracle, dep, gov), ov);
    await k.waitForDeployment();
    Object.assign(rec, { market: await k.getAddress(), ltv: m.ltv, lt: m.lt, bonus: m.bonus ?? 0.05, cap: String(m.cap) });
    save(PENDING, pending);
    console.log(`  ${m.symbol} LendingMarket ${rec.market}`);
  }

  // 5. read back, then write the Safe files
  for (const m of pending.markets) {
    const k = await ethers.getContractAt("LendingMarket", m.market), o = await ethers.getContractAt("StockOracle", m.oracle);
    const good = same(await k.owner(), gov.timelock) && same(await o.owner(), gov.timelock) && same(await k.treasury(), gov.safe) && same(await k.vault(), dep.vault) &&
      same(await k.collateralToken(), m.token) && same(await k.collateralOracle(), m.oracle) && same(await o.token(), m.token) && same(await o.feed(), m.feed) && same(await o.calendar(), dep.calendar);
    if (!good) throw new Error(`${m.symbol}: read back does not match`);
  }
  console.log("  read back: ok");
  const b = M.addBatch(pending.markets, dep.vault, gov.safe);
  const syms = pending.markets.map((m) => m.symbol).join(", ");
  save(path.join(DIR, "safe-add-markets-1-schedule.json"), M.safeFile(`Cirrava: schedule ${syms} markets (48h)`, `Timelock scheduleBatch: set the Safe as pauser of each new market, then vault.addMarket. Operation ${M.operationId(b)}. Runs 48 hours later.`, gov, chainId, M.scheduleData(b)));
  save(path.join(DIR, "safe-add-markets-2-execute.json"), M.safeFile(`Cirrava: execute ${syms} markets`, `Timelock executeBatch of operation ${M.operationId(b)}. Only works 48 hours after the schedule transaction.`, gov, chainId, M.executeData(b)));
  Object.assign(pending, { operation: M.operationId(b), deployer: signer.address, deployedAt: new Date().toISOString(), status: "deployed; waiting for the Safe to schedule" });
  save(PENDING, pending);
  console.log(`  operation ${pending.operation}\n  wrote pending-markets.json, safe-add-markets-1-schedule.json, safe-add-markets-2-execute.json`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
