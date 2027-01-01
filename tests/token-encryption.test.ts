import { describe, it, expect, vi, beforeEach } from 'vitest'

const blobs = new Map<string, unknown>()
vi.mock('@netlify/blobs', () => ({
  getStore: () => ({
    setJSON: async (k: string, v: unknown) => { blobs.set(k, v); return { modified: true } },
    getWithMetadata: async (k: string) => (blobs.has(k) ? { data: blobs.get(k), etag: 'e', metadata: {} } : null),
    delete: async (k: string) => { blobs.delete(k) },
  }),
}))

import { getUserTokens, storeUserTokens } from '../netlify/functions/lib/tokens'

const tokens = { refreshToken: 'refresh-secret', accessToken: 'access-secret', accessTokenExpiresAt: 123 }

describe('Google tokens at rest', () => {
  beforeEach(() => {
    blobs.clear()
    process.env.JWT_SECRET = 'test-secret-test-secret-test-secret'
  })

  it('are never stored in plain text, and read back unchanged', async () => {
    await storeUserTokens('u1', tokens)
    const raw = JSON.stringify(blobs.get('u1'))
    expect(raw).not.toContain('refresh-secret')
    expect(raw).not.toContain('access-secret')
    await expect(getUserTokens('u1')).resolves.toEqual(tokens)
  })

  it('stored before encryption still work, and are encrypted on first read', async () => {
    blobs.set('u1', tokens)
    await expect(getUserTokens('u1')).resolves.toEqual(tokens)
    expect(JSON.stringify(blobs.get('u1'))).not.toContain('refresh-secret')
    await expect(getUserTokens('u1')).resolves.toEqual(tokens)
  })

  it('do not open for another user', async () => {
    await storeUserTokens('u1', tokens)
    blobs.set('u2', blobs.get('u1'))
    await expect(getUserTokens('u2')).resolves.toBeNull()
  })

  it('do not open after JWT_SECRET changes (sign in again)', async () => {
    await storeUserTokens('u1', tokens)
    process.env.JWT_SECRET = 'another-secret-another-secret-another'
    await expect(getUserTokens('u1')).resolves.toBeNull()
  })
})
