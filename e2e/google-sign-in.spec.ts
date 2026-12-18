import crypto from 'node:crypto'
import { test, expect } from '@playwright/test'
import { Pool } from 'pg'
import { NextRequest, NextResponse } from 'next/server'
import { GET as googleStart } from '../app/api/okr-ally/google/start/route'
import { GET as googleCallback } from '../app/api/okr-ally/google/callback/route'
import { GET as me } from '../app/api/okr-ally/me/route'
import { POST as otpVerify } from '../app/api/okr-ally/sign-in-code/verify/route'
import { verifyAdminSession } from '../lib/okrAllySession'
import { applySessionCookie } from '../lib/okrAllyIssueSession'

/**
 * "Continue with Google" — in-process tests (no browser, no dev server).
 * Route handlers are called directly and Google's token endpoint is stubbed, so
 * nothing leaves the machine. Needs a THROWAWAY Postgres (DATABASE_URL) with all
 * migrations applied — never production.
 *
 *   E2E_ALLOW_DATABASE_WRITES=1 DATABASE_URL=postgres://… OKR_ALLY_SESSION_SECRET=… \
 *     npx playwright test e2e/google-sign-in.spec.ts --config pw.google.config.ts
 */

const { DATABASE_URL, OKR_ALLY_SESSION_SECRET } = process.env
if (!DATABASE_URL || !OKR_ALLY_SESSION_SECRET) throw new Error('google-sign-in e2e: env not set')
if (process.env.E2E_ALLOW_DATABASE_WRITES !== '1') {
  throw new Error('google-sign-in e2e refused: it writes users/orgs. Point DATABASE_URL at a THROWAWAY database, then set E2E_ALLOW_DATABASE_WRITES=1.')
}

process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com'
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID

const pool = new Pool({ connectionString: DATABASE_URL })
const tag = crypto.randomBytes(4).toString('hex')
const em = (n: string) => `gsi-${tag}-${n}@example.com`
const HOST = 'localhost:3000'
const realFetch = global.fetch

// ── helpers ────────────────────────────────────────────────────────────────

const orgIds: string[] = []
async function userByEmail(email: string) {
  const r = await pool.query(`SELECT * FROM users WHERE lower(email) = lower($1)`, [email])
  return r.rows
}
async function countUsers(email: string) {
  return (await userByEmail(email)).length
}
async function mkUser(email: string, o: { admin?: boolean; orgId?: string; orgAdmin?: boolean } = {}) {
  const r = await pool.query(
    `INSERT INTO users (email, name, is_admin, organization_id, is_org_admin) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [email, email.split('@')[0], !!o.admin, o.orgId ?? null, !!o.orgAdmin]
  )
  return r.rows[0].id as string
}
async function mkOrg(name: string, pendingAdmin?: string) {
  const r = await pool.query(
    `INSERT INTO organizations (name, gstin, registered_address, credits_purchased, credits_allocated, pending_admin_email, pending_admin_invited_at)
     VALUES ($1,$2,'addr',100,10,$3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END) RETURNING id`,
    [name, `29ZZG${crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 9)}`, pendingAdmin ?? null]
  )
  orgIds.push(r.rows[0].id)
  return r.rows[0].id as string
}

type Claims = Partial<{ iss: string; aud: string; exp: number; nonce: string; email: string; email_verified: boolean | string }>

function fakeGoogle(claims: Claims | ((nonce: string) => Claims)) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init?.body))
      expect(form.get('client_secret')).toBe('test-client-secret')
      expect(form.get('code_verifier')).toBeTruthy()
      const nonce = (fakeGoogle as unknown as { nonce: string }).nonce
      const c = typeof claims === 'function' ? claims(nonce) : claims
      const payload = {
        iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce,
        email_verified: true, ...c,
      }
      const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
      return new Response(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(payload)}.sig` }), { status: 200 })
    }
    return realFetch(input, init)
  }) as typeof fetch
}

interface Result { res: Response; location: URL; setCookie: string[]; sessionCookie: string | null }

