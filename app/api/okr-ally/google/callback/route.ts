import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { resolveOrCreateUser } from '@/lib/okrAlly'
import { applySessionCookie } from '@/lib/okrAllyIssueSession'
import { toBrand, vocab } from '@/lib/okrAllyBrand'
import { allow } from '@/lib/okrAllyRateLimit'
import {
  GOOGLE_STATE_COOKIE, CALLBACK_PATH, googleConfig, redirectUriFor, unpackState, identityFromCode,
} from '@/lib/okrAllyGoogle'

export const dynamic = 'force-dynamic'

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

/**
 * "Continue with Google" — step 2: Google sends the visitor back here.
 * Verifies state/PKCE/nonce and the verified email, then does exactly what the
 * emailed-code verify route does: resolveOrCreateUser(email) (existing account
 * matched by email, never duplicated) and the same session cookie.
 */
export async function GET(req: NextRequest) {
  const flow = unpackState(req.cookies.get(GOOGLE_STATE_COOKIE)?.value)
  const brand = toBrand(flow?.brand)
  const path = vocab(brand).path

  const finish = (target: URL) => {
    const r = NextResponse.redirect(target)
    // One-shot: the state cookie never outlives this attempt.
    r.cookies.set(GOOGLE_STATE_COOKIE, '', { path: CALLBACK_PATH, maxAge: 0 })
    return r
  }
  const fail = (code: string) => finish(new URL(`${path}?signin_error=${code}`, req.url))

  const q = req.nextUrl.searchParams
  if (!flow) return fail('google_failed')
  if (q.get('error')) return fail(q.get('error') === 'access_denied' ? 'google_cancelled' : 'google_failed')

  const code = q.get('code')
  const state = q.get('state')
  if (!code || !state || !sameString(state, flow.state)) return fail('google_failed')

  // The callback must land on the same registered host the flow started on.
  const host = req.headers.get('host')
  if (redirectUriFor(host) !== flow.redirectUri) return fail('google_failed')

  const cfg = googleConfig()
  if (!cfg) return fail('google_unavailable')

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!allow(`google-callback:ip:${ip}`, 60, 15 * 60 * 1000)) return fail('google_failed')

  try {
    const id = await identityFromCode({ code, flow, cfg })
    if (!id.ok) return fail(id.reason === 'unverified' ? 'google_unverified' : 'google_failed')

    const user = await resolveOrCreateUser(id.email)
    // Demo accounts are minted only by the admin demo routes, never by sign-in.
    if (user.is_demo) return fail('google_failed')

    const res = finish(new URL(flow.returnTo || path, req.url))
    applySessionCookie(res, user, host)
    return res
  } catch (error) {
    console.error('OKR Ally Google callback error:', error)
    return fail('google_failed')
  }
}
