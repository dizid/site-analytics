<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, watch } from 'vue'
import type { PropertyResult } from './types/analytics'
import { useAuth } from './composables/useAuth'
import { useAnalyticsData } from './composables/useAnalyticsData'
import LandingPage from './components/LandingPage.vue'
import DashboardHeader from './components/DashboardHeader.vue'
import SiteCard from './components/SiteCard.vue'
import SiteTable from './components/SiteTable.vue'
import PropertyDetail from './components/PropertyDetail.vue'
import LoadingSkeleton from './components/LoadingSkeleton.vue'
import ErrorBanner from './components/ErrorBanner.vue'
import AggregateKPIs from './components/AggregateKPIs.vue'
import CloudflareKPIs from './components/CloudflareKPIs.vue'
import AppFooter from './components/AppFooter.vue'
import UpgradeCard from './components/UpgradeCard.vue'

const { isAuthenticated, isLoading: authLoading, user, logout } = useAuth()
const {
  properties,
  plan,
  justUpgraded,
  confirmUpgrade,
  sortedProperties,
  pairStarts,
  isLoading,
  isRefreshing,
  isCfLoading,
  cfNotice,
  showSource,
  cfTotals,
  cfPreviousTotals,
  error,
  lastFetchedAt,
  viewMode,
  sortColumn,
  sortDirection,
  successCount,
  totalSessions,
  totalUsers,
  avgBounceRate,
  avgDuration,
  previousAggregate,
  selectedProperty,
  propertyDetail,
  isDetailLoading,
  detailError,
  fetchReport,
  setViewMode,
  setSortColumn,
  refresh,
  selectProperty,
  retryDetail,
  deselectProperty,
} = useAnalyticsData()

// Fetch initial data when authenticated. Coming back from the Stripe checkout
// (?upgraded=1): clean the URL, then wait for the payment to be recorded.
watch(isAuthenticated, (auth) => {
  if (!auth) return
  const params = new URLSearchParams(window.location.search)
  if (params.has('upgraded')) {
    history.replaceState(null, '', window.location.pathname + window.location.hash)
    confirmUpgrade()
  } else {
    fetchReport()
  }
}, { immediate: true })

// Going back from a property's detail to the list. The detail replaces the list on the
// same page, so the page used to keep one scroll position for both: back left the user
// somewhere else in the list, with keyboard focus lost (PropertyDetail now starts at its
// own top, T-0636). Remember where the list was when a property opened, and on back put
// the list there again with focus on that property's card/row (no ring after a tap: the
// browser only shows it after keyboard use). The watcher runs before the DOM swaps, so
// scrollY is still the list's.
let listScrollY = 0
let openedPropertyId: string | null = null
watch(() => !!selectedProperty.value, async (isOpen) => {
  if (isOpen) {
    listScrollY = window.scrollY
    openedPropertyId = selectedProperty.value?.propertyId ?? null
    return
  }
  await nextTick()
  if (!isAuthenticated.value) return // signed out from the detail: landing page, leave it alone
  window.scrollTo(0, listScrollY)
  if (openedPropertyId) {
    document
      .querySelector<HTMLElement>(`[data-property-id="${CSS.escape(openedPropertyId)}"] button`)
      ?.focus({ preventScroll: true })
  }
})

// ---------------------------------------------------------------------------
// Phone Back button in a property's detail (T-0636 round 8, Dec 7 2026)
// ---------------------------------------------------------------------------
// The detail isn't a page of its own (no router), so the phone's Back button (or the
// browser's) left StatPilot from there, back to Google's sign-in or the site before.
// Opening a property from the list now adds one history step (same URL, the property
// id in history.state): Back takes it off and shows the list (the watcher above puts
// the list back where it was), Forward opens the property again. The in-page back
// buttons go through history.back(), so steps never pile up. A date-range switch in
// the detail re-selects through selectProperty directly: no new step.
const DETAIL_STATE_KEY = 'statpilotDetail'

/** The property id stored in the current history step, if it is a detail step. */
function detailIdInHistory(): string | null {
  const id = (history.state as Record<string, unknown> | null)?.[DETAIL_STATE_KEY]
  return typeof id === 'string' ? id : null
}

/** A card or table row was clicked: show its detail and add the history step
 *  (once: a fast double tap must not add two steps for one detail). */
function openProperty(property: PropertyResult): void {
  selectProperty(property)
  if (detailIdInHistory() !== property.propertyId) {
    history.pushState({ [DETAIL_STATE_KEY]: property.propertyId }, '')
  }
}

/** The in-page back / home buttons: take our history step off if it is there. */
function closeProperty(): void {
  if (selectedProperty.value && detailIdInHistory() === selectedProperty.value.propertyId) {
    history.back() // onPopState below hides the detail
  } else {
    deselectProperty()
  }
}

function onPopState(): void {
  if (!isAuthenticated.value) return
  const id = detailIdInHistory()
  if (selectedProperty.value && selectedProperty.value.propertyId !== id) {
    deselectProperty()
  } else if (!selectedProperty.value && id) {
    const property = sortedProperties.value.find((p) => p.propertyId === id && p.metrics)
    if (property) selectProperty(property)
  }
}

onMounted(() => {
  // A reload on a detail step shows the list: drop the old id, or a later Back to this
  // step would count as "still on that property" and do nothing.
  if (detailIdInHistory()) history.replaceState(null, '')
  window.addEventListener('popstate', onPopState)
})
onUnmounted(() => window.removeEventListener('popstate', onPopState))
</script>

