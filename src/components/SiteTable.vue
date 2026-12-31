<script setup lang="ts">
/**
 * SiteTable.vue
 * Cohesive table-style list view for all GA4 properties.
 * Sort props/emits retained for composable compatibility (sorting handled externally).
 */

import type { PropertyResult, SortColumn, SortDirection } from '../types/analytics'
import { formatNumber } from '../lib/formatters'
import { displayMetric } from '../lib/sources'
import Sparkline from './Sparkline.vue'
import SourceBadge from './SourceBadge.vue'

const props = defineProps<{
  properties: PropertyResult[]
  sortColumn: SortColumn
  sortDirection: SortDirection
  /** Show the GA4 / Cloudflare badge (only when both sources are listed). */
  showSource?: boolean
}>()

const emit = defineEmits<{
  sort: [column: SortColumn]
  select: [property: PropertyResult]
}>()

function getTrendData(property: PropertyResult): number[] {
  if (!property.metrics?.trend) return []
  return property.metrics.trend.map((d) => d.sessions)
}
</script>

<template>
  <!-- Rows: keyboard focus on the name button shows as an inset ring on the whole row (T-0636) -->
  <div class="bg-surface-card rounded-xl border border-border overflow-hidden">
    <div
      v-for="property in properties"
      :key="property.propertyId"
      :class="[
        'flex justify-between py-3 px-4 border-b border-border last:border-b-0 transition-colors',
        'has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-inset has-[button:focus-visible]:ring-accent',
        property.metrics
          ? 'items-center hover:bg-white/[0.02] cursor-pointer'
          : 'flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:gap-3 opacity-60',
      ]"
      :data-property-id="property.propertyId"
      @click="property.metrics && emit('select', property)"
    >
      <div class="flex items-center gap-3 min-w-0 max-w-full">
        <div class="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
          <svg class="w-4 h-4 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
          </svg>
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 min-w-0">
            <!-- h2 like the card view (the page h1 is "Properties"). The row is the click target
                 for mouse/touch; the button makes it reachable by keyboard (T-0636), its click
                 bubbles to the row's handler. -->
            <h2 class="text-sm font-semibold truncate">
              <button
                v-if="property.metrics"
                type="button"
                class="block max-w-full truncate text-left cursor-pointer focus-visible:outline-none"
              >{{ property.displayName }}</button>
              <template v-else>{{ property.displayName }}</template>
            </h2>
            <SourceBadge v-if="showSource" :source="property.source" />
          </div>
          <p class="text-[10px] text-text-muted uppercase tracking-wider truncate">
            {{ property.websiteUrl || property.propertyId }}
          </p>
        </div>
      </div>

      <!-- Error state -->
      <template v-if="property.error || !property.metrics">
        <!-- Under the name on phones: beside it, a long message left no room for the
             name and ran off both edges of the row -->
        <p class="text-xs text-danger min-w-0 max-w-full wrap-break-word pl-11 sm:pl-0 sm:text-right">
          {{ property.error ?? 'Failed to load' }}
        </p>
      </template>

      <!-- Metrics + sparkline -->
      <template v-else>
        <div class="flex items-center gap-4 shrink-0 ml-3">
          <div class="text-right hidden sm:block">
            <p class="text-sm font-bold tabular-nums">{{ displayMetric(property, 'activeUsers', formatNumber) }}</p>
            <p class="text-[10px] text-text-muted">users</p>
          </div>
          <div class="text-right">
            <p class="text-sm font-bold tabular-nums">{{ displayMetric(property, 'sessions', formatNumber) }}</p>
            <p class="text-[10px] text-text-muted">sessions</p>
          </div>
          <div class="w-12 h-6">
            <Sparkline :data="getTrendData(property)" color="#2d8cf0" :width="48" :height="24" />
          </div>
        </div>
      </template>
    </div>

    <!-- Empty state -->
    <div v-if="properties.length === 0" class="text-center text-text-muted text-sm py-8">
      No properties to display
    </div>
  </div>
</template>
