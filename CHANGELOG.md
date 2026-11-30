# Changelog

Notable changes to Cirrava's contracts, app and website. Dates are UTC.

## 2026-11-30 — Staking moved to a new contract (SafetyModuleV2)

- `SafetyModuleV2` [`0x6080Bf719D2575d53D99ebe86d589D2d14d3b891`](https://robinhoodchain.blockscout.com/address/0x6080Bf719D2575d53D99ebe86d589D2d14d3b891) replaces the first staking contract, before any reward was paid on it.
  Verified on Sourcify (exact match); owned by the 48-hour timelock, guardian and rewards distributor are the Cirrava Safe.
- New: the Safe can freeze withdrawals for at most 3 days, at most once every 7 days, while a slash waits in the timelock;
  a window that falls in a freeze is given back in full. A slash takes what the limit allows when it runs. The cooldown
  can never be set below 3 days.
- Rewards stream over time (7 days or more, one stream at a time) instead of vesting in one day. Planned: 10,000,000
  CIRRAVA over 14 days from 13 December 2026. This replaces the schedule announced on 29 November.
- Known limit: a staker whose unstake window is already open can still leave before a freeze lands.
- The Safe staked 10,000 CIRRAVA and does not plan to withdraw it.
- App: the Stake tab uses the new contract, shows a stake left in the old one with the steps to move it, and shows a
  reward APR only while a stream runs. Steps: /docs/staking-move.
- Evidence: commit [`7183e91`](https://github.com/cirrava/cirrava-xyz/commit/7183e91352a1c392a2463717d050df5f4f325e38), [deploy transaction](https://robinhoodchain.blockscout.com/tx/0xcb20a2b2e8d73a0aed1a27f46aa22b1f1cf88b76bdf4db9533a24ec72e2386fe), [Safe stake](https://robinhoodchain.blockscout.com/tx/0xe2c580c475347bfe8c1fe1800f14be03560d9eb8a9a3f121691832f8c5882e35).

## 2026-11-30 — Docs correction: who can leave before a slash

- The staking docs said nobody can leave ahead of a queued slash. That was wrong. A staker who starts the cooldown after
  a slash is queued cannot, but one whose unstake window is already open, or opens during the 48-hour delay, can. The
  docs and `protocol/SAFETY-MODULE.md` now say so, and that the cooldown does not prevent staking shortly before a payout.
- Two tests show both limits (`protocol/test/safety-module.test.js`). The contract is unchanged.
- Every changelog entry now links the commit or transaction behind it.
- Evidence: commit [`89728d6`](https://github.com/cirrava/cirrava-xyz/commit/89728d669cc885c73fd8c9c20a07a825dfeb6e95).

## 2026-11-29 — META, AMD, INTC and TSM markets deployed and queued (not live yet)

- Deployed a price oracle and a lending market for META, AMD, INTC and TSM, owned by the 48-hour timelock from deployment,
  with the same code as the v2 markets. All 8 contracts are verified on Sourcify (exact match). Planned cap 5,000 USDG
  each; LTV 55% META, 50% TSM, 45% AMD and INTC. Addresses in `protocol/deployments/pending-markets.json`.
- Adding them to the Earn vault is queued in the timelock (operation
  `0xb4b4e21623ff62fc67ef37254eb983fc0366aacd9f7109e6172dc5e371568b74`), executable from 1 December 2026, 19:12:46 UTC.
- Evidence: commit [`8893a01`](https://github.com/cirrava/cirrava-xyz/commit/8893a017fc5f335b6f0be5fad0efc6edcb03d2aa), commit [`df6f7e3`](https://github.com/cirrava/cirrava-xyz/commit/df6f7e3250a8b2b289772614171606c1fd7d0eab), [META market deploy transaction](https://robinhoodchain.blockscout.com/tx/0x9d0332d813e532ee02aa7b4499c9bc0cceb829c41e4807f3a400f5236ef34cec), [TSM market deploy transaction](https://robinhoodchain.blockscout.com/tx/0xea889764ee2e163a8047dd268c652fef686c2a3531c17bbdaeee56158ec8c15b), [schedule transaction](https://robinhoodchain.blockscout.com/tx/0x84e1fd625e01c5eade3b4e6b8e5a766520bac6aaad576dc3a2d70c7c0452e34e).

## 2026-11-29 — Staking reward schedule

- Every 14 days the Cirrava Safe deposits the creator fees collected over 13 days (planned: 10,000,000 CIRRAVA) on
  day 13; they vest to stakers over one day and are fully paid out by day 14. A staker's share is their part of the
  total stake while a payout vests. First deposit 13 December 2026, paid out by 14 December. Details at /docs/staking.
- Safe batch for each deposit: `protocol/deployments/safe-reward-batch-10m-1d.json`
  (`protocol/scripts/safe-reward-batch.js`).
- App: the Stake tab shows an estimated APR from the program (10M CIRRAVA every 14 days over the total staked) and
  the next payout date.
- Evidence: commit [`c68003a`](https://github.com/cirrava/cirrava-xyz/commit/c68003a24c4e8439b377a468edb049f678188837), commit [`7c174c2`](https://github.com/cirrava/cirrava-xyz/commit/7c174c23e60a99461d3a458f3de3fd515d40a490).

## 2026-11-29 — Stake tab in the app

- New **Stake** tab at /app/stake: stake CIRRAVA, start the 7-day cooldown, and unstake inside the 2-day window,
  with your stake, its status and time left, total staked, and the reward APR while a reward stream runs.
- Portfolio shows your staked CIRRAVA. On phones the five tabs fit on one row.
- Evidence: commit [`264a573`](https://github.com/cirrava/cirrava-xyz/commit/264a57352bbbe838e3af4b0f69affe6b3b4bca39).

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
- Evidence: commit [`f816f6e`](https://github.com/cirrava/cirrava-xyz/commit/f816f6e253b999aad9aef40dbadfccb0eaa5c324), [deploy transaction](https://robinhoodchain.blockscout.com/tx/0x033cb9d2f509eeb42d6e5b69a81c1a45c0ea15cbbf77dd4dffac378226cc2d0e).

## 2026-11-28 — Admin moved to a Safe multisig behind a 48-hour timelock

- Every Cirrava contract (v2 and retired v1, 43 in all) is now owned by `CirravaTimelock`
  [`0xF71DBd41273832fE160FDc16DA37B1A783311D06`](https://robinhoodchain.blockscout.com/address/0xF71DBd41273832fE160FDc16DA37B1A783311D06), OpenZeppelin's TimelockController with a 48-hour delay, verified on Sourcify.
- Only the Cirrava Safe [`0xe7FD39101dE3604a358c6a621670dD221e508c2e`](https://robinhoodchain.blockscout.com/address/0xe7FD39101dE3604a358c6a621670dD221e508c2e) (2 of 3 signers) can propose or cancel; anyone can
  execute after the delay; the timelock has no admin. The Safe is every v2 market's pauser (instant emergency
  pause) and the fee treasury. The previous admin wallet has no remaining power.
- Tooling: `protocol/scripts/handover.js`, `verify-governance.js`, tests in `protocol/test/governance.test.js`.
- Evidence: commit [`2ce753f`](https://github.com/cirrava/cirrava-xyz/commit/2ce753fc453ed62419fd1f3c5cc0f4700a6de977), commit [`cffd714`](https://github.com/cirrava/cirrava-xyz/commit/cffd714a2e5605cf7c3911c4c154792a56e6aed7), [timelock deploy transaction](https://robinhoodchain.blockscout.com/tx/0x0f034a25bc455b035a6b6650ff737fee94e30e03887bb17d6ea43a93da299e55), [handover transaction](https://robinhoodchain.blockscout.com/tx/0x334e025e6e01cf683686d5c4edda41d7004f1a94367d301b59c7f53f1f179c19).

## 2026-11-28 — Roadmap: $CIRRAVA staking planned

- Planned: $CIRRAVA staking as a first-loss safety layer for the Earn vault (design draft at /docs/staking;
  nothing built or deployed yet).
- Roadmap order: Phase 03 staking, Phase 04 independent audit.
- Staking draft: open questions from community feedback (who decides a slash, how a slash is paid out, where
  rewards would come from) with the options under consideration, at /docs/staking-open.
- Evidence: commit [`34a85d5`](https://github.com/cirrava/cirrava-xyz/commit/34a85d5c4a1c31e46f0439363a493da88745b0b5), commit [`bde50da`](https://github.com/cirrava/cirrava-xyz/commit/bde50da3454795c0ec8ed621034e2f8f64b182cb).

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
- Evidence: commit [`4850295`](https://github.com/cirrava/cirrava-xyz/commit/4850295ccd44c6f1c27fb7ba504389d564834a0f), commit [`476434a`](https://github.com/cirrava/cirrava-xyz/commit/476434a8d197da6d7753a19cb31478dbded6be4f), [v2 vault deploy transaction](https://robinhoodchain.blockscout.com/tx/0x1f75d7cd4cc865dfe673d081cf78cfbee599798606e3d4c154583791a8a1f6a5).

## 2026-11-26 — Four new markets

- Added MSFT, QQQ, GOOGL and AMZN markets to the live Earn vault (cap 10,000 USDG each); the vault now
  supplies eight markets. Same contract code as the first four, verified on Sourcify (exact match).
- Owner admin page (/app/admin) to add markets with a browser wallet, and `protocol/scripts/add-markets.js`
  for the command line.
- Evidence: commit [`e9c751c`](https://github.com/cirrava/cirrava-xyz/commit/e9c751c706398ee8cd46bed7c4fe6bc033dfcb1d).

## 2026-11-26 — Legal pages

- Added Terms of Use (/terms) and Privacy Policy (/privacy), linked from the site footer, docs and app.
  Risks stay in the docs (/docs/risks).
- Evidence: commit [`c1bb914`](https://github.com/cirrava/cirrava-xyz/commit/c1bb9140cf4e30fc924d673238613c6cbc4e5115), commit [`2cff302`](https://github.com/cirrava/cirrava-xyz/commit/2cff302cd69f83abf5c695996c7d7d1f1e2be4db).

## 2026-11-26 — Source published

- Published the contracts, tests, scripts, website and app source on GitHub.
- Added a security policy (private vulnerability reporting) and this changelog.
- Verified the source of all 12 live contracts on Sourcify (exact match) and added
  `protocol/scripts/match-bytecode.js`, which checks live bytecode against this repository.
- $CIRRAVA token linked on the website and in the docs:
  [`0x0267939aCc8C236e0eB2bd425c026c9180e7446A`](https://robinhoodchain.blockscout.com/address/0x0267939aCc8C236e0eB2bd425c026c9180e7446A)
  (ERC-20, 18 decimals, 1,000,000,000 supply, no owner, not upgradeable).
- Evidence: commit [`d83aa64`](https://github.com/cirrava/cirrava-xyz/commit/d83aa64b926f34ed4048b0c2c2638a4b93e35df6), commit [`2e314e2`](https://github.com/cirrava/cirrava-xyz/commit/2e314e27b51cc2a13bc8744a4c606e29062312cc), commit [`c597d69`](https://github.com/cirrava/cirrava-xyz/commit/c597d6970032f72d2598fdc17b5f53e3fefce30a).

## 2026-11-22 — Website and app

- Real-time app at cirrava.xyz/app: Earn, Borrow, Portfolio and Status read live data from Robinhood Chain.
- Docs regenerated from the deployment record, with every address linked to the explorer.
- Blog posts on launch, market hours and position health.
- Evidence: published later, with the first public commit [`d83aa64`](https://github.com/cirrava/cirrava-xyz/commit/d83aa64b926f34ed4048b0c2c2638a4b93e35df6) on 26 November; there is no earlier public record.

## 2026-11-21 — Mainnet launch

- Deployed to Robinhood Chain mainnet (chain ID 4663):
  EarnVault (cvUSDG), LendingMarket for NVDA, SPY, TSLA and AAPL against USDG, MarketCalendar,
  InterestRateModel and StockOracle wrappers around Chainlink feeds.
- Cap of 10,000 USDG per market. Addresses in [`protocol/deployments/robinhood.json`](protocol/deployments/robinhood.json).
- Evidence: [v1 vault deploy transaction](https://robinhoodchain.blockscout.com/tx/0xa8a81101161dd14570dca268526b52b03610b3dbbf5f59e563829301cc9f49ac).
