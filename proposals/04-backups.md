# Backup and restore: needs Marc

## What exists
- No backup job, export script, retention setting or restore note in the repo.
- Netlify encrypts Blobs and keeps site-wide stores across deploys ([docs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)). The docs describe no backup or point-in-time restore for Blobs (the Blobs page and one docs search were checked).
- Restore tests: none documented.

## What loss would mean
| Data | If lost | Severity |
|---|---|---|
| `user-tokens` | Users sign in again | Low, no backup needed |
| `free-sets` (PR #6) | Rebuilt at the next dashboard load | None |
| `entitlements` (PR #6) | Paying users fall back to the free plan. Stripe still has each payment, but there is no script to rebuild the records | **Medium once PR #6 is live** |
| `JWT_SECRET` and other variables | Everyone signs in again; Google values can be recreated in Google Cloud | Low |

Deleting the Netlify site would remove its stores.

## Related finding (PR #6)
**Medium: a read error counts as "not paid".** `readEntitlement` catches every error and returns nothing, so during a storage problem a paying user sees the free plan and an upgrade button, and could pay twice. `tokens.ts` already does this the right way (answers "try again").

## Proposal (needs Marc)
- A. Before taking payments: fail with "try again" when the paid record cannot be read. **Recommended.**
- B. After the first sales: a small script that rebuilds `entitlements` from Stripe's completed checkouts for the payment link (read-only on Stripe), tried once against a test store.
- C. Do not back up `user-tokens`: copies of Google tokens would add risk and little value.
