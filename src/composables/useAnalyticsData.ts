/**
 * useAnalyticsData.ts
 * Main data composable — orchestrates fetching, caching, sorting, and view state.
 * Module-level singleton so state is shared across all components that call this.
 *
 * Cache keys are namespaced by user ID so different Google accounts never
 * see each other's cached data: `ga4:<userId>:<dateRange>`.
 *
 * Cloudflare Web Analytics sites are fetched and cached separately
 * (`ga4:v4:cf:<userId>:<dateRange>`) so a Cloudflare failure never touches
 * the GA4 data, and GA4 totals stay GA4-only. Both are merged for the list.
 */

import { ref, computed, watch, readonly } from 'vue'
import type { ComputedRef } from 'vue'
import type {
  DateRange,
  PeriodTotals,
  PlanInfo,
  PropertyResult,
  PropertyDetail,
  SortColumn,
  SortDirection,
  ViewMode,
} from '../types/analytics'
import { api } from '../lib/api'
import { useCache, CACHE_TTL_6H, CACHE_TTL_24H } from './useCache'
import { useDateRange } from './useDateRange'
import { useAuth } from './useAuth'
import { aggregateTotals, comparablePrevious } from '../lib/compare'
import { metricOrNull, pairByHost, pairStartIds, sourceOf } from '../lib/sources'

const VIEWMODE_STORAGE_KEY = 'ga4:viewMode'

// Bump the version when the cached data shape or meaning changes, so old
// entries are ignored instead of served stale (v2: deduplicated users,
// v3: previous-period totals, v4: free plan shows a subset + plan info).
// Must stay under `ga4:` so logout still wipes it.
const CACHE_PREFIX = 'ga4:v4'

// ---------------------------------------------------------------------------
// Singleton state — declared outside the function so all callers share it
// ---------------------------------------------------------------------------

const properties = ref<PropertyResult[]>([])
const isLoading = ref(false)
// True while cached data is shown and a background refetch is in flight
const isRefreshing = ref(false)
const error = ref<string | null>(null)
const lastFetchedAt = ref<string | null>(null)
// Free vs paid — null while payments aren't switched on (everyone sees all sites)
const plan = ref<PlanInfo | null>(null)
// True once the account turned paid right after a Stripe checkout redirect
const justUpgraded = ref(false)

// Cloudflare sites — always empty for anyone but the Cloudflare owner
const cfProperties = ref<PropertyResult[]>([])
// One-line setup/error hint for the owner (missing env vars, API failure)
const cfNotice = ref<string | null>(null)
const isCfLoading = ref(false)

// Restore persisted view mode from localStorage, default to 'cards'
const storedViewMode = localStorage.getItem(VIEWMODE_STORAGE_KEY)
const viewMode = ref<ViewMode>(
  storedViewMode === 'table' || storedViewMode === 'cards'
    ? storedViewMode
    : 'cards',
)

const sortColumn = ref<SortColumn>('sessions')
const sortDirection = ref<SortDirection>('desc')

// Detail view state
const selectedProperty = ref<PropertyResult | null>(null)
const propertyDetail = ref<PropertyDetail | null>(null)
const isDetailLoading = ref(false)
const detailError = ref<string | null>(null)

// Grab shared instances (these are singletons themselves)
const cache = useCache()
const { dateRange } = useDateRange()
const { getUserId } = useAuth()

// ---------------------------------------------------------------------------
// Cache key helpers
// ---------------------------------------------------------------------------

/**
 * Returns the namespaced cache key for the current user + date range.
 * Falls back to a generic key if the user ID is unavailable (shouldn't happen
 * in practice since analytics is only fetched while authenticated).
 */
function getCacheKey(range: DateRange = dateRange.value): string {
  const userId = getUserId()
  return userId ? `${CACHE_PREFIX}:${userId}:${range}` : `${CACHE_PREFIX}:${range}`
}

