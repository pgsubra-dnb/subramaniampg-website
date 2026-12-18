import crypto from 'crypto'
import { signPayload } from '@/lib/okrAllySession'

/**
 * "Continue with Google" for OKR Ally / Goal Ally — OAuth 2.0 authorization
 * code flow with PKCE, state and nonce, written with plain fetch (no SDK, like
 * the rest of this repo). Google only proves WHO owns an email address; what
 * that person may do (admin, org membership, credits) still comes entirely from
 * the database via resolveOrCreateUser, exactly as for the emailed code.
 */

export const GOOGLE_STATE_COOKIE = 'okr_ally_google'
export const GOOGLE_STATE_MAX_AGE_SECONDS = 10 * 60

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']

/** The only hosts a callback may be built for — each must also be registered
 *  as an Authorized redirect URI in Google Cloud. Never taken on trust from a
 *  query string. */
const ALLOWED_HOSTS = new Set([
  'subramaniampg.guru',
  'app.subramaniampg.guru',
  'localhost:3000',
])
export const CALLBACK_PATH = '/api/okr-ally/google/callback'

export function googleConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

/** Redirect URI for the host the visitor is on, or null if the host isn't one
 *  of the registered ones. */
export function redirectUriFor(host: string | null | undefined): string | null {
  const h = (host || '').toLowerCase()
  if (!ALLOWED_HOSTS.has(h)) return null
  const scheme = h.startsWith('localhost') ? 'http' : 'https'
  return `${scheme}://${h}${CALLBACK_PATH}`
}

/** A same-site return path under /okr-ally or /goal-ally, else null. */
export function safeReturnTo(x: unknown): string | null {
  if (typeof x !== 'string' || x.length > 200) return null
  if (!/^\/(okr-ally|goal-ally)(\/|\?|$)/.test(x)) return null
  if (x.includes('\\') || x.includes('//') || /[\r\n]/.test(x)) return null
  return x
}

export interface GoogleStatePayload {
  state: string
  nonce: string
  verifier: string
  brand: string
  returnTo: string | null
  redirectUri: string
  iat: number
}

export function packState(p: GoogleStatePayload): string {
  const body = Buffer.from(JSON.stringify(p)).toString('base64url')
  return `${body}.${signPayload(`google-oauth:${body}`)}`
}

export function unpackState(value: string | undefined, now: number = Date.now()): GoogleStatePayload | null {
  if (!value) return null
  const [body, sig, extra] = value.split('.')
  if (!body || !sig || extra !== undefined) return null
  const expected = signPayload(`google-oauth:${body}`)
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GoogleStatePayload
    if (!p || typeof p.state !== 'string' || typeof p.nonce !== 'string' || typeof p.verifier !== 'string') return null
    if (typeof p.iat !== 'number' || now - p.iat > GOOGLE_STATE_MAX_AGE_SECONDS * 1000 || p.iat > now + 60_000) return null
    return p
  } catch {
    return null
  }
}

export function newFlow(): { state: string; nonce: string; verifier: string; challenge: string } {
  const rnd = () => crypto.randomBytes(32).toString('base64url')
  const verifier = rnd()
  return {
    state: rnd(),
    nonce: rnd(),
    verifier,
    challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  }
}

export function buildAuthUrl(args: {
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  challenge: string
}): string {
  const u = new URL(AUTH_URL)
  u.searchParams.set('client_id', args.clientId)
  u.searchParams.set('redirect_uri', args.redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', 'openid email profile')
  u.searchParams.set('state', args.state)
  u.searchParams.set('nonce', args.nonce)
  u.searchParams.set('code_challenge', args.challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('prompt', 'select_account')
  return u.toString()
}

export type GoogleIdentity =
  | { ok: true; email: string }
  | { ok: false; reason: 'failed' | 'unverified' }

/**
 * Exchange the authorization code for an ID token and read the verified email.
 * The token comes straight from Google's token endpoint over TLS in exchange
 * for our client secret + PKCE verifier, so (per Google's guidance) its
 * signature need not be re-verified; we still check issuer, audience, expiry,
 * nonce and email_verified.
 */
export async function identityFromCode(args: {
  code: string
  flow: Pick<GoogleStatePayload, 'verifier' | 'nonce' | 'redirectUri'>
  cfg: { clientId: string; clientSecret: string }
  now?: number
}): Promise<GoogleIdentity> {
  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: args.code,
        client_id: args.cfg.clientId,
        client_secret: args.cfg.clientSecret,
        redirect_uri: args.flow.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: args.flow.verifier,
      }).toString(),
    })
    if (!res.ok) return { ok: false, reason: 'failed' }
    const tok = (await res.json()) as { id_token?: string }
    const part = tok.id_token?.split('.')[1]
    if (!part) return { ok: false, reason: 'failed' }
    const c = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
      iss?: string; aud?: string; exp?: number; nonce?: string; email?: string; email_verified?: boolean | string
    }
    const nowSec = Math.floor((args.now ?? Date.now()) / 1000)
    if (!c.iss || !ISSUERS.includes(c.iss)) return { ok: false, reason: 'failed' }
    if (c.aud !== args.cfg.clientId) return { ok: false, reason: 'failed' }
    if (typeof c.exp !== 'number' || c.exp <= nowSec) return { ok: false, reason: 'failed' }
    if (c.nonce !== args.flow.nonce) return { ok: false, reason: 'failed' }
    if (typeof c.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) return { ok: false, reason: 'failed' }
    if (!(c.email_verified === true || c.email_verified === 'true')) return { ok: false, reason: 'unverified' }
    return { ok: true, email: c.email.trim().toLowerCase() }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}
