# Changelog

Notable changes to Cirrava's contracts, app and website. Dates are UTC.

## 2026-11-29 — Staking reward schedule

- Every 14 days the Cirrava Safe deposits the creator fees collected over 13 days (planned: 10,000,000 CIRRAVA) on
  day 13; they vest to stakers over one day and are fully paid out by day 14. A staker's share is their part of the
  total stake while a payout vests. First deposit 13 December 2026, paid out by 14 December. Details at /docs/staking.
- Safe batch for each deposit: `protocol/deployments/safe-reward-batch-10m-1d.json`
  (`protocol/scripts/safe-reward-batch.js`).
- App: the Stake tab shows an estimated APR from the program (10M CIRRAVA every 14 days over the total staked) and
  the next payout date.

## 2026-11-29 — Stake tab in the app

- New **Stake** tab at /app/stake: stake CIRRAVA, start the 7-day cooldown, and unstake inside the 2-day window,
  with your stake, its status and time left, total staked, and the reward APR while a reward stream runs.
- Portfolio shows your staked CIRRAVA. On phones the five tabs fit on one row.

## 2026-11-28 — $CIRRAVA staking contract deployed

- `SafetyModule` [`0xd1e4D5E86738F1733D0093f87ef1c5ac0c4b56C0`](https://robinhoodchain.blockscout.com/address/0xd1e4D5E86738F1733D0093f87ef1c5ac0c4b56C0), verified on Sourcify (exact match): stake CIRRAVA as a
  first-loss layer for the Earn vault and receive non-transferable stkCIRRAVA. 7-day cooldown, then a 2-day
  window to withdraw; staked tokens stay slashable during the cooldown.
- Owned by the 48-hour `CirravaTimelock` from deployment: a slash (max 30% per call) or a parameter change must be
  queued by the Cirrava Safe and is public for 48 hours before it runs.
- Rewards are paid in CIRRAVA (from the token's creator fees on Pons), deposited by the Cirrava Safe and vested
  linearly into the stake. No reward stream is funded yet.
- Docs: /docs/staking now describes the live contract; the open questions became decisions at /docs/staking-open.
- Tooling: `protocol/scripts/deploy-staking.js`, tests in `protocol/test/safety-module.test.js`.

## 2026-11-28 — Admin moved to a Safe multisig behind a 48-hour timelock

- Every Cirrava contract (v2 and retired v1, 43 in all) is now owned by `CirravaTimelock`
  [`0xF71DBd41273832fE160FDc16DA37B1A783311D06`](https://robinhoodchain.blockscout.com/address/0xF71DBd41273832fE160FDc16DA37B1A783311D06), OpenZeppelin's TimelockController with a 48-hour delay, verified on Sourcify.
- Only the Cirrava Safe [`0xe7FD39101dE3604a358c6a621670dD221e508c2e`](https://robinhoodchain.blockscout.com/address/0xe7FD39101dE3604a358c6a621670dD221e508c2e) (2 of 3 signers) can propose or cancel; anyone can
  execute after the delay; the timelock has no admin. The Safe is every v2 market's pauser (instant emergency
  pause) and the fee treasury. The previous admin wallet has no remaining power.
- Tooling: `protocol/scripts/handover.js`, `verify-governance.js`, tests in `protocol/test/governance.test.js`.

## 2026-11-28 — Roadmap: $CIRRAVA staking planned

- Planned: $CIRRAVA staking as a first-loss safety layer for the Earn vault (design draft at /docs/staking;
  nothing built or deployed yet).
- Roadmap order: Phase 03 staking, Phase 04 independent audit.
- Staking draft: open questions from community feedback (who decides a slash, how a slash is paid out, where
  rewards would come from) with the options under consideration, at /docs/staking-open.

## 2026-11-27 — v2: security fix and 24/7 markets

- **Security (GHSA-7hw7-pqjf-gcxx, Low):** `StockOracle` did not read a Robinhood Stock Token's `oraclePaused()`
  flag, which Robinhood sets while it processes a corporate action (split, reverse split, dividend through the
  multiplier). A wrongly scaled answer in that window could have let healthy positions be liquidated cheaply or a
  market's cash be borrowed against inflated collateral. `StockOracle` now takes the token and returns `Paused`
  while `oraclePaused()` or `paused()` is set (fail-closed). No funds were ever at risk: the vault was empty.
  Reported privately by HEY Research Lab (@HeyResearch) in a free security review (not an audit).
- Contracts are not upgradeable, so Cirrava was redeployed as **v2**: new Earn vault
  [`0xd1251c9402fDb71C95B766BE425E9a0076de0Ac8`](https://robinhoodchain.blockscout.com/address/0xd1251c9402fDb71C95B766BE425E9a0076de0Ac8), new oracles and markets; the market calendar and
  interest-rate model are reused. All 26 v2 contracts are verified on Sourcify (exact match).
- **v1 retired:** every v1 market is paused with a cap of 0 in the v1 vault
  (record in `protocol/deployments/robinhood-v1.json`).
- **Retest:** HEY Research Lab retested the fix against the deployed v2 contracts at `476434a`: fixed, all 26
  contracts match the commit, no new findings at Low or above.
- **24/7 markets** for NVDA, TSLA and GOOGL, priced by Chainlink's 24/7 feeds: open whenever the price updated
  within 3 hours, weekends included; LTV 50% / 55% (TSLA 35% / 40%), 7.5% liquidation bonus, 5,000 USDG cap.

## 2026-11-26 — Four new markets

- Added MSFT, QQQ, GOOGL and AMZN markets to the live Earn vault (cap 10,000 USDG each); the vault now
  supplies eight markets. Same contract code as the first four, verified on Sourcify (exact match).
- Owner admin page (/app/admin) to add markets with a browser wallet, and `protocol/scripts/add-markets.js`
  for the command line.

## 2026-11-26 — Legal pages

- Added Terms of Use (/terms) and Privacy Policy (/privacy), linked from the site footer, docs and app.
  Risks stay in the docs (/docs/risks).

## 2026-11-26 — Source published

- Published the contracts, tests, scripts, website and app source on GitHub.
- Added a security policy (private vulnerability reporting) and this changelog.
- Verified the source of all 12 live contracts on Sourcify (exact match) and added
  `protocol/scripts/match-bytecode.js`, which checks live bytecode against this repository.
- $CIRRAVA token linked on the website and in the docs:
  [`0x0267939aCc8C236e0eB2bd425c026c9180e7446A`](https://robinhoodchain.blockscout.com/address/0x0267939aCc8C236e0eB2bd425c026c9180e7446A)
  (ERC-20, 18 decimals, 1,000,000,000 supply, no owner, not upgradeable).

## 2026-11-22 — Website and app

- Real-time app at cirrava.xyz/app: Earn, Borrow, Portfolio and Status read live data from Robinhood Chain.
- Docs regenerated from the deployment record, with every address linked to the explorer.
- Blog posts on launch, market hours and position health.

## 2026-11-21 — Mainnet launch

- Deployed to Robinhood Chain mainnet (chain ID 4663):
  EarnVault (cvUSDG), LendingMarket for NVDA, SPY, TSLA and AAPL against USDG, MarketCalendar,
  InterestRateModel and StockOracle wrappers around Chainlink feeds.
- Cap of 10,000 USDG per market. Addresses in [`protocol/deployments/robinhood.json`](protocol/deployments/robinhood.json).
