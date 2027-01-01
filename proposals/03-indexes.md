# Indexes: needs Marc

Netlify Blobs has no indexes. Every server read is a direct lookup by key.

| Query | Where | Key | Index needed |
|---|---|---|---|
| Read tokens on each data request | `lib/tokens.ts` readUserTokens | user ID | No |
| Save / delete tokens | storeUserTokens, deleteUserTokens | user ID | No |
| Is this user paid (PR #6) | `lib/entitlements.ts` getTier | `user/<id>`, then `email/<address>` | No |
| Free-plan site list (PR #6) | getFreeSet, saveFreeSet | `<id>/<range>` | No |

- No code lists or scans a store.
- **Nothing to add or remove.**
- One gap for manual work (PR #6): a refund is revoked by hand by user ID or email. Starting from a Stripe payment, the user ID is on the checkout session (`client_reference_id`), so no reverse index is needed.
