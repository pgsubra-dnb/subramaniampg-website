import crypto from 'node:crypto'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { Pool } from 'pg'

/**
 * "View demo company admin" — PGS's sales-demo view of the real Company Admin
 * screen, loaded with the "Sample Industries" demo organization.
 *
 * Covers:
 *  1. Access: only PGS's own admin login can open it (server-checked). A normal
 *     user, a real Company Admin and any other is_admin get 403.
 *  2. Shape of the sample data (8 people on example.com, pool, usage mix,
 *     confirmed context, fake GSTIN).
 *  3. A full demo run — allocate, CSV upload, reclaim, usage report + PDF,
 *     context edit, invite → view as invited admin → accept, transfer, review
 *     attempt, reset, exit — while every real row is snapshotted before and
 *     compared after: real balances, allocations, ledger, invoices and the
 *     invoice counter must be byte-identical.
 *
 * API-level only (no browser, no Sanity sign-in): sessions are minted the same
 * way the app does — a bare user id for a regular user, a signed token for an
 * admin. Needs a THROWAWAY database (see playwright.config.ts).
 */

const BASE = 'http://localhost:3200'
const { DATABASE_URL, OKR_ALLY_SESSION_SECRET } = process.env
if (!DATABASE_URL || !OKR_ALLY_SESSION_SECRET) throw new Error('demo-company-admin e2e: env not set')
const pool = new Pool({ connectionString: DATABASE_URL })

const PGS_EMAIL = 'pgs@embiggen.co.in'
const SEED_EMAIL = 'okr-ally-demo-seed@embiggen.co.in'
const tag = crypto.randomBytes(4).toString('hex')

function adminToken(userId: string): string {
  const body = `${userId}.${Date.now()}`
  return `${body}.${crypto.createHmac('sha256', OKR_ALLY_SESSION_SECRET!).update(body).digest('base64url')}`
}

// ── Fixture: real people, a real company, PGS, a seed library ──────────────

interface Fixture {
  pgsId: string
  pgsCreated: boolean
  otherAdminId: string
  plainUserId: string
  plainEmail: string
  realOrgId: string
  realAdminId: string
  realEmpId: string
  realEmpEmail: string
  seedCreated: string[]
}
let fx: Fixture

async function mkUser(email: string, extra: { is_admin?: boolean; org?: string; orgAdmin?: boolean } = {}) {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO users (email, name, is_admin, organization_id, is_org_admin) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [email, email.split('@')[0], extra.is_admin ?? false, extra.org ?? null, extra.orgAdmin ?? false]
  )
  return r.rows[0].id
}

async function ensureSeedLibrary(): Promise<string[]> {
  const acct = await pool.query<{ id: string }>(
    `INSERT INTO users (email, name, is_demo) VALUES ($1, 'OKR Ally Demo Seed', TRUE)
     ON CONFLICT (email) DO UPDATE SET is_demo = TRUE RETURNING id`,
    [SEED_EMAIL]
  )
  const created: string[] = []
  for (const brand of ['okr_ally', 'goal_ally'] as const) {
    const have = await pool.query(
      `SELECT 1 FROM submissions WHERE user_id = $1 AND idempotency_key LIKE 'demo-seed:%' AND coalesce(brand,'okr_ally') = $2`,
      [acct.rows[0].id, brand]
    )
    if (have.rows[0]) continue
    for (const k of [1, 2]) {
      const key = `demo-seed:e2e-${tag}-${brand}-${k}`
      const s = await pool.query<{ id: string }>(
        `INSERT INTO submissions (user_id, objective, krs, context_snapshot, idempotency_key, status, brand, is_demo)
         VALUES ($1, $2, $3::jsonb, '{}'::jsonb, $4, 'complete', $5, TRUE) RETURNING id`,
        [acct.rows[0].id, `Seed ${brand} ${k}`, JSON.stringify([{ text: 'KR', initiatives: [] }]), key, brand]
      )
      await pool.query(
        `INSERT INTO reviews (submission_id, criteria_scores, overall_score, objective_feedback, key_result_feedback,
                              suggested_okr_options, rubric_version, model_version)
         VALUES ($1, '[]'::jsonb, 6.5, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'e2e', 'e2e')`,
        [s.rows[0].id]
      )
      created.push(s.rows[0].id)
    }
  }
  return created
}

