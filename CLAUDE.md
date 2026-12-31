# Site Analytics Dashboard

Multi-user GA4 analytics dashboard with Google OAuth. Each user sees their own GA4 properties.

## Stack

- Vue 3 + TypeScript (Composition API, `<script setup>`)
- Vite 7 + @netlify/vite-plugin
- Tailwind CSS 4 (`@theme {}` in src/style.css)
- Netlify Functions (.mts, serverless)
- jose (JWT signing/verification)
- Netlify Blobs (server-side token storage)
- GA4 REST API (no gRPC SDK, no google-auth-library)

## Commands

```bash
npm run dev      # Local dev (Vite + Netlify Functions emulation via @netlify/vite-plugin)
npm run build    # TypeScript check (vue-tsc) + Vite production build + blog generation
npm run preview  # Preview production build locally
npm run test:run # Vitest unit tests (tests/*.test.ts — GA4 + Cloudflare parsing, source mixing, comparisons, formatters)
```

Do NOT use `netlify dev` — the `@netlify/vite-plugin` handles function emulation.
Do NOT add Vite proxy for `/api` routes — the plugin handles this.

## Architecture

- **No router** — single page app
- **No Pinia** — composables with module-level singletons
- **No chart library** — hand-rolled SVG sparklines
- **No database** — Netlify Blobs for tokens, localStorage cache for analytics data
- **No gRPC** — REST fetch to GA4 Data API (keeps bundle < 50MB Netlify limit)
- **Google OAuth** — authorization code flow with `analytics.readonly` scope
- **Sign-in return only in the tab that started it** (T-0636, Nov 21 2026) — `login()` puts `ga4:login-pending` (timestamp) in sessionStorage; `initAuth()` accepts `/#token=` only when that mark is under 15 min old (used once), else ignores the token and shows "wasn't started in this browser tab" (a shared link with someone's token used to sign the visitor into that person's dashboard). Any new sign-in entry point must go through `login()`, not link to `/api/oauth/authorize` directly
- **Google refuses a stored access token (401)** (T-0636) — `lib/google-access.ts` + `getValidAccessToken(sub, { rejectedToken })`: analytics and analytics-detail refresh once and retry; a revoked grant fails the refresh (tokens deleted) → 401 "sign in again". Google errors are `GoogleApiError` with the HTTP status (`lib/google-error.ts`); 429 shows a plain usage-limit message; the detail view passes Google's own message through. A cached overview with failed properties is fresh for 5 min instead of 1 h
- **Per-user GA4 access** — each user's own Google credentials, properties auto-discovered
- **Landing page prerendered at build time** (since 2026-11-11, board T-0365) — `scripts/prerender-landing.mjs` renders `src/prerender-entry.ts` (LandingPage + AppFooter, same markup as App.vue's signed-out branch) with Vue's server renderer via Vite's `ssrLoadModule` and puts it inside `dist/index.html`'s `#app`, so crawlers without JavaScript read the page (was 1 character of text). No hydration: `main.ts` mounts as before and swaps in identical markup (screenshots pixel-identical). An inline script in `index.html` hides `[data-prerendered]` when `ga4:session-jwt` is stored or the URL has `#token=`, so signed-in users never see the landing copy flash. `useAuth.ts` skips `initAuth()` under `import.meta.env.SSR`. Anything the landing page reads at setup must be SSR-safe (no window/localStorage outside functions); the build fails if the render breaks or comes out under 2,000 chars. While the pricing section lists monthly plans ("/mo", not buyable yet), the prerender leaves that section out so AI crawlers don't quote plans nobody can buy (T-0375, Chief); browsers show it after mount, and pro-tier's one-time pricing section is kept automatically. If `STORAGE_KEY` changes, change the index.html script too.
- **Cloudflare Web Analytics (optional, owner-only)** — Marc's own Cloudflare account, shown next to GA4 with a source badge. Only `CF_OWNER_EMAIL` gets data; everyone else gets an empty list (dashboard stays GA4-only). REST site list + ONE GraphQL call (`rumPageloadEventsAdaptiveGroups`) for all sites
- **Free vs paid (one-time Stripe payment)** — free: the user's 3 busiest GA4 properties in full, the rest by name only (no numbers leave the server). $19 once unlocks all. Gate is OFF until `STRIPE_PAYMENT_LINK_URL` is set. Paid status lives in Netlify Blobs, written by a Stripe webhook. No Stripe API key in this app

## Key Files

### Backend (Netlify Functions)
- `netlify/functions/analytics.mts` — GET /api/analytics — per-user GA4 data with auto-discovery
- `netlify/functions/analytics-detail.mts` — GET /api/analytics-detail — per-property pages/devices/countries
- `netlify/functions/oauth-authorize.mts` — GET /api/oauth/authorize — redirect to Google OAuth
- `netlify/functions/oauth-callback.mts` — GET /api/oauth/callback — exchange code, mint JWT
- `netlify/functions/oauth-logout.mts` — POST /api/oauth/logout — revoke tokens, cleanup
- `netlify/functions/lib/auth.ts` — validateSession() (JWT), checkAllowedEmail()
- `netlify/functions/lib/jwt.ts` — mintSessionJwt(), verifySessionJwt() using jose
- `netlify/functions/lib/tokens.ts` — Netlify Blobs storage, Google token exchange/refresh
- `netlify/functions/lib/ga4-report.ts` — pure GA4 helpers: date ranges (current + previous period), batchRunReports request shapes, response parsing
- `netlify/functions/cloudflare.mts` — GET /api/cloudflare — Cloudflare Web Analytics overview, or one site's detail with `?site=`
- `netlify/functions/lib/cf-report.ts` — pure Cloudflare helpers: UTC date ranges, owner check, GraphQL queries, response parsing
- `netlify/functions/stripe-webhook.mts` — POST /api/stripe-webhook — verifies the Stripe signature, records paid checkouts of our Payment Link
- `netlify/functions/lib/plan.ts` — pure free/paid helpers: `applyFreeLimit()` (busiest 3 in full, rest name-only), `buildUpgradeUrl()`, `paymentsEnabled()`
- `netlify/functions/lib/stripe-webhook.ts` — pure: `verifyStripeSignature()` (HMAC, 5-min tolerance), `parsePurchase()` (only our Payment Link, paid only)
- `netlify/functions/lib/entitlements.ts` — Netlify Blobs: paid accounts (`entitlements` store) and the free plan's shown sites (`free-sets` store)

### Frontend (Vue 3)
- `src/App.vue` — root component: LandingPage or Dashboard based on auth state
- `src/composables/useAnalyticsData.ts` — main data composable (fetch, cache, sort, view state)
- `src/composables/useAuth.ts` — OAuth JWT flow, localStorage persistence, user info
- `src/composables/useCache.ts` — generic localStorage TTL cache
- `src/composables/useDateRange.ts` — reactive 7d/30d/90d selection
- `src/lib/api.ts` — fetch wrapper with Bearer token + typed API methods
- `src/lib/formatters.ts` — number, bounce rate, duration formatting
- `src/lib/compare.ts` — period-over-period deltas (% / percentage points), portfolio aggregation
- `src/lib/sources.ts` — GA4/Cloudflare mixing: which metrics a source measures (`hasMetric`, "–" display), hostname pairing
- `src/lib/pricing.ts` — FREE_PROPERTY_LIMIT, PRO_PRICE_LABEL, REFUND_DAYS — the one place to change the price/limit (landing page, upgrade card and server all import it)
- `src/types/analytics.ts` — all shared TypeScript interfaces (incl. UserInfo)

### Components
- `LandingPage.vue` — signed-out marketing page (replaced the old LoginScreen)
- `SiteCard.vue` — glass morphism card per property
- `SiteTable.vue` — dense sortable table view
- `AggregateKPIs.vue` — portfolio-wide totals above the property list (GA4 only)
- `UpgradeCard.vue` — free plan: the user's hidden site names + "See all my sites · $19 once" (Stripe Payment Link)
- `CloudflareKPIs.vue` — separate totals row for Cloudflare sites (sessions = visits, pageviews)
- `SourceBadge.vue` — "GA4" / "Cloudflare" label, only shown when Cloudflare sites are in the list
- `PropertyDetail.vue` — single-property breakdown (pages, devices, countries)
- `DashboardHeader.vue` — title, date pills, view toggle, refresh, user avatar + logout
- `DateRangePicker.vue` — 7d / 30d / 90d pill selector
- `Sparkline.vue` — SVG trend line
- `StatBadge.vue` — single metric display
- `LoadingSkeleton.vue` — pulse skeleton cards during loading
- `ErrorBanner.vue` — error display with retry button
- `AppFooter.vue` — footer with privacy/terms links

## Environment Variables

```
GOOGLE_CLIENT_ID      # Google OAuth 2.0 client ID
GOOGLE_CLIENT_SECRET  # Google OAuth 2.0 client secret
JWT_SECRET            # Random 64-char hex string (openssl rand -hex 32)
SITE_URL              # Base URL, no trailing slash (e.g. https://statpilot.mom)
ALLOWED_EMAILS        # Comma-separated email allowlist (empty = allow all authenticated users)

# Optional — Cloudflare Web Analytics (server-side only, never in the client bundle)
CLOUDFLARE_API_TOKEN  # Token with Account Analytics: Read (+ Account Settings: Read to list sites without traffic)
CLOUDFLARE_ACCOUNT_ID # Cloudflare account that owns the Web Analytics sites
CF_OWNER_EMAIL        # The only email that sees Cloudflare data; unset = nobody

# Optional — one-time payment (unset STRIPE_PAYMENT_LINK_URL = no paywall, everyone sees every site)
STRIPE_PAYMENT_LINK_URL # https://buy.stripe.com/... — one-time price; after-payment redirect https://statpilot.mom/?upgraded=1
STRIPE_PAYMENT_LINK_ID  # plink_... — the webhook ignores every other checkout on the Stripe account
STRIPE_WEBHOOK_SECRET   # whsec_... — signing secret of the endpoint https://statpilot.mom/api/stripe-webhook (events: checkout.session.completed, checkout.session.async_payment_succeeded)
```

Unset token/account ID → dashboard is exactly GA4-only, plus a one-line hint for the owner.

## API Endpoints

- `GET /api/oauth/authorize` — redirects to Google OAuth consent screen
- `GET /api/oauth/callback?code=&state=` — exchanges code, stores tokens, mints JWT, redirects to `/#token=<jwt>`
- `POST /api/oauth/logout` — header `Authorization: Bearer <jwt>`, revokes tokens
- `GET /api/analytics?days=7d|30d|90d` — header `Authorization: Bearer <jwt>`, returns ReportResponse
- `GET /api/analytics-detail?property=<id>&days=7d|30d|90d` — header `Authorization: Bearer <jwt>`, returns DetailResponse (top 10 pages, device breakdown, top 10 countries). `property` is required — a missing param returns 400.
- `GET /api/cloudflare?days=7d|30d|90d` — header `Authorization: Bearer <jwt>`, returns CloudflareReportResponse (PropertyResults with `source: 'cloudflare'`, id `cloudflare:<siteTag>`, plus an owner-only `notice`). Non-owners: 200 with an empty list
- `GET /api/cloudflare?site=cloudflare:<siteTag>&days=…` — DetailResponse for one site (pages, referrers, countries, devices). Non-owner 404, bad site 400
- `POST /api/stripe-webhook` — Stripe only. Bad signature 400; env missing 503 (Stripe retries); other products' checkouts 200 `ignored`
- With payments on, `/api/analytics` adds `plan: { tier, lockedProperties, upgradeUrl }`; `/api/analytics-detail` returns 402 for a free user's locked site

## Free vs Paid

- Free set = top 3 by sessions in the requested range (failed properties last). Saved to Blobs `free-sets/<sub>/<range>` on each overview call (strong consistency); deleted on logout
- Upgrade link = Payment Link + `?client_reference_id=<google sub>`. Webhook writes `entitlements/user/<sub>`, or `entitlements/email/<email>` only when the link was opened without the ID
- After paying, Stripe redirects to `/?upgraded=1` → `confirmUpgrade()` clears the cached reports and refetches until the plan is pro (~20 s max)
- Grant by hand: `netlify blobs:set entitlements user/<sub> '{"tier":"pro","paidAt":"…","checkoutSessionId":"manual","email":null,"amountTotal":null,"currency":null}'`. Refund = delete `user/<sub>` or `email/<email>`, whichever exists
- The owner (Marc) needs a manual grant before payments are switched on, or his own dashboard shows 3 sites

## Cloudflare Web Analytics

- Dataset `rumPageloadEventsAdaptiveGroups`: `count` = pageviews, `sum.visits` = visits. Filter `bot: 0`, UTC dates, ranges end yesterday like GA4
- Mapping onto the shared columns: visits → `sessions`, pageviews → `screenPageViews`. The GA4-only metrics are 0 placeholders — always go through `hasMetric()` / `displayMetric()` in `src/lib/sources.ts` (shows "–")
- Account limits (GraphQL `settings` node): max 93 days per query node, 184 days retention → current and previous period are separate aliased nodes
- Site list `GET /accounts/{id}/rum/site_info/list` needs **Account Settings: Read**. The current token only has Account Analytics: Read, so it returns 403 and the function falls back to sites seen in the traffic data (sites with zero traffic in both periods don't show)
- Same hostname on GA4 + Cloudflare → `pairByHost()` puts them next to each other (GA4 first); in the card grid `pairStartIds()` starts a new row so the pair sits side by side. Never summed
- Frontend: separate list + cache key `ga4:v4:cf:<userId>:<range>`; a Cloudflare failure only sets the one-line notice, never the GA4 error banner

## Conventions

- TypeScript strict mode
- No console.log in production (console.error for server-side logging only)
- Secrets in .env only, never hardcoded
- Mobile-first, dark mode default
- Glass morphism UI pattern (bg-white/5 backdrop-blur-sm border-white/10)
- Tailwind CSS 4 with `@theme {}` tokens in src/style.css
- Font: Outfit, self-hosted via `@fontsource-variable/outfit` (imported in `src/main.ts`, T-0636). Don't re-add Google Fonts: the CSP allows fonts from 'self' only
- **Phone/keyboard rules (T-0636, Nov 22 2026)**: property cards and table rows open on click anywhere, and keyboard users reach them through a `<button>` around the name inside the heading (no own `@click`: Enter/Space fire a click that bubbles to the card's handler; the card shows `has-[button:focus-visible]:ring-2`). A new clickable card/row needs the same, a plain `div @click` can't be reached by Tab. Small links get a 24 px tap height without moving anything: flex items `py-1 -my-1`, inline links in running footers `py-[5px]` (inline padding moves no text), static pages `padding: 4px 0; margin: -4px 0` on inline-block links. KPI numbers are `<p>`, not headings (outline: h1 Properties → h2 property names → h3 detail sections). Hover lifts are `motion-safe:` only. Landing, blog, privacy, terms and 404 each have one `<main>`. Internal links go to `/blog/` (with the slash; `/blog` is a 301)
- **Round 7 (T-0636, Nov 25 2026)**: opening a property scrolls to the top of the detail and focuses its name (`PropertyDetail` onMounted, `h2 tabindex=-1`); back puts the list at its old scroll position with focus on that property's button (`App.vue` watcher on `!!selectedProperty`, cards/rows carry `data-property-id`). The sticky header sets `scroll-padding-top` on `<html>` to its own height + 8 px (ResizeObserver; removed on sign-out) so Tab/Shift+Tab never park focus under it. The user menu is teleported to `<body>`: opening it moves focus to "Sign out"; Escape/Tab/Shift+Tab close it and continue from the avatar (`aria-expanded`). KPI value rows are `flex-wrap gap-x-2` (big totals + badge wrap on 320 px instead of spilling); long emails in text need `wrap-break-word`. Test scripts: `/tmp/sp7/phone.mjs` (widths 320-1024, box-spill, covered buttons, KB=1 keyboard), `/tmp/sp7/menu.mjs`, `/tmp/sp7/probe.mjs`
- **Round 8 (T-0636, Dec 7 2026): phone Back in a property's detail.** The detail isn't a page (no router), so the phone's Back button used to leave StatPilot (back to Google's sign-in or the previous site). `App.vue`: opening a property from a card/row (`openProperty`) adds one history step with the same URL and `history.state = { statpilotDetail: <propertyId> }`; `popstate` hides the detail when the step's id isn't the open property's (Back) and reopens it on Forward. The in-page back/home buttons (`closeProperty`) call `history.back()` when that step is there, so steps never pile up; a date-range switch re-selects through `selectProperty` directly (no step). A reload on a detail step clears the id (`replaceState`). The user menu closes on `popstate` too (it stayed open over the list with focus outside it). A new way to open a property must go through `openProperty`, a new way out through `closeProperty`. Known, left as is: after signing out from inside a detail, the first Back stays on the landing page and the browser scrolls it to where the list was; the second Back leaves. Sideways phones (667x375, 740x360, 568x320): nothing cut or too wide, keyboard clean, but the sticky header is 139 px (37-43 % of the screen); making it shorter or not sticky there is a layout change (needs a mockup). Test scripts: `~/AI-COMPANY/output/T-0636-statpilot8-scripts/` (`phone.mjs` with WxH sizes + CUT check, `menu.mjs`, `behave.mjs` Back/Forward)
- Competitor facts (landing comparison table + the comparison blog post): only prices copied from the vendor's own pricing page, with the check date shown; last checked 2026-11-20 (T-0636). No guessed rows (setup times etc.)
- Composables use module-level singletons (state declared outside the exported function)
- GA4 endDate is always `"yesterday"` (today's data is partial)
- JWT signed with HS256, 24h expiry
- Google tokens stored server-side in Netlify Blobs (keyed by Google user ID)
- CSRF protection via httpOnly state cookie during OAuth flow

## Auth Flow

1. User clicks "Sign in with Google" → GET /api/oauth/authorize
2. Server sets CSRF state cookie, redirects to Google OAuth
3. User grants email + analytics.readonly permissions
4. Google redirects to /api/oauth/callback with authorization code
5. Server validates state, exchanges code for tokens, refuses an account whose email Google hasn't verified (`email_verified` in the id_token, `#error=email_unverified`; T-0636 Nov 21 2026: the email decides ALLOWED_EMAILS and the owner-only Cloudflare data), checks email allowlist
6. Stores refresh token in Netlify Blobs, mints 24h JWT
7. Redirects to /#token=<jwt> (fragment — never sent to server/logs)
8. Frontend reads hash, stores JWT in localStorage, clears hash

## Data Flow

1. Frontend sends GET /api/analytics with Authorization: Bearer <jwt>
2. Server validates JWT → gets user ID → reads refresh token from Netlify Blobs
3. Refreshes Google access token if expired (5-min buffer)
4. Auto-discovers user's GA4 properties via Admin API (accountSummaries)
5. Fans out REST requests to GA4 runReport per property (batches of 10)
6. Each property gets ONE batchRunReports call with 3 reports: daily trend, totals (current + previous period, no dimensions), top-5 traffic sources. Headline numbers come from the totals report — never sum activeUsers across days (users aren't additive)
7. Response cached in localStorage (namespaced by user ID, versioned prefix `ga4:v4` — bump when the data shape/meaning changes). Stale-while-revalidate: <1h old and same day = fresh; otherwise shown immediately and refetched in the background; hard expiry 24h

## GCP Setup

- Project: `statpilot-mom-ga4` (project number: `329396622222`)
- OAuth client: "StatPilot Web" (under Google Auth Platform → Clients) — shared with other Dizid apps (googlesearchconsole.netlify.app, local dev variants); don't remove their redirect URIs
- OAuth consent screen: External, Testing mode — test user `glaswerk@gmail.com` must stay listed under Audience
- Required APIs: Google Analytics Data API, Google Analytics Admin API (enabled on `statpilot-mom-ga4`, not the old project)
- OAuth scopes: openid, email, profile, analytics.readonly
- Authorized redirect URIs:
  - `https://statpilot.mom/api/oauth/callback`
  - `http://localhost:5173/api/oauth/callback`

**History:** the original project (`fluid-b6251`, #215702319746) was permanently deleted by Google — confirmed via Cloud Resource Manager API, not just the OAuth client. Its OAuth client was also auto-deleted for 6 months of inactivity before that (Google deletes inactive OAuth clients after 6 months; see the warning banner on any client's detail page in Google Auth Platform). Migrated to `statpilot-mom-ga4` on 2026-08-15 using a pre-existing client there. Credentials for `statpilot-mom-ga4` are in the gitignored `dev.md`.

## Deployment

- Production URL: `https://statpilot.mom`
- Netlify site: `ga-analytics-app` (ID: `2290a935-eef6-4cee-8611-eaed351f9ffa`)
- GitHub repo: `https://github.com/dizid/site-analytics.git`
- **IndexNow** (since 2026-11-11, T-0371): key file `public/87ccd8ce9a2249fa84889e943460b3c0.txt` (public by design). After a production deploy that adds or changes pages: `npm run indexnow -- /blog/<slug>` (only those pages) or `npm run indexnow` (every URL in the live sitemap). It refuses to submit until the key file is live.
- **Unknown URLs** (since 2026-11-11, T-0401): the last rule in `netlify.toml` serves `public/404.html` with status 404 (was the landing page with 200 = soft 404s). The app has no client-side routes; a new top-level path needs its own rule above the catch-all.
- **Blog** (markdown in `content/blog/`, built by `scripts/build-blog.mjs` with BlogPosting JSON-LD since T-0398): a new post must also be added by hand to `public/sitemap.xml` and `public/llms.txt` (## Guides), then `npm run indexnow -- /blog/<slug>/` after the deploy. **Related guides** (T-0636, Nov 21 2026): each post's frontmatter has `related: ["slug", "slug", "slug"]` (3 hand-picked posts, shown as a "Related guides" list under the post); a slug that doesn't exist fails the build. Long words (20+ characters) in inline code and link text get `<wbr>` after `.`/`/`/`_` at build time (`softBreaks()`, T-0636: an API name made the retention post wider than a 320 px phone); `.article` also has `overflow-wrap: break-word` as a last resort. A new post needs its own `related:` line and should be added to 1-3 older posts' lists so it isn't an orphan. The blog index has OG/Twitter tags + Blog JSON-LD listing every post. While sign-in is invite-only, end posts with the early-access invite line (Chief pick T-0385) and don't offer the monthly plans (T-0375).
- Local dev port: `5173` (Vite default)
- Cloudflare account ID: `1a3afa040196e3ae86cb84c0ef5c5dee` (`CLOUDFLARE_API_TOKEN` is a user API token, set in Netlify 2026-10-20; copy in gitignored `dev.md`)
- **Own GA4 tag** (T-0704): measurement ID `G-TBRRSSBEWV`, property `567000186` (StatPilot), stream `16469164978`, account dizid (`285785`). Same gtag snippet in `index.html`, `public/*.html` and both templates in `scripts/build-blog.mjs`; the inline config is one identical line so one CSP hash in `netlify.toml` covers all pages. Changing it → new hash (`node scripts/csp-hash.mjs` after a build).