/** Drive start → (fake Google) → callback for one visitor. */
async function loginWithGoogle(
  claims: Claims | ((nonce: string) => Claims),
  o: { brand?: string; returnTo?: string; tamperState?: boolean; dropCookie?: boolean; callbackHost?: string } = {}
): Promise<Result> {
  const q = new URLSearchParams({ brand: o.brand ?? 'okr_ally' })
  if (o.returnTo) q.set('returnTo', o.returnTo)
  const s = await googleStart(new NextRequest(`http://${HOST}/api/okr-ally/google/start?${q}`, { headers: { host: HOST } }))
  const auth = new URL(s.headers.get('location')!)
  ;(fakeGoogle as unknown as { nonce: string }).nonce = auth.searchParams.get('nonce')!
  fakeGoogle(claims)
  const stateCookie = s.cookies.get('okr_ally_google')!.value
  const cbHost = o.callbackHost ?? HOST
  const cb = await googleCallback(
    new NextRequest(
      `http://${cbHost}/api/okr-ally/google/callback?code=abc&state=${o.tamperState ? 'wrong' : auth.searchParams.get('state')}`,
      { headers: { host: cbHost, ...(o.dropCookie ? {} : { cookie: `okr_ally_google=${stateCookie}` }) } }
    )
  )
  const setCookie = cb.headers.getSetCookie()
  const sess = setCookie.find((c) => c.startsWith('okr_ally_session='))
  return {
    res: cb,
    location: new URL(cb.headers.get('location')!),
    setCookie,
    sessionCookie: sess ? decodeURIComponent(sess.split(';')[0].split('=')[1]) : null,
  }
}

async function meFor(sessionValue: string) {
  const r = await me(new NextRequest(`http://${HOST}/api/okr-ally/me`, { headers: { host: HOST, cookie: `okr_ally_session=${sessionValue}` } }))
  return r.json()
}

test.afterEach(() => { global.fetch = realFetch })
test.afterAll(async () => {
  await pool.query(`DELETE FROM org_credit_balance WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`gsi-${tag}-%`])
  await pool.query(`DELETE FROM user_credit_balance WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`gsi-${tag}-%`])
  await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`gsi-${tag}-%`])
  if (orgIds.length) await pool.query(`DELETE FROM organizations WHERE id = ANY($1)`, [orgIds])
  await pool.end()
})

// ── start route ────────────────────────────────────────────────────────────

test('start: redirects to Google with PKCE, state, nonce and the exact registered redirect URI', async () => {
  for (const [host, uri] of [
    ['subramaniampg.guru', 'https://subramaniampg.guru/api/okr-ally/google/callback'],
    ['app.subramaniampg.guru', 'https://app.subramaniampg.guru/api/okr-ally/google/callback'],
    ['localhost:3000', 'http://localhost:3000/api/okr-ally/google/callback'],
  ]) {
    const r = await googleStart(new NextRequest(`https://${host}/api/okr-ally/google/start?brand=goal_ally`, { headers: { host } }))
    expect(r.status).toBe(307)
    const u = new URL(r.headers.get('location')!)
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(u.searchParams.get('client_id')).toBe(CLIENT_ID)
    expect(u.searchParams.get('redirect_uri')).toBe(uri)
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.get('scope')).toBe('openid email profile')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    for (const k of ['state', 'nonce', 'code_challenge']) expect(u.searchParams.get(k)!.length).toBeGreaterThan(20)
    const c = r.headers.getSetCookie().find((x) => x.startsWith('okr_ally_google='))!
    expect(c).toMatch(/HttpOnly/i)
    expect(c).toMatch(/Path=\/api\/okr-ally\/google\/callback/)
  }
})

test('start: an unregistered host never gets a Google redirect', async () => {
  const r = await googleStart(new NextRequest('https://evil.example/api/okr-ally/google/start?brand=okr_ally', { headers: { host: 'evil.example' } }))
  expect(new URL(r.headers.get('location')!).pathname).toBe('/okr-ally')
  expect(r.headers.get('location')).toContain('signin_error=google_unavailable')
  expect(r.headers.get('location')).not.toContain('google.com')
})

