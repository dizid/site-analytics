# Tenant isolation: needs Marc

A "tenant" here is one Google account. There are no tables; each row below is a store or data set.

| Data | Tenant identifier | Enforced in code |
|---|---|---|
| `user-tokens` | key = `sub` | Yes. `sub` comes only from a signature-checked JWT (`lib/auth.ts` validateSession, `lib/jwt.ts`, HS256 pinned) or from Google's token reply at sign-in (`oauth-callback.mts`). Never from a request parameter |
| GA4 reports (not stored) | user's own Google token | Yes. `analytics-detail.mts` takes `property` from the request (format checked), but Google refuses properties the token has no access to |
| Cloudflare data (owner's own) | `CF_OWNER_EMAIL` | Yes. `cloudflare.mts`: non-owners get an empty list, or 404 on detail. Verified Google email only |
| `entitlements` (PR #6) | `user/<sub>`, fallback `email/<address>` | Yes. Written only by the webhook after a signature check; read with the session's `sub` and verified email |
| `free-sets` (PR #6) | `<sub>/<range>` | Yes. Same session `sub` |
| Browser cache | `ga4:<sub>:<range>`, `ga4:cf:<sub>:<range>`, `ga4:detail:<sub>:...` | Yes, by user ID. Logout removes all `ga4:*` |

No way for one user to read another user's data was found on `main`. (Preview deploys are a separate issue, see 01.)

## Findings
1. **Low: cached analytics stay in the browser when a session expires** (only the session token is removed: `src/lib/api.ts`, `useAuth.ts`). On a shared computer they remain readable in developer tools; they are ignored after 6 or 24 hours but only removed when next read or at logout. The app never shows them to a different account.
2. **Low: the session token stays valid up to 24 h after logout** on other devices. Data calls then fail because the stored Google tokens are gone, but the owner-only Cloudflare call does not read them, so it keeps working until expiry.
3. **Low (PR #6): an `email/` paid record unlocks whoever signs in with that address.** Intended (only used when the checkout had no user ID); a buyer who typed a different email at checkout would stay on the free plan.

## Proposal (needs Marc)
- On session expiry, clear `ga4:*` the same way logout does. Small change, optional.
- Security questions outside data storage belong to T-1201 (StatPilot security review).