<template>
  <!--
    Auth loading state: useAuth.ts starts with isLoading=true to prevent
    a flash of the login screen while it checks localStorage/hash on module load.
    Once resolved (synchronous), isLoading flips to false.
  -->
  <div v-if="authLoading" class="min-h-screen" aria-hidden="true" />

  <!-- Unauthenticated: show Google OAuth login screen -->
  <div v-else-if="!isAuthenticated" class="min-h-screen flex flex-col">
    <LandingPage class="flex-1" />
    <AppFooter />
  </div>

  <!-- Authenticated: show dashboard -->
  <div v-else class="min-h-screen">
    <DashboardHeader
      :last-fetched-at="lastFetchedAt"
      :view-mode="viewMode"
      :is-loading="isLoading || isRefreshing || isCfLoading"
      :user="user"
      :success-count="successCount"
      :show-home="!!selectedProperty"
      @refresh="refresh"
      @toggle-view="setViewMode(viewMode === 'cards' ? 'table' : 'cards')"
      @logout="logout"
      @home="closeProperty"
    />

    <main class="mx-auto max-w-7xl px-5 py-6 sm:px-6">

      <!-- Report error — shown in list AND detail view (a failed range switch
           or refresh there would otherwise leave old numbers with no warning) -->
      <ErrorBanner
        v-if="error"
        class="mb-4"
        :message="properties.length > 0 || selectedProperty
          ? `${error} — showing previously loaded data.`
          : error"
        @retry="refresh"
      />

      <!-- Right after a successful payment -->
      <p
        v-if="justUpgraded"
        class="mb-4 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-sm text-success"
        role="status"
      >
        Payment received. All your sites are on the dashboard now. Thank you!
      </p>

      <!-- Detail view: single property breakdown -->
      <PropertyDetail
        v-if="selectedProperty"
        :property="selectedProperty"
        :detail="propertyDetail"
        :is-loading="isDetailLoading"
        :error="detailError"
        :overview-loading="isLoading"
        :show-source="showSource"
        @back="closeProperty"
        @retry="retryDetail"
      />

      <!-- List view: all properties -->
      <template v-else>
        <!-- Aggregate KPIs — GA4 and Cloudflare totals in separate rows, never mixed -->
        <p v-if="cfTotals" class="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-2">Google Analytics</p>
        <AggregateKPIs
          :total-sessions="totalSessions"
          :total-users="totalUsers"
          :avg-bounce-rate="avgBounceRate"
          :avg-duration="avgDuration"
          :previous="previousAggregate"
          :is-loading="isLoading"
        />

        <template v-if="cfTotals">
          <p class="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-2">Cloudflare</p>
          <CloudflareKPIs :totals="cfTotals" :previous="cfPreviousTotals" />
        </template>

        <!-- Cloudflare setup/status hint (owner only) -->
        <p v-if="cfNotice" class="text-xs text-text-muted mb-4">{{ cfNotice }}</p>

        <!-- Loading skeletons -->
        <div v-if="isLoading && sortedProperties.length === 0" class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <LoadingSkeleton v-for="i in 6" :key="i" />
        </div>

        <!-- No GA4 property on this Google account: the dashboard used to stay blank
             with no word (audit M1) -->
        <div
          v-else-if="!isLoading && !error && lastFetchedAt && sortedProperties.length === 0"
          role="status"
          class="rounded-2xl border border-border bg-surface-card p-6 text-sm"
        >
          <!-- wrap-break-word: a long Google email has no break points and made this
               screen wider than a 320 px phone -->
          <p class="font-semibold text-text-primary mb-2 wrap-break-word">
            No Google Analytics 4 properties found for {{ user?.email || 'this Google account' }}.
          </p>
          <p class="text-text-secondary mb-4">
            StatPilot shows every GA4 property your Google account can read. If you expected your sites here,
            you may have signed in with a different Google account, or this account only had old Universal Analytics
            properties, which Google switched off in 2024.
          </p>
          <p class="flex flex-wrap gap-x-5 gap-y-2">
            <a href="/blog/ga4-property-not-showing-access/" class="text-accent hover:underline">How to check and fix GA4 access</a>
            <button type="button" class="text-accent hover:underline" @click="logout">Sign out (then sign in with the Google account that has access)</button>
          </p>
        </div>

        <!-- Card view -->
        <div v-else-if="viewMode === 'cards'" class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SiteCard
            v-for="(property, i) in sortedProperties"
            :key="property.propertyId"
            :class="{ 'sm:col-start-1': pairStarts.has(property.propertyId) }"
            :property="property"
            :index="i"
            :show-source="showSource"
            @select="openProperty"
          />
        </div>

        <!-- Table view -->
        <SiteTable
          v-else
          :properties="sortedProperties"
          :sort-column="sortColumn"
          :sort-direction="sortDirection"
          :show-source="showSource"
          @sort="setSortColumn"
          @select="openProperty"
        />

        <!-- Free plan: the user's other sites, by name, with the one-time upgrade -->
        <UpgradeCard
          v-if="plan?.tier === 'free' && plan.lockedProperties.length > 0 && !isLoading"
          class="mt-4"
          :locked="plan.lockedProperties"
          :upgrade-url="plan.upgradeUrl"
        />
      </template>
    </main>

    <AppFooter />
  </div>
</template>