test.beforeAll(async () => {
  const existingPgs = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [PGS_EMAIL])
  let pgsId: string
  let pgsCreated = false
  if (existingPgs.rows[0]) {
    pgsId = existingPgs.rows[0].id
    await pool.query(`UPDATE users SET is_admin = TRUE WHERE id = $1`, [pgsId])
  } else {
    pgsId = await mkUser(PGS_EMAIL, { is_admin: true })
    pgsCreated = true
  }
  const otherAdminId = await mkUser(`okr-e2e-dca-admin-${tag}@embiggen.co.in`, { is_admin: true })
  const plainEmail = `okr-e2e-dca-plain-${tag}@embiggen.co.in`
  const plainUserId = await mkUser(plainEmail)
  await pool.query(`INSERT INTO user_credit_balance (user_id, credits_remaining) VALUES ($1, 7)`, [plainUserId])

  const org = await pool.query<{ id: string }>(
    `INSERT INTO organizations (name, gstin, registered_address, credits_purchased, credits_allocated,
                                company_context, business_context, context_confirmed_at)
     VALUES ($1, $2, 'Real address', 50, 10, 'Real co', 'Real biz', now()) RETURNING id`,
    [`E2E Real Co ${tag}`, `29E2E${tag.toUpperCase()}1Z5`]
  )
  const realOrgId = org.rows[0].id
  const realAdminId = await mkUser(`okr-e2e-dca-orgadmin-${tag}@embiggen.co.in`, { org: realOrgId, orgAdmin: true })
  const realEmpEmail = `okr-e2e-dca-emp-${tag}@embiggen.co.in`
  const realEmpId = await mkUser(realEmpEmail, { org: realOrgId })
  await pool.query(
    `INSERT INTO organization_allocations (organization_id, user_id, email, credits_allocated) VALUES ($1, $2, $3, 10)`,
    [realOrgId, realEmpId, realEmpEmail]
  )
  await pool.query(`INSERT INTO org_credit_balance (user_id, organization_id, credits_remaining) VALUES ($1, $2, 10)`, [
    realEmpId,
    realOrgId,
  ])
  const seedCreated = await ensureSeedLibrary()
  fx = { pgsId, pgsCreated, otherAdminId, plainUserId, plainEmail, realOrgId, realAdminId, realEmpId, realEmpEmail, seedCreated }
})

test.afterAll(async () => {
  // Any demo org left by a failed run.
  const orgs = await pool.query<{ id: string }>(`SELECT id FROM organizations WHERE is_demo`)
  for (const o of orgs.rows) {
    await pool.query(`DELETE FROM credit_transactions WHERE organization_id = $1`, [o.id])
    await pool.query(
      `DELETE FROM reviews WHERE submission_id IN (SELECT s.id FROM submissions s JOIN users u ON u.id = s.user_id WHERE u.organization_id = $1 AND u.is_demo)`,
      [o.id]
    )
    await pool.query(`DELETE FROM submissions WHERE user_id IN (SELECT id FROM users WHERE organization_id = $1 AND is_demo)`, [o.id])
    await pool.query(`DELETE FROM org_credit_balance WHERE organization_id = $1`, [o.id])
    await pool.query(`DELETE FROM organization_allocations WHERE organization_id = $1`, [o.id])
    await pool.query(`DELETE FROM users WHERE organization_id = $1 AND is_demo`, [o.id])
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [o.id])
  }
  await pool.query(`DELETE FROM users WHERE is_demo AND email LIKE '%@example.com' AND organization_id IS NULL`)
  const ids = [fx.otherAdminId, fx.plainUserId, fx.realAdminId, fx.realEmpId]
  await pool.query(`DELETE FROM org_credit_balance WHERE user_id = ANY($1)`, [ids])
  await pool.query(`DELETE FROM organization_allocations WHERE organization_id = $1`, [fx.realOrgId])
  await pool.query(`DELETE FROM user_credit_balance WHERE user_id = ANY($1)`, [ids])
  await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [ids])
  await pool.query(`DELETE FROM organizations WHERE id = $1`, [fx.realOrgId])
  if (fx.seedCreated.length) {
    await pool.query(`DELETE FROM reviews WHERE submission_id = ANY($1)`, [fx.seedCreated])
    await pool.query(`DELETE FROM submissions WHERE id = ANY($1)`, [fx.seedCreated])
  }
  if (fx.pgsCreated) await pool.query(`DELETE FROM users WHERE id = $1`, [fx.pgsId])
  await pool.end()
})

// ── Helpers ────────────────────────────────────────────────────────────────

const regular = (id: string) => `okr_ally_session=${id}`
const admin = (id: string) => `okr_ally_session=${adminToken(id)}`

function demoCookieFrom(setCookie: string | undefined): string {
  const m = (setCookie || '').match(/okr_ally_demo=([^;]+)/)
  if (!m) throw new Error('no okr_ally_demo cookie set')
  return m[1]
}

