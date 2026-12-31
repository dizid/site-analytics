/**
 * Paid accounts and free-plan site picks, in Netlify Blobs.
 *
 * Store "entitlements":
 *   user/<googleUserId>  → Entitlement (written by the Stripe webhook)
 *   email/<email>        → Entitlement (only when the checkout had no user ID)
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
const blobs = (name: 'entitlements' | 'free-sets') => getStore({ name, consistency: 'strong' })

const userKey = (userId: string) => `user/${userId}`
const emailKey = (email: string) => `email/${email.trim().toLowerCase()}`

async function readEntitlement(key: string): Promise<Entitlement | null> {
  try {
    return (await blobs('entitlements').get(key, { type: 'json' })) as Entitlement | null
  } catch {
    return null
  }
}

/**
 * The user's plan. The email record only exists for a checkout that carried no
 * user ID; it is looked up each time (never copied), so deleting it on a refund
 * revokes access completely.
 */
export async function getTier(userId: string, email: string): Promise<Tier> {
  if (await readEntitlement(userKey(userId))) return 'pro'
  return email && await readEntitlement(emailKey(email)) ? 'pro' : 'free'
}

/**
 * Records a paid purchase under the Google account that was signed in (the
 * terms tie the payment to it); under the checkout email only when the link
 * was opened without a user ID.
 */
export async function grantPro(purchase: Purchase): Promise<void> {
  const entitlement: Entitlement = {
    tier:              'pro',
    paidAt:            new Date().toISOString(),
    checkoutSessionId: purchase.checkoutSessionId,
    email:             purchase.email,
    amountTotal:       purchase.amountTotal,
    currency:          purchase.currency,
  }
  const key = purchase.userId ? userKey(purchase.userId) : emailKey(purchase.email!)
  await blobs('entitlements').setJSON(key, entitlement)
}

const freeSetKey = (userId: string, days: DateRange) => `${userId}/${days}`

/**
 * Remembers which sites the free plan shows in full (the detail view checks it).
 * Kept per date range: the dashboard caches each range, and the busiest sites differ.
 */
export async function saveFreeSet(userId: string, days: DateRange, propertyIds: string[]): Promise<void> {
  try {
    await blobs('free-sets').setJSON(freeSetKey(userId, days), propertyIds)
  } catch (err) {
    console.error(`Saving free set for ${userId} failed:`, err)
  }
}

/** Called on logout. Never throws (logout must not fail on it). */
export async function deleteFreeSet(userId: string): Promise<void> {
  try {
    await Promise.all(DATE_RANGES.map((days) => blobs('free-sets').delete(freeSetKey(userId, days))))
  } catch (err) {
    console.error(`Deleting free set for ${userId} failed:`, err)
  }
}

export async function getFreeSet(userId: string, days: DateRange): Promise<string[]> {
  try {
    const ids = await blobs('free-sets').get(freeSetKey(userId, days), { type: 'json' })
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}