/** Same as getCacheKey, for the Cloudflare report. */
function getCfCacheKey(): string {
  const userId = getUserId()
  return userId ? `${CACHE_PREFIX}:cf:${userId}:${dateRange.value}` : `${CACHE_PREFIX}:cf:${dateRange.value}`
}

/**
 * On first use, remove any legacy un-namespaced cache entries from the old
 * password-auth system (e.g. `ga4:7d`, `ga4:30d`, `ga4:90d`) so they don't
 * waste localStorage space or cause confusion.
 */
function cleanLegacyCacheKeys(): void {
  const legacy = ['ga4:7d', 'ga4:30d', 'ga4:90d']
  legacy.forEach((key) => localStorage.removeItem(key))
  // v3 reports (before the free plan) — would otherwise sit there until they expire
  Object.keys(localStorage)
    .filter((key) => key.startsWith('ga4:v3:'))
    .forEach((key) => localStorage.removeItem(key))
}

// ---------------------------------------------------------------------------
// Computed
// ---------------------------------------------------------------------------

// GA4 properties + Cloudflare sites, as shown in the list
const allProperties: ComputedRef<PropertyResult[]> = computed(() => [
  ...properties.value,
  ...cfProperties.value,
])

const sortedProperties: ComputedRef<PropertyResult[]> = computed(() => {
  const sorted = [...allProperties.value].sort((a, b) => {
    const col = sortColumn.value
    const dir = sortDirection.value === 'asc' ? 1 : -1

    if (col === 'name') {
      // Alphabetical sort by displayName
      return a.displayName.localeCompare(b.displayName) * dir
    }

    // Metric sort — null metrics (errored properties, or metrics the source
    // doesn't measure, e.g. users on Cloudflare) always go to the bottom
    const aVal = metricOrNull(a, col)
    const bVal = metricOrNull(b, col)

    if (aVal === null && bVal === null) return 0
    if (aVal === null) return 1   // a sinks to bottom regardless of direction
    if (bVal === null) return -1  // b sinks to bottom regardless of direction

    return (aVal - bVal) * dir
  })

  // Same hostname on GA4 and Cloudflare (mid-migration) → show them side by side
  return pairByHost(sorted)
})

// First card of each GA4 + Cloudflare pair — the card grid starts a new row there
const pairStarts: ComputedRef<Set<string>> = computed(() => pairStartIds(sortedProperties.value))

const successCount: ComputedRef<number> = computed(
  () => allProperties.value.filter((p) => p.metrics !== null).length,
)

// Source badges only matter once Cloudflare sites are mixed into the list
const showSource: ComputedRef<boolean> = computed(() => cfProperties.value.length > 0)

const errorCount: ComputedRef<number> = computed(
  () => properties.value.filter((p) => p.error !== null).length,
)

const totalSessions: ComputedRef<number> = computed(() =>
  properties.value.reduce((sum, p) => sum + (p.metrics?.sessions ?? 0), 0),
)

// Total active users across all properties
const totalUsers: ComputedRef<number> = computed(() =>
  properties.value.reduce((sum, p) => sum + (p.metrics?.activeUsers ?? 0), 0),
)

// Session-weighted average bounce rate across all properties
const avgBounceRate: ComputedRef<number> = computed(() => {
  const valid = properties.value.filter(p => p.metrics)
  if (valid.length === 0) return 0
  const sessions = valid.reduce((s, p) => s + p.metrics!.sessions, 0)
  if (sessions === 0) return 0
  return valid.reduce((s, p) => s + (p.metrics!.bounceRate * p.metrics!.sessions), 0) / sessions
})

// Session-weighted average session duration across all properties
const avgDuration: ComputedRef<number> = computed(() => {
  const valid = properties.value.filter(p => p.metrics)
  if (valid.length === 0) return 0
  const sessions = valid.reduce((s, p) => s + p.metrics!.sessions, 0)
  if (sessions === 0) return 0
  return valid.reduce((s, p) => s + (p.metrics!.averageSessionDuration * p.metrics!.sessions), 0) / sessions
})

/**
 * Portfolio totals for the previous period, for % change on the KPIs.
 * Null unless every loaded property has previous-period data to compare.
 */
