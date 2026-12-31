/**
 * Paid accounts and free-plan site picks, in Netlify Blobs.
 *
 * Store "entitlements":
 *   user/<googleUserId>  → Entitlement (written by the Stripe webhook)
 *   email/<email>        → Entitlement (fallback when checkout had no user ID)
 * Store "free-sets":
 *   <googleUserId>/<range> → property IDs the free plan currently shows in full
 *                          (written by /api/analytics, read by /api/analytics-detail)
 *
 * Refunds are revoked by hand: `netlify blobs:delete entitlements user/<id>` (and email/<email>).
 */

import { getStore } from '@netlify/blobs'
import type { Purchase } from './stripe-webhook.js'
import type { Tier } from './plan.js'
import type { DateRange } from '../../../src/types/analytics.js'

const DATE_RANGES: readonly DateRange[] = ['7d', '30d', '90d']

export interface Entitlement {
  tier: 'pro'
  paidAt: string
  checkoutSessionId: string
  email: string | null
  amountTotal: number | null
  currency: string | null
}

// Strong consistency: the default (eventual) can serve a stale 'not found' for up to
// a minute, so the dashboard would still show the free plan right after payment.
const store = (name: 'entitlements' | 'free-sets') => getStore({ name, consistency: 'strong' })

const userKey = (userId: string) => `user/${userId}`
const emailKey = (email: string) => `email/${email.trim().toLowerCase()}`

async function readEntitlement(key: string): Promise<Entitlement | null> {
  try {
    return (await store('entitlements').get(key, { type: 'json' })) as Entitlement | null
  } catch {
    return null
  }
}

/**
 * The user's plan. A purchase matched only by email is copied to the user ID
 * so later lookups are one read.
 */
export async function getTier(userId: string, email: string): Promise<Tier> {
  if (await readEntitlement(userKey(userId))) return 'pro'

  const byEmail = email ? await readEntitlement(emailKey(email)) : null
  if (!byEmail) return 'free'

  try {
    await store('entitlements').setJSON(userKey(userId), byEmail)
  } catch (err) {
    console.error(`Copying entitlement to user ${userId} failed:`, err)
  }
  return 'pro'
}

/** Records a paid purchase under the user ID and the checkout email (whichever exist). */
export async function grantPro(purchase: Purchase): Promise<void> {
  const entitlement: Entitlement = {
    tier:              'pro',
    paidAt:            new Date().toISOString(),
    checkoutSessionId: purchase.checkoutSessionId,
    email:             purchase.email,
    amountTotal:       purchase.amountTotal,
    currency:          purchase.currency,
  }
  const store = store('entitlements')
  const writes: Promise<unknown>[] = []
  if (purchase.userId) writes.push(store.setJSON(userKey(purchase.userId), entitlement))
  if (purchase.email) writes.push(store.setJSON(emailKey(purchase.email), entitlement))
  await Promise.all(writes)
}

const freeSetKey = (userId: string, days: DateRange) => `${userId}/${days}`

/**
 * Remembers which sites the free plan shows in full (the detail view checks it).
 * Kept per date range: the dashboard caches each range, and the busiest sites differ.
 */
export async function saveFreeSet(userId: string, days: DateRange, propertyIds: string[]): Promise<void> {
  try {
    await store('free-sets').setJSON(freeSetKey(userId, days), propertyIds)
  } catch (err) {
    console.error(`Saving free set for ${userId} failed:`, err)
  }
}

/** Called on logout. Never throws (logout must not fail on it). */
export async function deleteFreeSet(userId: string): Promise<void> {
  try {
    await Promise.all(DATE_RANGES.map((days) => store('free-sets').delete(freeSetKey(userId, days))))
  } catch (err) {
    console.error(`Deleting free set for ${userId} failed:`, err)
  }
}

export async function getFreeSet(userId: string, days: DateRange): Promise<string[]> {
  try {
    const ids = await store('free-sets').get(freeSetKey(userId, days), { type: 'json' })
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}