// ── existing user ──────────────────────────────────────────────────────────

test('existing user: Google signs in to the SAME account (case-insensitive), no duplicate', async () => {
  const email = em('existing')
  const id = await mkUser(email)
  await pool.query(`INSERT INTO user_credit_balance (user_id, credits_remaining) VALUES ($1, 7)`, [id])
  const r = await loginWithGoogle({ email: email.toUpperCase().replace('@EXAMPLE.COM', '@Example.com') })
  expect(r.location.pathname).toBe('/okr-ally')
  expect(r.location.search).toBe('')
  expect(r.sessionCookie).toBe(id) // regular user: bare id cookie, same as the emailed code
  expect(r.setCookie.find((c) => c.startsWith('okr_ally_session='))).toMatch(/Max-Age=604800/)
  expect(await countUsers(email)).toBe(1)
  const bal = await pool.query(`SELECT credits_remaining FROM user_credit_balance WHERE user_id=$1`, [id])
  expect(bal.rows[0].credits_remaining).toBe(7)
  const m = await meFor(r.sessionCookie!)
  expect(m.authenticated).toBe(true)
  expect(m.user.id).toBe(id)
  expect(m.personalCredits).toBe(7)
})

// ── new user ───────────────────────────────────────────────────────────────

test('new user: created once, bare account — no org, no admin, no credits (same as emailed code)', async () => {
  const email = em('new')
  expect(await countUsers(email)).toBe(0)
  const r = await loginWithGoogle({ email }, { brand: 'goal_ally' })
  expect(r.location.pathname).toBe('/goal-ally')
  const rows = await userByEmail(email)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ is_admin: false, is_org_admin: false, organization_id: null, is_demo: false })
  expect(r.sessionCookie).toBe(rows[0].id)
  const txns = await pool.query(`SELECT 1 FROM credit_transactions WHERE user_id=$1`, [rows[0].id])
  const bal = await pool.query(`SELECT 1 FROM user_credit_balance WHERE user_id=$1 AND credits_remaining>0`, [rows[0].id])
  expect(txns.rowCount).toBe(0)
  expect(bal.rowCount).toBe(0)
  // signing in a second time must not create another row
  await loginWithGoogle({ email })
  expect(await countUsers(email)).toBe(1)
})

// ── invited users ──────────────────────────────────────────────────────────

test('invited employee (allocated credits by email): same account, org + org credits intact and separate from personal', async () => {
  const email = em('employee')
  const orgId = await mkOrg(`GSI Co ${tag}`)
  const id = await mkUser(email, { orgId })
  await pool.query(`INSERT INTO org_credit_balance (user_id, organization_id, credits_remaining) VALUES ($1,$2,4)`, [id, orgId])
  await pool.query(`INSERT INTO user_credit_balance (user_id, credits_remaining) VALUES ($1, 2)`, [id])
  const r = await loginWithGoogle({ email })
  expect(r.sessionCookie).toBe(id)
  const m = await meFor(r.sessionCookie!)
  expect(m.user.organizationId).toBe(orgId)
  expect(m.user.isOrgAdmin).toBe(false)
  expect(m.personalCredits).toBe(2)
  expect(m.orgCredits).toEqual([expect.objectContaining({ organizationId: orgId, credits: 4 })])
  expect(m.creditsRemaining).toBe(6)
  expect((await pool.query(`SELECT credits_remaining FROM org_credit_balance WHERE user_id=$1`, [id])).rows[0].credits_remaining).toBe(4)
  expect((await pool.query(`SELECT credits_remaining FROM user_credit_balance WHERE user_id=$1`, [id])).rows[0].credits_remaining).toBe(2)
})

test('invited admin (pending invite, no account yet): sign-in alone does NOT grant admin; invite is shown for explicit accept', async () => {
  const email = em('invitee')
  const orgId = await mkOrg(`GSI Invite Co ${tag}`, email)
  const r = await loginWithGoogle({ email })
  const rows = await userByEmail(email)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ is_org_admin: false, organization_id: null, is_admin: false })
  const m = await meFor(r.sessionCookie!)
  expect(m.pendingAdminInvite).toMatchObject({ organizationName: `GSI Invite Co ${tag}` })
  const org = await pool.query(`SELECT pending_admin_email FROM organizations WHERE id=$1`, [orgId])
  expect(org.rows[0].pending_admin_email).toBe(email) // still pending
})

