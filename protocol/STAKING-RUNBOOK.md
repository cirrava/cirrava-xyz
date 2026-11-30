# Staking v2 runbook (Safe)

For the Cirrava Safe signers. Batches are written by `scripts/safe-staking-v2.js` and uploaded in Safe → Apps →
Transaction Builder. Nothing here needs a private key on a server.

## Once, right after deployment

1. Check `deployments/staking-v2.json`, the source on the explorer, and that the address was checked independently.
2. `node scripts/safe-staking-v2.js seed 10000`: the Safe stakes 10,000 CIRRAVA, **before the first reward**.
3. **Never start a cooldown on the Safe's stake, and never withdraw it.** It keeps the contract from ever being
   nearly empty, so the share price and the minimum stake stay sane. It earns rewards and can be slashed like any
   other stake. If a slash ever leaves it worth less than 1,000 CIRRAVA, add to it.

## Every reward cycle

1. Read `periodFinish()`. The batch reverts with "stream running" even one second early. Nothing is lost: run it again.
2. The Safe must hold the CIRRAVA. `node scripts/safe-staking-v2.js reward 10000000 14`
3. Do not notify anything on v1 (`0xd1e4…56C0`).

## A loss in the Earn vault: freeze and slash

A slash waits 48 hours in the timelock. The freeze keeps stakers in for 72 hours. **Execute between hour 48 and hour 72.**

| When | What |
|---|---|
| As soon as a loss is confirmed | Decide the total, the recovery address and the reason. Every hour before the freeze lands lets stakers with an open window leave first. |
| Hour 0 | `node scripts/safe-staking-v2.js slash <recipient> "<reason>" <amount> [<amount> ...]`, then sign and execute file 1. One transaction freezes and queues every slash. |
| Hour 0 | Publish the timelock operations and why. Write down hour 48 and hour 72 (UTC), and name who executes and who is the backup. |
| Hour 48 | Execute file 2. Anyone may execute, from any wallet. |
| Before hour 72 | Check that every slash ran and the recovery address has the CIRRAVA. |
| Hour 72 | The freeze ends. Every window it held is given back in full. |

Rules:

- **Explicit amounts**, never `type(uint256).max`: deposits made in the 48 hours raise the cap.
- Put **every** slash for one loss in the same batch. There is one freeze per 7 days, so a second loss has none.
- Each slash is at most 30% of the stake when it runs. A larger amount takes 30%, it does not fail.
- Not executed by hour 72: the stakers the freeze held can leave before it. Execute anyway if it is still needed.
- Loss was a false alarm: cancel the operations in the timelock and call `unfreeze()`. The 7 days still count.

## Moving from v1

Deposits are for yourself only, so each staker moves from their own wallet: cooldown on v1 (7 days), withdraw within the
2-day window, stake in v2. Pressing cooldown again inside an open window restarts the 7 days.
