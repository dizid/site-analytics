/**
 * The whole paid path through the real function handlers: free dashboard →
 * locked detail → Stripe webhook → everything unlocked. Only Netlify Blobs and
 * Google's API are faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHmac } from 'node:crypto'

const blobStores = new Map<string, Map<string, unknown>>()
vi.mock('@netlify/blobs', () => ({
  getStore: (options: string | { name: string }) => {
    const name = typeof options === 'string' ? options : options.name
    if (!blobStores.has(name)) blobStores.set(name, new Map())
    const data = blobStores.get(name)!
    return {
      get: async (key: string) => data.get(key) ?? null,
      getWithMetadata: async (key: string) => (data.has(key) ? { data: data.get(key), etag: '1' } : null),
      setJSON: async (key: string, value: unknown) => { data.set(key, value) },
      delete: async (key: string) => { data.delete(key) },
    }
  },
}))

import analytics from '../netlify/functions/analytics.mts'
import detail from '../netlify/functions/analytics-detail.mts'
import webhook from '../netlify/functions/stripe-webhook.mts'
import { mintSessionJwt } from '../netlify/functions/lib/jwt'
import { storeUserTokens } from '../netlify/functions/lib/tokens'

const SECRET = 'whsec_test_secret'
const PLINK = 'plink_test'
const context = {} as never

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

/** Five GA4 properties; every report comes back empty. */
function fakeGoogle(url: string | URL): Promise<Response> {
  const path = String(url)
  if (path.includes('accountSummaries')) {
    const propertySummaries = [1, 2, 3, 4, 5].map((n) => ({ property: `properties/${n}`, displayName: `Site ${n}` }))
    return Promise.resolve(json({ accountSummaries: [{ name: 'a', displayName: 'a', propertySummaries }] }))
  }
  return Promise.resolve(json({ reports: [{}, {}, {}], dataStreams: [] }))
}

async function get(handler: typeof analytics, path: string, token: string) {
  const request = new Request(`https://x.test${path}`, { headers: { Authorization: `Bearer ${token}` } })
  const response = await handler(request, context)
  return { status: response.status, body: await response.json() }
}

function pay(userId: string | null, secret = SECRET) {
  const body = JSON.stringify({
    type: 'checkout.session.completed',
    data: { object: {
      id: 'cs_test_1', payment_link: PLINK, payment_status: 'paid', client_reference_id: userId,
      customer_details: { email: 'buyer@example.com' }, amount_total: 1900, currency: 'usd',
    } },
  })
  const t = Math.floor(Date.now() / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  const request = new Request('https://x.test/api/stripe-webhook', {
    method: 'POST', body, headers: { 'Stripe-Signature': `t=${t},v1=${v1}` },
  })
  return webhook(request, context)
}

describe('paid plan, end to end', () => {
  let token: string

  beforeEach(async () => {
    blobStores.clear()
    vi.stubEnv('JWT_SECRET', 'test-secret-that-is-at-least-32-bytes-long')
    vi.stubEnv('ALLOWED_EMAILS', '')
    vi.stubEnv('STRIPE_PAYMENT_LINK_URL', 'https://buy.stripe.com/test_abc')
    vi.stubEnv('STRIPE_PAYMENT_LINK_ID', PLINK)
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET)
    vi.stubGlobal('fetch', vi.fn(fakeGoogle))
    token = await mintSessionJwt({ sub: 'user1', email: 'buyer@example.com', name: 'Buyer', picture: '' })
    await storeUserTokens('user1', { accessToken: 'a', refreshToken: 'r', accessTokenExpiresAt: Date.now() + 3_600_000 })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('locks two sites for free, then unlocks everything after a signed payment', async () => {
    const free = await get(analytics, '/api/analytics?days=30d', token)
    expect(free.body.properties).toHaveLength(3)
    expect(free.body.plan.tier).toBe('free')
    expect(free.body.plan.lockedProperties).toHaveLength(2)
    expect(free.body.plan.upgradeUrl).toBe('https://buy.stripe.com/test_abc?client_reference_id=user1')

    expect((await get(detail, '/api/analytics-detail?property=properties/5&days=30d', token)).status).toBe(402)
    expect((await get(detail, '/api/analytics-detail?property=properties/1&days=30d', token)).status).toBe(200)

    expect((await pay('user1', 'whsec_wrong')).status).toBe(400)
    expect((await get(analytics, '/api/analytics?days=30d', token)).body.plan.tier).toBe('free')

    expect((await pay('user1')).status).toBe(200)
    const pro = await get(analytics, '/api/analytics?days=30d', token)
    expect(pro.body.plan.tier).toBe('pro')
    expect(pro.body.properties).toHaveLength(5)
    expect((await get(detail, '/api/analytics-detail?property=properties/5&days=30d', token)).status).toBe(200)
  })

  it('matches by checkout email only when the checkout had no user ID', async () => {
    expect((await pay(null)).status).toBe(200)
    expect((await get(analytics, '/api/analytics?days=30d', token)).body.plan.tier).toBe('pro')
  })

  it('ties a payment to the signed-in account, not to the checkout email', async () => {
    await pay('someone-else')
    expect((await get(analytics, '/api/analytics?days=30d', token)).body.plan.tier).toBe('free')
  })
})