async function startCompanyDemo(request: APIRequestContext, cookie: string, brand = 'okr_ally') {
  return request.post(`${BASE}/api/okr-ally/demo/start`, {
    headers: { cookie },
    data: { brand, mode: 'corporate' },
  })
}

/** PGS's real session + the demo cookie, as the browser would send them. */
function asDemo(demo: string): string {
  return `${admin(fx.pgsId)}; okr_ally_demo=${demo}`
}

/** Every non-demo row the demo must never read-modify. */
async function snapshotReal() {
  const q = async (sql: string) => JSON.stringify((await pool.query(sql)).rows)
  return {
    users: await q(`SELECT id, email, organization_id, is_org_admin, is_admin FROM users WHERE NOT is_demo ORDER BY id`),
    orgs: await q(
      `SELECT id, name, credits_purchased, credits_allocated, company_context, business_context, context_confirmed_at,
              pending_admin_email FROM organizations WHERE NOT is_demo ORDER BY id`
    ),
    orgBal: await q(
      `SELECT b.* FROM org_credit_balance b JOIN organizations o ON o.id = b.organization_id WHERE NOT o.is_demo ORDER BY user_id, organization_id`
    ),
    allocs: await q(
      `SELECT a.* FROM organization_allocations a JOIN organizations o ON o.id = a.organization_id WHERE NOT o.is_demo ORDER BY a.id`
    ),
    personal: await q(`SELECT b.* FROM user_credit_balance b JOIN users u ON u.id = b.user_id WHERE NOT u.is_demo ORDER BY user_id`),
    ledger: await q(`SELECT c.* FROM credit_transactions c JOIN users u ON u.id = c.user_id WHERE NOT u.is_demo ORDER BY c.id`),
    invoices: await q(`SELECT count(*) AS n FROM invoices`),
    counters: await q(`SELECT * FROM invoice_counters ORDER BY 1`),
  }
}

// ── 1. Access ──────────────────────────────────────────────────────────────

test('demo company admin: only PGS can open it — normal user, real Company Admin, other admin all 403', async ({ request }) => {
  expect((await startCompanyDemo(request, '')).status()).toBe(403)
  expect((await startCompanyDemo(request, regular(fx.plainUserId))).status()).toBe(403)
  expect((await startCompanyDemo(request, regular(fx.realAdminId))).status()).toBe(403)
  expect((await startCompanyDemo(request, admin(fx.otherAdminId))).status()).toBe(403)
  expect(await pool.query(`SELECT 1 FROM organizations WHERE is_demo`).then((r) => r.rowCount)).toBe(0)

  // The button is offered to PGS only.
  const meOther = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: { cookie: admin(fx.otherAdminId) } })).json()
  expect(meOther.canOpenDemoCompany).toBe(false)
  const meReal = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: { cookie: regular(fx.realAdminId) } })).json()
  expect(meReal.canOpenDemoCompany).toBe(false)
  const mePgs = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: { cookie: admin(fx.pgsId) } })).json()
  expect(mePgs.canOpenDemoCompany).toBe(true)
})

// ── 2 + 3. Shape, full run, real data untouched ────────────────────────────

