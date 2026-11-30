# $CIRRAVA staking: the first Safety Module (replaced)

> Replaced on 30 Nov 2026 (UTC) by `contracts/SafetyModuleV2.sol`, live at [`0x6080Bf719D2575d53D99ebe86d589D2d14d3b891`](https://robinhoodchain.blockscout.com/address/0x6080Bf719D2575d53D99ebe86d589D2d14d3b891)
> (`deployments/staking-v2.json`, operations in [STAKING-RUNBOOK.md](STAKING-RUNBOOK.md)). No rewards were paid on this
> contract and none are planned. What follows describes the first contract.

`contracts/SafetyModule.sol` lets $CIRRAVA holders stake as a first-loss layer for the Earn vault.

**Deployed:** [`0xd1e4D5E86738F1733D0093f87ef1c5ac0c4b56C0`](https://robinhoodchain.blockscout.com/address/0xd1e4D5E86738F1733D0093f87ef1c5ac0c4b56C0)
on Robinhood Chain (28 Nov 2026 UTC, verified on Sourcify). **Not audited.** Tests: `test/safety-module.test.js`.
Deploy record: `deployments/staking.json`.

## How it works

| | |
|---|---|
| Stake | Deposit CIRRAVA, receive `stkCIRRAVA` (ERC-4626 shares, 21 decimals because of 3 virtual-share decimals). Shares cannot be transferred. You can only stake for yourself. |
| Unstake | `startCooldown()`, wait `cooldownPeriod` (7 days), then withdraw within `unstakeWindow` (2 days). Staking more resets the cooldown. |
| Slashing | `slash(assets, recipient, reason)`, owner only, up to `maxSlashBps` (30%; hard limit 50%) of the staked CIRRAVA per call. Every share loses value pro rata; stakes in cooldown are slashed too. |
| Rewards | Paid in CIRRAVA. The `rewardsDistributor` calls `notifyRewardAmount(amount, duration)` (1 to 365 days); the amount vests linearly into `totalAssets()`, so the share price rises and there is nothing to claim. Unvested rewards are excluded from `totalAssets()`: they can't be withdrawn or slashed until they vest. An unvested remainder is carried into the next stream. |

## Roles

| Role | Holder | Can |
|---|---|---|
| owner | `CirravaTimelock` (48h) | slash, `setParams`, `setRewardsDistributor`, transfer ownership (2-step). Everything waits 48 hours in public. |
| rewardsDistributor | Cirrava Safe (2 of 3) | add CIRRAVA rewards. It cannot withdraw or slash, but a new `notifyRewardAmount` also re-spreads any unvested remainder over the new duration. |

The 7-day cooldown is longer than the 48-hour delay, so a staker who *starts* cooling down after a slash is queued is
still staked when it runs. **A staker who was already cooling down can leave first**: if the 2-day window is open, or
opens during the 48 hours, they can withdraw before the slash, and the remaining stakers carry it. Nothing in the
contract prevents this (tested in `safety-module.test.js`). The NatSpec line "stakers cannot run ahead of a known loss"
in the deployed source is therefore too strong; it is kept as is so the source still matches the verified contract.

## Funding a reward stream (Safe)

One Safe transaction batch: `CIRRAVA.approve(SafetyModule, amount)`, then
`SafetyModule.notifyRewardAmount(amount, durationSeconds)`. Needs at least one staker.
`node scripts/safe-reward-batch.js <amount> <days>` writes it.

The planned schedule (10,000,000 CIRRAVA every 14 days, vesting over 1 day) was never started on this contract. With a
1-day payout, shares go by stake during that day, not by time staked before it, so someone could stake about 7 days
before a payout, take a share and leave inside the window. SafetyModuleV2 streams over at least 7 days instead.

## Limits to be honest about

- **Coverage is only as large as the stake**, and only to the extent CIRRAVA can be sold or handed to lenders at
  the time. It is not a guarantee and not insurance in the legal sense.
- **The cap is per call.** Several slashes can be queued; each is public for 48 hours first.
- **Not audited, not upgradeable.**
- If every staker leaves while a stream is still vesting, the rest of that stream stays in the contract.
