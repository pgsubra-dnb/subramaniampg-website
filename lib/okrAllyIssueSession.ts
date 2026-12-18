import type { NextResponse } from 'next/server'
import { OKR_ALLY_SESSION_COOKIE, type OkrAllyUser } from '@/lib/okrAlly'
import { signAdminSession, ADMIN_SESSION_MAX_AGE_SECONDS, sessionCookieDomain } from '@/lib/okrAllySession'

export const REGULAR_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7

/**
 * Set the OKR Ally session cookie for a signed-in user. Shared by every
 * sign-in method (email code, Google) so they can never drift apart:
 * a regular user gets a 7-day cookie holding their Neon user id; an admin
 * (users.is_admin) gets the 24h signed token (lib/okrAllySession.ts).
 */
export function applySessionCookie(
  response: NextResponse,
  user: Pick<OkrAllyUser, 'id' | 'is_admin'>,
  host: string | null | undefined
): void {
  response.cookies.set(
    OKR_ALLY_SESSION_COOKIE,
    user.is_admin ? signAdminSession(user.id) : user.id,
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      // Admins: 24h, then a fresh sign-in is required. Everyone else: 7d.
      maxAge: user.is_admin ? ADMIN_SESSION_MAX_AGE_SECONDS : REGULAR_SESSION_MAX_AGE_SECONDS,
      path: '/',
      domain: sessionCookieDomain(host),
    }
  )
}
