/**
 * Encryption for the Google tokens at rest (T-1201): AES-256-GCM, so the token
 * store never holds a usable Google token in plain text.
 *
 * The key is derived from JWT_SECRET (HKDF with its own context), so there is no
 * extra env var. Changing JWT_SECRET makes the stored tokens unreadable, which
 * only means everyone signs in again (a new JWT_SECRET ends all sessions anyway).
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

export interface SealedRecord {
  v: 1
  iv: string
  tag: string
  data: string
}

function encryptionKey(): Buffer {
  const secret = process.env.JWT_SECRET
  if (!secret) throw new Error('JWT_SECRET environment variable is not configured')
  return Buffer.from(hkdfSync('sha256', secret, 'statpilot', 'token-store-v1', 32))
}

export function isSealed(value: unknown): value is SealedRecord {
  return typeof value === 'object' && value !== null && (value as SealedRecord).v === 1
}

/** Encrypts `value`. `owner` (the user ID) is bound in, so a record only opens for that user. */
export function seal(value: unknown, owner: string): SealedRecord {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  cipher.setAAD(Buffer.from(owner))
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return {
    v:    1,
    iv:   iv.toString('base64'),
    tag:  cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }
}

/** Decrypts a record made by `seal`. Throws when it was changed, moved to another user, or the key differs. */
export function unseal<T>(record: SealedRecord, owner: string): T {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(record.iv, 'base64'), {
    authTagLength: 16,
  })
  decipher.setAAD(Buffer.from(owner))
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
  const json = Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()])
  return JSON.parse(json.toString('utf8')) as T
}
