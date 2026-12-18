import { NextRequest, NextResponse } from 'next/server'
import { toBrand, vocab } from '@/lib/okrAllyBrand'
import { allow } from '@/lib/okrAllyRateLimit'
import {
  GOOGLE_STATE_COOKIE, GOOGLE_STATE_MAX_AGE_SECONDS, CALLBACK_PATH,
  googleConfig, redirectUriFor, safeReturnTo, newFlow, packState, buildAuthUrl,
} from '@/lib/okrAllyGoogle'

export const dynamic = 'force-dynamic'

/**
 * "Continue with Google" — step 1: send the visitor to Google.
 * GET /api/okr-ally/google/start?brand=okr_ally|goal_ally[&returnTo=/okr-ally?tab=pricing]
 */
export async function GET(req: NextRequest) {
  const brand = toBrand(req.nextUrl.searchParams.get('brand'))
  const path = vocab(brand).path
  const back = (code: string) => NextResponse.redirect(new URL(`${path}?signin_error=${code}`, req.url))

  const cfg = googleConfig()
  const host = req.headers.get('host')
  const redirectUri = redirectUriFor(host)
  if (!cfg || !redirectUri) return back('google_unavailable')

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!allow(`google-start:ip:${ip}`, 30, 15 * 60 * 1000)) return back('google_failed')

  const flow = newFlow()
  const res = NextResponse.redirect(
    buildAuthUrl({ clientId: cfg.clientId, redirectUri, state: flow.state, nonce: flow.nonce, challenge: flow.challenge })
  )
  res.cookies.set(
    GOOGLE_STATE_COOKIE,
    packState({
      state: flow.state, nonce: flow.nonce, verifier: flow.verifier, brand,
      returnTo: safeReturnTo(req.nextUrl.searchParams.get('returnTo')),
      redirectUri, iat: Date.now(),
    }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      // Lax: the callback is a top-level GET navigation coming back from Google.
      sameSite: 'lax',
      maxAge: GOOGLE_STATE_MAX_AGE_SECONDS,
      path: CALLBACK_PATH,
    }
  )
  return res
}