// ── admins ─────────────────────────────────────────────────────────────────

test('platform admin: gets the 24h signed token (not a bare id); admin rights come from the DB only', async () => {
  const email = em('admin')
  const id = await mkUser(email, { admin: true })
  const r = await loginWithGoogle({ email })
  expect(r.sessionCookie).not.toBe(id)
  expect(r.sessionCookie!.split('.')).toHaveLength(3)
  expect(verifyAdminSession(r.sessionCookie!)).toEqual({ userId: id })
  expect(r.setCookie.find((c) => c.startsWith('okr_ally_session='))).toMatch(/Max-Age=86400/)
  expect((await meFor(r.sessionCookie!)).user.isAdmin).toBe(true)
  // a bare id for an admin is still refused
  expect((await meFor(id)).authenticated).toBe(false)
})

test('org admin: stays org admin of the same org, nothing else changes', async () => {
  const email = em('orgadmin')
  const orgId = await mkOrg(`GSI Admin Co ${tag}`)
  const id = await mkUser(email, { orgId, orgAdmin: true })
  const r = await loginWithGoogle({ email })
  const m = await meFor(r.sessionCookie!)
  expect(m.user).toMatchObject({ id, isOrgAdmin: true, isAdmin: false, organizationId: orgId })
})

// ── rejections ─────────────────────────────────────────────────────────────

test('rejects: unverified email, wrong nonce/audience/issuer/expiry — no user created, no session', async () => {
  const cases: [string, Claims | ((n: string) => Claims), string][] = [
    ['unverified', { email_verified: false }, 'google_unverified'],
    ['unverified-str', { email_verified: 'false' }, 'google_unverified'],
    ['nonce', { nonce: 'not-the-nonce' }, 'google_failed'],
    ['aud', { aud: 'someone-elses-client' }, 'google_failed'],
    ['iss', { iss: 'https://evil.example' }, 'google_failed'],
    ['exp', { exp: Math.floor(Date.now() / 1000) - 10 }, 'google_failed'],
  ]
  for (const [n, extra, code] of cases) {
    const email = em(`rej-${n}`)
    const r = await loginWithGoogle({ ...(extra as Claims), email })
    expect(r.sessionCookie, n).toBeNull()
    expect(r.location.searchParams.get('signin_error'), n).toBe(code)
    expect(await countUsers(email), n).toBe(0)
  }
})

test('rejects: tampered state, missing state cookie, other host, forged cookie, Google error', async () => {
  const e1 = em('rej-state')
  let r = await loginWithGoogle({ email: e1 }, { tamperState: true })
  expect(r.sessionCookie).toBeNull(); expect(r.location.searchParams.get('signin_error')).toBe('google_failed')
  r = await loginWithGoogle({ email: e1 }, { dropCookie: true })
  expect(r.sessionCookie).toBeNull(); expect(r.location.searchParams.get('signin_error')).toBe('google_failed')
  r = await loginWithGoogle({ email: e1 }, { callbackHost: 'app.subramaniampg.guru' })
  expect(r.sessionCookie).toBeNull(); expect(r.location.searchParams.get('signin_error')).toBe('google_failed')
  expect(await countUsers(e1)).toBe(0)

  // forged cookie (not signed with our secret)
  const forged = Buffer.from(JSON.stringify({ state: 's', nonce: 'n', verifier: 'v', brand: 'okr_ally', returnTo: null, redirectUri: 'http://localhost:3000/api/okr-ally/google/callback', iat: Date.now() })).toString('base64url') + '.AAAA'
  const f = await googleCallback(new NextRequest(`http://${HOST}/api/okr-ally/google/callback?code=x&state=s`, { headers: { host: HOST, cookie: `okr_ally_google=${forged}` } }))
  expect(f.headers.getSetCookie().some((c) => c.startsWith('okr_ally_session='))).toBe(false)
  expect(f.headers.get('location')).toContain('signin_error=google_failed')

  // user pressed "Cancel" at Google
  const s = await googleStart(new NextRequest(`http://${HOST}/api/okr-ally/google/start?brand=goal_ally`, { headers: { host: HOST } }))
  const cookie = s.cookies.get('okr_ally_google')!.value
  const c = await googleCallback(new NextRequest(`http://${HOST}/api/okr-ally/google/callback?error=access_denied`, { headers: { host: HOST, cookie: `okr_ally_google=${cookie}` } }))
  expect(c.headers.get('location')).toBe(`http://${HOST}/goal-ally?signin_error=google_cancelled`)
})