function previousTotalsOf(list: PropertyResult[]): PeriodTotals | null {
  const previous = list
    .filter((p) => p.metrics)
    .map((p) => p.metrics!.previous)
  if (previous.length === 0 || previous.some((p) => !p)) return null
  return comparablePrevious(aggregateTotals(previous as PeriodTotals[]))
}

const previousAggregate: ComputedRef<PeriodTotals | null> = computed(() =>
  previousTotalsOf(properties.value),
)

// Cloudflare totals — kept apart from the GA4 KPIs, never mixed.
// Only sessions (= visits) and screenPageViews (= pageviews) are meaningful.
const cfTotals: ComputedRef<PeriodTotals | null> = computed(() => {
  const loaded = cfProperties.value.filter((p) => p.metrics).map((p) => p.metrics!)
  return loaded.length > 0 ? aggregateTotals(loaded) : null
})

const cfPreviousTotals: ComputedRef<PeriodTotals | null> = computed(() =>
  previousTotalsOf(cfProperties.value),
)

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

// Monotonic counter to discard stale responses from superseded requests
let fetchId = 0

// Cached reports younger than this are shown without a background refetch.
const CACHE_FRESH_MS = 60 * 60 * 1000
// A report where some properties failed (often temporary: Google's usage
// limit, a timeout) stays fresh only this long, so the error doesn't stick
// for an hour unless the user presses Refresh.
const CACHE_FRESH_WITH_ERRORS_MS = 5 * 60 * 1000

/**
 * A cached report is fresh when it is under an hour old (5 minutes if any
 * property in it failed) AND from today — GA4 ranges end "yesterday", so
 * yesterday's cache covers a shifted window.
 */
function isFresh(cachedAt: number, hasErrors = false): boolean {
  const age = Date.now() - cachedAt
  const maxAge = hasErrors ? CACHE_FRESH_WITH_ERRORS_MS : CACHE_FRESH_MS
  return age < maxAge && new Date(cachedAt).toDateString() === new Date().toDateString()
}

/**
 * In the detail view the overview comes from selectedProperty, so point it at
 * the matching object in the latest report (keeps it in sync after refreshes).
 */
function syncSelectedProperty(): void {
  const current = selectedProperty.value
  if (!current) return
  const fresh = allProperties.value.find((p) => p.propertyId === current.propertyId)
  if (fresh) selectedProperty.value = fresh
}

type CachedReport = { properties: PropertyResult[]; generatedAt: string; plan?: PlanInfo | null }
type CachedCfReport = { properties: PropertyResult[]; notice: string | null }

/**
 * Loads the report for the current date range (stale-while-revalidate):
 * - fresh cache  → show it, done
 * - stale cache  → show it immediately, refetch silently in the background
 * - no cache     → clear the list (skeletons, never the previous range's
 *                  numbers under the new range's label) and fetch
 * - force        → keep current data visible, fetch with loading state
 */