test('demo company admin: sample data shape, full run on demo data only, real records unchanged', async ({ request }) => {
  test.setTimeout(180_000)
  const before = await snapshotReal()

  const start = await startCompanyDemo(request, admin(fx.pgsId), 'goal_ally')
  expect(start.status()).toBe(200)
  const startJson = await start.json()
  expect(startJson.redirect).toBe('/goal-ally?tab=company')
  let demo = demoCookieFrom(start.headers()['set-cookie'])
  const h = () => ({ cookie: asDemo(demo) })

  // Shape
  const org = (await pool.query(`SELECT * FROM organizations WHERE is_demo`)).rows
  expect(org).toHaveLength(1)
  expect(org[0].name).toBe('Sample Industries')
  expect(org[0].gstin).toMatch(/^DEMO-/)
  expect(org[0].credits_purchased).toBe(200)
  expect(org[0].credits_allocated).toBe(120)
  expect(org[0].context_confirmed_at).not.toBeNull()
  const people = (await pool.query(`SELECT * FROM users WHERE organization_id = $1 ORDER BY is_org_admin DESC, email`, [org[0].id])).rows
  expect(people).toHaveLength(8)
  for (const p of people) {
    expect(p.is_demo).toBe(true)
    expect(p.email).toMatch(/@example\.com$/)
  }
  const usage = (
    await pool.query<{ email: string; used: number }>(
      `SELECT u.email, count(s.id)::int AS used FROM users u LEFT JOIN submissions s ON s.user_id = u.id
        WHERE u.organization_id = $1 AND NOT u.is_org_admin GROUP BY u.email`,
      [org[0].id]
    )
  ).rows
  const used = usage.map((u) => u.used).sort((a, b) => b - a)
  expect(used).toEqual([8, 7, 6, 1, 1, 0, 0])

  // /me and the real Company Admin status route both see ONLY the demo org.
  const me = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: h() })).json()
  expect(me.isDemo).toBe(true)
  expect(me.demoCorporate).toBe(true)
  expect(me.demoRole).toBe('admin')
  expect(me.user.organizationId).toBe(org[0].id)
  const status = await (await request.get(`${BASE}/api/okr-ally/org/status`, { headers: h() })).json()
  expect(status.organization.name).toBe('Sample Industries')
  expect(status.poolAvailable).toBe(80)

  // "View as employee" and back.
  const vaEmp = await request.post(`${BASE}/api/okr-ally/demo/view-as`, { headers: h(), data: { role: 'employee', brand: 'goal_ally' } })
  expect(vaEmp.status()).toBe(200)
  const empCookie = demoCookieFrom(vaEmp.headers()['set-cookie'])
  const meEmp = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: { cookie: asDemo(empCookie) } })).json()
  expect(meEmp.demoRole).toBe('employee')
  expect(meEmp.orgContext.confirmed).toBe(true)
  // The employee is not the Company Admin.
  expect((await request.get(`${BASE}/api/okr-ally/org/status`, { headers: { cookie: asDemo(empCookie) } })).status()).toBe(403)

  // Allocate: example.com works (new demo account) …
  const a1 = await request.post(`${BASE}/api/okr-ally/org/allocate`, {
    headers: h(),
    data: { email: 'new.joiner@example.com', credits: 5, brand: 'goal_ally' },
  })
  expect(a1.status()).toBe(200)
  expect((await a1.json()).emailed).toBe(false)
  const nj = (await pool.query(`SELECT is_demo, organization_id FROM users WHERE email = 'new.joiner@example.com'`)).rows[0]
  expect(nj.is_demo).toBe(true)
  expect(nj.organization_id).toBe(org[0].id)
  // … a real person's email, or any non-example address, is refused.
  for (const email of [fx.plainEmail, fx.realEmpEmail, `someone-${tag}@gmail.com`]) {
    const r = await request.post(`${BASE}/api/okr-ally/org/allocate`, { headers: h(), data: { email, credits: 1 } })
    expect(r.status()).toBe(400)
  }
  expect(await pool.query(`SELECT 1 FROM users WHERE email = $1`, [`someone-${tag}@gmail.com`]).then((r) => r.rowCount)).toBe(0)

  // CSV upload: all-example file works; one real address rejects the whole file.
  const csv = (rows: string) => ({
    file: { name: 'alloc.csv', mimeType: 'text/csv', buffer: Buffer.from(`email,reviews\n${rows}`) },
    brand: 'goal_ally',
  })
  const bad = await request.post(`${BASE}/api/okr-ally/org/allocate/bulk`, {
    headers: h(),
    multipart: csv(`csv.one@example.com,2\n${fx.plainEmail},2\n`),
  })
  expect(bad.status()).toBe(400)
  expect(await pool.query(`SELECT 1 FROM users WHERE email = 'csv.one@example.com'`).then((r) => r.rowCount)).toBe(0)
  const good = await request.post(`${BASE}/api/okr-ally/org/allocate/bulk`, {
    headers: h(),
    multipart: csv(`csv.one@example.com,2\ncsv.two@example.com,3\n`),
  })
  expect(good.status()).toBe(200)

  // Reclaim, usage report, PDF.
  const kavya = people.find((p) => p.name === 'Kavya Iyer')!
  const rc = await request.post(`${BASE}/api/okr-ally/org/reclaim`, { headers: h(), data: { email: kavya.email } })
  expect(rc.status()).toBe(200)
  expect((await rc.json()).reclaimed).toBe(18)
  const rep = await request.get(`${BASE}/api/okr-ally/org/report?email=${encodeURIComponent(kavya.email)}&brand=goal_ally`, {
    headers: h(),
  })
  expect(rep.status()).toBe(200)
  const pdf = await request.get(`${BASE}/api/okr-ally/org/report/pdf?email=${encodeURIComponent(kavya.email)}&brand=goal_ally`, {
    headers: h(),
  })
  expect(pdf.status()).toBe(200)
  expect(pdf.headers()['content-type']).toContain('pdf')

  // Org credits only — no demo person ever gets a personal balance.
  const personalDemo = await pool.query(
    `SELECT 1 FROM user_credit_balance b JOIN users u ON u.id = b.user_id WHERE u.is_demo AND u.email LIKE '%@example.com'`
  )
  expect(personalDemo.rowCount).toBe(0)

  // Context edit works on the demo org.
  const ctx = await request.post(`${BASE}/api/okr-ally/org/context`, {
    headers: h(),
    data: { companyContext: 'Edited in demo', businessContext: 'Edited biz' },
  })
  expect(ctx.status()).toBe(200)

  // No live AI review in the demo company.
  const rv = await request.post(`${BASE}/api/okr-ally/review`, {
    headers: h(),
    data: { idempotencyKey: `e2e-${tag}`, objective: 'x', krs: [{ text: 'y' }], context_snapshot: {} },
  })
  expect(rv.status()).toBe(403)
  expect((await rv.json()).code).toBe('demo_reviews_off')

  // Admin handover by invite: real address refused; example.com shows the full flow.
  expect((await request.post(`${BASE}/api/okr-ally/org/invite-admin`, { headers: h(), data: { email: fx.plainEmail } })).status()).toBe(400)
  const inv = await request.post(`${BASE}/api/okr-ally/org/invite-admin`, { headers: h(), data: { email: 'new.admin@example.com' } })
  expect(inv.status()).toBe(200)
  const meInv = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: h() })).json()
  expect(meInv.demoPendingInvite).toBe('new.admin@example.com')
  const va = await request.post(`${BASE}/api/okr-ally/demo/view-as`, { headers: h(), data: { role: 'invitee', brand: 'goal_ally' } })
  expect(va.status()).toBe(200)
  demo = demoCookieFrom(va.headers()['set-cookie'])
  const meInvitee = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: h() })).json()
  expect(meInvitee.demoRole).toBe('invitee')
  expect(meInvitee.pendingAdminInvite?.organizationName).toBe('Sample Industries')
  const acc = await request.post(`${BASE}/api/okr-ally/org/accept-admin-invite`, { headers: h(), data: { brand: 'goal_ally' } })
  expect(acc.status()).toBe(200)
  const meNewAdmin = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: h() })).json()
  expect(meNewAdmin.demoRole).toBe('admin')

  // Transfer to an existing member.
  const rahul = people.find((p) => p.name === 'Rahul Mehta')!
  const tr = await request.post(`${BASE}/api/okr-ally/org/transfer-admin`, { headers: h(), data: { targetUserId: rahul.id } })
  expect(tr.status()).toBe(200)

  // A real Company Admin cannot reach a demo account either.
  const cross = await request.post(`${BASE}/api/okr-ally/org/allocate`, {
    headers: { cookie: regular(fx.realAdminId) },
    data: { email: 'csv.one@example.com', credits: 1 },
  })
  expect(cross.status()).toBe(400)

  // Reset: a fresh sample company replaces the old one.
  const reset = await request.post(`${BASE}/api/okr-ally/demo/reset`, { headers: h(), data: { brand: 'goal_ally' } })
  expect(reset.status()).toBe(200)
  demo = demoCookieFrom(reset.headers()['set-cookie'])
  const orgsAfterReset = (await pool.query(`SELECT id, credits_allocated FROM organizations WHERE is_demo`)).rows
  expect(orgsAfterReset).toHaveLength(1)
  expect(orgsAfterReset[0].id).not.toBe(org[0].id)
  expect(orgsAfterReset[0].credits_allocated).toBe(120)
  expect(await pool.query(`SELECT 1 FROM users WHERE email LIKE 'csv.%@example.com'`).then((r) => r.rowCount)).toBe(0)

  // Exit: everything demo is gone; PGS's real session still works.
  const exit = await request.post(`${BASE}/api/okr-ally/demo/exit`, { headers: h(), data: { brand: 'goal_ally' } })
  expect(exit.status()).toBe(200)
  expect(await pool.query(`SELECT 1 FROM organizations WHERE is_demo`).then((r) => r.rowCount)).toBe(0)
  expect(await pool.query(`SELECT 1 FROM users WHERE is_demo AND email LIKE '%@example.com'`).then((r) => r.rowCount)).toBe(0)
  const mePgs = await (await request.get(`${BASE}/api/okr-ally/me`, { headers: { cookie: admin(fx.pgsId) } })).json()
  expect(mePgs.user.isAdmin).toBe(true)
  expect(mePgs.isDemo).toBe(false)

  // Real data: identical.
  expect(await snapshotReal()).toEqual(before)
})