test('returnTo: a same-site Pricing path is honoured; an external or protocol-relative one is ignored', async () => {
  const email = em('return')
  let r = await loginWithGoogle({ email }, { returnTo: '/okr-ally?tab=pricing&plan=individual' })
  expect(r.location.pathname + r.location.search).toBe('/okr-ally?tab=pricing&plan=individual')
  for (const bad of ['https://evil.example', '//evil.example', '/admin/customers', '/okr-ally//x', '/okr-ally\\x']) {
    r = await loginWithGoogle({ email }, { returnTo: bad })
    expect(r.location.origin, bad).toBe(`http://${HOST}`)
    expect(r.location.pathname, bad).toBe('/okr-ally')
  }
})

test('state cookie is one-shot: cleared on return', async () => {
  const r = await loginWithGoogle({ email: em('oneshot') })
  const c = r.setCookie.find((x) => x.startsWith('okr_ally_google='))!
  expect(c).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/)
})

// ── emailed-code login: shared cookie code ────────────────────────────────

test('OTP regression: the shared session helper the emailed-code route now uses issues the unchanged cookies', async () => {
  // The code store is Sanity (a hosted service), which this in-process suite
  // deliberately never touches; the part of the OTP verify route that changed
  // is only the cookie-setting, so test that part directly.
  const regular = NextResponse.json({ ok: true })
  applySessionCookie(regular, { id: '11111111-1111-1111-1111-111111111111', is_admin: false }, 'subramaniampg.guru')
  const rc = regular.headers.getSetCookie()[0]
  expect(rc).toContain('okr_ally_session=11111111-1111-1111-1111-111111111111')
  expect(rc).toMatch(/Max-Age=604800/); expect(rc).toMatch(/Domain=\.subramaniampg\.guru/)
  expect(rc).toMatch(/HttpOnly/i); expect(rc).toMatch(/SameSite=lax/i); expect(rc).toMatch(/Path=\//)
  const admin = NextResponse.json({ ok: true })
  applySessionCookie(admin, { id: '22222222-2222-2222-2222-222222222222', is_admin: true }, 'localhost:3000')
  const ac = admin.headers.getSetCookie()[0]
  expect(ac).toMatch(/Max-Age=86400/); expect(ac).not.toMatch(/Domain=/)
  const val = decodeURIComponent(ac.split(';')[0].split('=')[1])
  expect(verifyAdminSession(val)).toEqual({ userId: '22222222-2222-2222-2222-222222222222' })
})

test('OTP regression: the verify route still loads and rejects a wrong code with no session', async () => {
  // Read-only: asks the (unauthenticated, dummy-token) code store, which fails
  // closed — the route must answer with an error and set no session cookie.
  const r = await otpVerify(new NextRequest(`http://${HOST}/api/okr-ally/sign-in-code/verify`, {
    method: 'POST', headers: { host: HOST, 'content-type': 'application/json' },
    body: JSON.stringify({ email: em('otp-none'), code: '000000', brand: 'okr_ally' }),
  }))
  expect(r.status).toBeGreaterThanOrEqual(400)
  expect(r.headers.getSetCookie().some((c) => c.startsWith('okr_ally_session='))).toBe(false)
  expect(await countUsers(em('otp-none'))).toBe(0)
})