async function fetchGa4Report(force = false): Promise<void> {
  // Remove old un-namespaced cache entries from the password-auth era
  cleanLegacyCacheKeys()

  const cacheKey = getCacheKey()
  // Every call supersedes earlier in-flight requests — including cache hits,
  // so a slow response for another range can't overwrite what's shown now.
  const myFetchId = ++fetchId
  let background = false

  if (!force) {
    const cached = cache.getEntry<CachedReport>(cacheKey)
    if (cached !== null) {
      properties.value = cached.data.properties
      plan.value = cached.data.plan ?? null
      lastFetchedAt.value = cached.data.generatedAt
      syncSelectedProperty()
      error.value = null
      isLoading.value = false
      const hasErrors = cached.data.properties.some((p) => p.error !== null)
      if (isFresh(cached.cachedAt, hasErrors)) {
        isRefreshing.value = false
        return
      }
      background = true
    } else {
      properties.value = []
    }
  }

  if (background) {
    isRefreshing.value = true
    isLoading.value = false
  } else {
    isLoading.value = true
    isRefreshing.value = false
    error.value = null
  }

  try {
    const response = await api.getReport(dateRange.value)

    // Cache even if superseded — the key belongs to the range it was fetched for
    cache.set(
      cacheKey,
      { properties: response.properties, generatedAt: response.generatedAt, plan: response.plan ?? null },
      CACHE_TTL_24H,
    )

    // Discard if a newer fetch was triggered while we were awaiting
    if (myFetchId !== fetchId) return

    properties.value = response.properties
    plan.value = response.plan ?? null
    lastFetchedAt.value = response.generatedAt
    syncSelectedProperty()
  } catch (err) {
    // Discard errors from superseded requests; background failures stay
    // silent because the (under 24h old) cached data is still on screen
    if (myFetchId !== fetchId || background) return

    error.value =
      err instanceof Error
        ? err.message
        : 'Failed to load analytics data. Please try again.'
  } finally {
    // Only clear loading if this is still the latest request
    if (myFetchId === fetchId) {
      isLoading.value = false
      isRefreshing.value = false
    }
  }
}

// Separate counter: GA4 and Cloudflare requests don't supersede each other
let cfFetchId = 0

/**
 * Loads the Cloudflare sites for the current date range, with the same
 * stale-while-revalidate rules as the GA4 report. Failures only set the
 * one-line notice — they never raise the GA4 error banner. Only the owner
 * can get an error (everyone else gets an empty list from the server).
 */
async function fetchCloudflareReport(force = false): Promise<void> {
  const cacheKey = getCfCacheKey()
  const myFetchId = ++cfFetchId

  if (!force) {
    const cached = cache.getEntry<CachedCfReport>(cacheKey)
    if (cached !== null) {
      cfProperties.value = cached.data.properties
      cfNotice.value = cached.data.notice
      syncSelectedProperty()
      if (isFresh(cached.cachedAt)) {
        isCfLoading.value = false
        return
      }
    } else {
      cfProperties.value = []
    }
  }

  isCfLoading.value = true

  try {
    const response = await api.getCloudflareReport(dateRange.value)
    const entry: CachedCfReport = {
      properties: response.properties,
      notice: response.notice ?? null,
    }

    // Cache even if superseded — the key belongs to the range it was fetched for
    cache.set(cacheKey, entry, CACHE_TTL_24H)

    if (myFetchId !== cfFetchId) return

    cfProperties.value = entry.properties
    cfNotice.value = entry.notice
    syncSelectedProperty()
  } catch (err) {
    if (myFetchId !== cfFetchId) return
    const message = err instanceof Error ? err.message : 'request failed'
    cfNotice.value = message.startsWith('Cloudflare') ? message : `Cloudflare: ${message}`
  } finally {
    if (myFetchId === cfFetchId) isCfLoading.value = false
  }
}

/** Loads GA4 and Cloudflare in parallel; each handles its own errors. */
async function fetchReport(force = false): Promise<void> {
  await Promise.all([fetchGa4Report(force), fetchCloudflareReport(force)])
}

// After paying, the webhook usually lands within seconds; stop asking after ~20s
const UPGRADE_CHECKS = 6
const UPGRADE_CHECK_INTERVAL_MS = 3000

/**
 * Called after the Stripe checkout redirects back (?upgraded=1): drops the
 * cached free-plan reports of every range, then refetches until the webhook
 * has marked the account paid. If it takes longer, a later refresh picks it up.
 */
async function confirmUpgrade(): Promise<void> {
  for (const range of ['7d', '30d', '90d'] as const) cache.invalidate(getCacheKey(range))
  await fetchReport(true)
  for (let check = 1; check < UPGRADE_CHECKS && plan.value?.tier === 'free'; check++) {
    await new Promise((resolve) => setTimeout(resolve, UPGRADE_CHECK_INTERVAL_MS))
    await fetchGa4Report(true)
  }
  justUpgraded.value = plan.value?.tier === 'pro'
}

