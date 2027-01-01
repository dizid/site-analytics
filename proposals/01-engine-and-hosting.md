# Engine and hosting: needs Marc

## What it is (evidence)
- There is no SQL or document database. `CLAUDE.md` ("No database"), `package.json` (no database driver).
- Server data is in **Netlify Blobs**, a managed key-value store. `netlify/functions/lib/tokens.ts:6,46`: store `user-tokens`, strong consistency, opened with `getStore` (site-wide).
- Client library: `@netlify/blobs` 10.7.13 (`package-lock.json`). The service itself has no version number to pin.
- Hosting: Netlify site `ga-analytics-app` (`CLAUDE.md`, Deployment); functions in `netlify/functions` (`netlify.toml`).
- Region: no `region` is passed, so per [Netlify's docs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/) the store is in `us-east-2` (USA). The privacy page (section 11) says data may be processed in the United States, so this is disclosed.
- Environment variables involved (names only): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `JWT_SECRET`, `ALLOWED_EMAILS`, `CF_OWNER_EMAIL`, `SITE_URL`.

## Stored data
| Where | Key | Value |
|---|---|---|
| `user-tokens` (main) | Google user ID | refresh token, access token, expiry. Records from before Nov 2026 may also hold email, name, picture until their next token refresh |
| `entitlements` (PR #6) | `user/<id>` or `email/<address>` | paid status, date, checkout ID, email, amount |
| `free-sets` (PR #6) | `<id>/<range>` | property IDs shown on the free plan |
| Browser `localStorage` | `ga4:*` | session token, analytics cache |

## Findings
1. **Medium: deploy previews and branch deploys use the live store.** Netlify's docs say site-wide stores are available in all deploy contexts. Unreviewed preview code can therefore read and overwrite real users' Google tokens (and, after PR #6, paid status). Whether a preview has the Google and session variables set was not checked.
2. **Low: `@netlify/blobs` is not a declared dependency.** Production code imports it, but it is only present because a dev dependency pulls it in (`"dev": true` in the lock file). An update of that package could change or remove it.
3. **Low: the privacy page says email, name and picture are not stored server-side**, which may be untrue for old records not refreshed since Nov 2026. Whether any exist was not checked (that needs the live store).

## Proposal (needs Marc)
- A. Use a separate store name outside production (for example `user-tokens-preview` when the deploy context is not `production`). Small code change. Production data stays where it is. Apply the same to PR #6's two stores. **Recommended before PR #6 goes live.**
- B. Add `@netlify/blobs` to `dependencies`. No behaviour change.
- C. Once, list `user-tokens` and rewrite any record that still has email, name or picture (a live write, so only with Marc's OK).
