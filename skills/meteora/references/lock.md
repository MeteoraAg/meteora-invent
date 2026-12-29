# Meteora Lock

A lock (escrow) deposits one mint up front for one recipient: `cliffAmount` unlocks at the cliff,
then equal parts after each of `numberOfPeriods` periods of `period` seconds. The schedule and the
cancel and recipient rights are fixed at creation, and no tokens can be added.

## Schedule inputs

"Lock my team's tokens for 6 months, then monthly over 2 years", starting 2027-01-01 00:00 UTC, with
a month of 2629800 seconds (a twelfth of 365.25 days): `startTime` 1798761600, `cliffTime`
1814540400 (start + 6 months), `period` 2629800, `numberOfPeriods` 24, `cliffAmount` 0. The first
1/24 then unlocks at month 7, one period after the cliff, and the last at month 30. Confirm that
reading with the user: for a first monthly unlock at month 6 set `cliffTime` to start + 5 months,
and for a lump at month 6 set `cliffAmount`.

- `amount` includes `cliffAmount`. The rest is divided equally, and what does not divide unlocks at
  the cliff. Omit `period` and `numberOfPeriods` to unlock everything at the cliff.
- Times are Unix seconds. Set `startTime`; a past one is accepted. Periods have a fixed length, so
  unlocks drift across calendar days.

## Choose

| The user wants                                           | Command                                                 | Inputs that matter                                                           |
| -------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A lock for one wallet, or a few with their own schedules | `lock-create-escrow`, once each                         | `recipient`, `amount`, the schedule, `cancelBy`, `changeRecipientBy`         |
| Many recipients on a shared schedule, one deposit        | `lock-create-root-escrow`, then `lock-fund-root-escrow` | `recipients` file with `recipient,amount` and optionally `cliffAmount`       |
| A public name and contact emails on a lock               | `lock-create-escrow-metadata`                           | Only the creator, only once, visible to everyone                             |
| End a lock early                                         | `lock-cancel-escrow`                                    | The recipient gets what has unlocked, the creator the rest. Cannot be undone |
| Move a lock to another wallet                            | `lock-update-recipient`                                 | Signed by the party that `changeRecipientBy` allows                          |
| Recover the rent                                         | `lock-close-escrow`                                     | Creator, after a cancel or after everything is claimed                       |

Ask the user for `cancelBy` and `changeRecipientBy` (`neither`, `creator`, `recipient`, `both`).
Both default to `neither`: nobody can ever cancel the lock or move it, even if the recipient loses
the key or leaves. `cancelBy: creator` suits a grant that can be revoked.

A root escrow takes one transaction to set up and one to fund. Each lock is opened later, by anyone
with the proofs file who pays its rent. It takes one lock per wallet, one `cancelBy` and
`changeRecipientBy` for all, and no Token 2022 mint with a transfer fee. Nothing withdraws from it:
deposits leave only into the listed locks, so check the list before funding.

## Flows

One lock: run `lock-create-escrow` without `--send` to check `total`, `cliffTime`, `amountPerPeriod`
and `endTime`, then with `--send`. Keep the `escrow` of the sent run, since each run makes a new
address, and check it with `lock-get-escrow` (`status`, `claimable`, `locked`).

Many recipients (`openedLocks` of `recipients` in `lock-get-root-escrow` tracks progress):

1. `lock-create-root-escrow --send` writes the proofs file named in `proofs` (`--output` to choose
   it). A simulation writes none.
2. Back up that file at once and give it to whoever opens the locks. The chain stores only a hash of
   the list: there is no other copy, and without the file nobody can open the locks.
3. `lock-fund-root-escrow --root-escrow <rootEscrow>`, then `lock-get-root-escrow` until `funded`
   equals `total`.
4. `lock-create-escrow-from-root --proofs <file> --recipient <wallet>` for each recipient, who then
   runs `lock-claim` on its `escrow`. An unopened lock cannot be claimed or cancelled.

## SDK

`@meteora-ag/met-lock-sdk@2.0.0`, types in its `dist`. Sending is in `sdk.md`.

```ts
import { LockClient, deriveEscrow } from '@meteora-ag/met-lock-sdk';
import { generateKeyPairSigner } from '@solana/kit';

const client = new LockClient(rpc);

// One new signer per lock. It signs the creation and is not needed again.
const base = await generateKeyPairSigner();
const { instructions } = await client.createVestingEscrowV2({
  ...lock, // recipient, schedule, cancelMode and updateRecipientMode
  base,
  sender: wallet,
  tokenMint: mint,
});
const escrow = await deriveEscrow(base.address);

// Later, signed by the recipient
const claim = await client.claimV2({ escrow, recipient });
```

A root escrow. Save `locks` and `tree.proofs` before you send:

```ts
import { createRootEscrowTree, deriveRootEscrow } from '@meteora-ag/met-lock-sdk';

const tree = await createRootEscrowTree(locks);
const creation = await client.createRootEscrow({ base, payer: wallet, tokenMint: mint, ...tree });
const rootEscrow = await deriveRootEscrow(base.address, mint);
const funding = await client.fundRootEscrow({ rootEscrow, payer: wallet });
const opening = await client.createVestingEscrowFromRoot({
  ...locks[i],
  rootEscrow,
  payer: wallet,
  proof: tree.proofs[i],
});
```

Schedule amounts are base units. `claimV2` with nothing claimable succeeds and pays 0.

## Errors

- `NotPermitToDoThisAction`: the lock's mode excludes this wallet. With `neither` there is no fix.
- `InvalidMerkleProof`: wrong proofs file for this root escrow, or an edited schedule.
- `AccountNotInitialized` or insufficient funds opening from a root: run `lock-fund-root-escrow`.