function setViewMode(mode: ViewMode): void {
  viewMode.value = mode
  localStorage.setItem(VIEWMODE_STORAGE_KEY, mode)
}

function setSortColumn(column: SortColumn): void {
  if (column === sortColumn.value) {
    // Toggle direction when the user clicks the already-active column
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc'
  } else {
    sortColumn.value = column
    // Name sorts ascending by default; metrics sort descending (highest first)
    sortDirection.value = column === 'name' ? 'asc' : 'desc'
  }
}

async function refresh(): Promise<void> {
  return fetchReport(true)
}

// Monotonic counter to discard stale detail responses (e.g. rapid range switching)
let detailFetchId = 0

async function selectProperty(property: PropertyResult): Promise<void> {
  const myDetailFetchId = ++detailFetchId
  selectedProperty.value = property
  propertyDetail.value = null
  detailError.value = null
  isDetailLoading.value = true

  const userId = getUserId()
  const cacheKey = `${CACHE_PREFIX}:detail:${userId}:${property.propertyId}:${dateRange.value}`

  const cached = cache.get<PropertyDetail>(cacheKey)
  if (cached) {
    propertyDetail.value = cached
    isDetailLoading.value = false
    return
  }

  try {
    const response = sourceOf(property) === 'cloudflare'
      ? await api.getCloudflareDetail(property.propertyId, dateRange.value)
      : await api.getPropertyDetail(property.propertyId, dateRange.value)
    cache.set(cacheKey, response.detail, CACHE_TTL_6H)
    if (myDetailFetchId !== detailFetchId) return
    propertyDetail.value = response.detail
  } catch (err) {
    if (myDetailFetchId !== detailFetchId) return
    detailError.value = err instanceof Error ? err.message : 'Failed to load details'
  } finally {
    if (myDetailFetchId === detailFetchId) {
      isDetailLoading.value = false
    }
  }
}

/** Re-requests the detail breakdowns for the open property (after an error). */
async function retryDetail(): Promise<void> {
  if (selectedProperty.value) await selectProperty(selectedProperty.value)
}

function deselectProperty(): void {
  selectedProperty.value = null
  propertyDetail.value = null
  detailError.value = null
}

// ---------------------------------------------------------------------------
// Watchers
// ---------------------------------------------------------------------------

// Re-fetch whenever the user changes the date range. fetchReport re-points
// selectedProperty at the new range's data; then reload the detail breakdowns.
watch(dateRange, async () => {
  await fetchReport()
  if (selectedProperty.value) {
    selectProperty(selectedProperty.value)
  }
})

// ---------------------------------------------------------------------------
// Composable
// ---------------------------------------------------------------------------

export function useAnalyticsData() {
  return {
    // State (readonly to prevent accidental external mutation)
    properties: readonly(properties),
    isLoading: readonly(isLoading),
    isRefreshing: readonly(isRefreshing),
    error: readonly(error),
    lastFetchedAt: readonly(lastFetchedAt),
    plan: readonly(plan),
    justUpgraded: readonly(justUpgraded),
    viewMode: readonly(viewMode),
    sortColumn: readonly(sortColumn),
    sortDirection: readonly(sortDirection),

    // Cloudflare state
    cfNotice: readonly(cfNotice),
    isCfLoading: readonly(isCfLoading),

    // Computed
    sortedProperties,
    pairStarts,
    successCount,
    errorCount,
    totalSessions,
    totalUsers: readonly(totalUsers),
    avgBounceRate: readonly(avgBounceRate),
    avgDuration: readonly(avgDuration),
    previousAggregate,
    showSource,
    cfTotals,
    cfPreviousTotals,

    // Detail view state
    selectedProperty: readonly(selectedProperty),
    propertyDetail: readonly(propertyDetail),
    isDetailLoading: readonly(isDetailLoading),
    detailError: readonly(detailError),

    // Actions
    fetchReport,
    confirmUpgrade,
    setViewMode,
    setSortColumn,
    refresh,
    selectProperty,
    retryDetail,
    deselectProperty,
  }
}
