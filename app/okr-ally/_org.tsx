'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AllyRow, Btn, T } from './_ui'
import { type Brand, DEFAULT_BRAND, vocab, reviewCount } from '@/lib/okrAllyBrand'

/**
 * Company Admin screen — visible only to `is_org_admin` (the tab itself is
 * hidden otherwise, and every /api/okr-ally/org/* route 403s a non-admin).
 *
 * Pool status, allocate-to-employee, reclaim-unused, and a per-employee usage
 * report (+ PDF). Every figure here is scoped to this one organization and is
 * completely independent of any employee's personal OKR Ally account.
 */

interface OrgStatus {
  organization: { id: string; name: string; gstin: string; registeredAddress: string }
  poolPurchased: number
  poolAllocated: number
  poolAvailable: number
  companyContext: string | null
  businessContext: string | null
  contextConfirmedAt: string | null
  pendingAdminEmail: string | null
  pendingAdminInvitedAt: string | null
}

// Company context gets more room (matches the individual review form); business
// context stays at 1000. Kept in sync with ORG_CONTEXT_MAX / ORG_COMPANY_CONTEXT_MAX
// in lib/okrAllyOrg.ts.
const COMPANY_CONTEXT_MAX = 2000
const BUSINESS_CONTEXT_MAX = 1000

interface Report {
  organizationName: string
  email: string
  name: string | null
  allocated: number
  reclaimed: number
  used: number
  remaining: number
  ledger: { credits: number; at: string; kind: 'allocation' | 'reclaim' }[]
}

const input: React.CSSProperties = {
  width: '100%',
  padding: '9px 11px',
  border: `1px solid ${T.hairline}`,
  borderRadius: 8,
  fontSize: 13.5,
  outline: 'none',
}

const card: React.CSSProperties = {
  background: T.card,
  border: `1px solid ${T.hairline}`,
  borderRadius: 12,
  padding: 16,
  marginBottom: 14,
}

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })

export default function OrgAdminScreen({
  onPoolChange,
  brand = DEFAULT_BRAND,
  isDemo = false,
}: {
  onPoolChange?: () => void
  brand?: Brand
  /** Demo sample company — notification messages say no email was sent. */
  isDemo?: boolean
}) {
  const v = vocab(brand)
  const [status, setStatus] = useState<OrgStatus | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(() => {
    fetch('/api/okr-ally/org/status')
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json()).error || r.statusText))))
      .then((s: OrgStatus) => {
        setStatus(s)
        setErr(null)
      })
      .catch((e) => setErr(String(e.message || e)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const refresh = useCallback(() => {
    load()
    onPoolChange?.()
  }, [load, onPoolChange])

  if (err) return <p style={{ color: T.error, fontSize: 14 }}>{err}</p>
  if (!status) return <p style={{ color: T.muted, fontSize: 14 }}>Loading…</p>

  return (
    <div>
      <AllyRow>
        You&apos;re the admin for <strong>{status.organization.name}</strong>. Buy {v.reviews} on the{' '}
        <a href={`${v.path}/corporate`} style={{ color: T.emeraldDark, fontWeight: 600 }}>
          corporate page
        </a>
        , then hand them to your team here.
      </AllyRow>

      <div style={{ ...card, display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        <PoolStat label="Purchased" value={status.poolPurchased} />
        <PoolStat label="Allocated" value={status.poolAllocated} />
        <PoolStat label="Available" value={status.poolAvailable} strong />
      </div>

      <ContextPanel status={status} onDone={refresh} />
      <AllocatePanel available={status.poolAvailable} brand={brand} isDemo={isDemo} onDone={refresh} />
      <BulkAllocatePanel brand={brand} isDemo={isDemo} onDone={refresh} />
      <ReclaimPanel brand={brand} onDone={refresh} />
      <ReportPanel brand={brand} />
      <TransferAdminPanel status={status} brand={brand} isDemo={isDemo} onDone={refresh} />

      <p style={{ fontSize: 11.5, color: T.muted, marginTop: 4 }}>
        {isDemo ? 'Demo company — no GSTIN.' : `GSTIN ${status.organization.gstin}.`} Company-allocated {v.reviews} are tracked separately from each
        employee&apos;s personal {v.reviews} and never touch them.
      </p>
      <p style={{ fontSize: 11.5, color: T.muted, marginTop: 10 }}>
        Can&apos;t reach the current admin to hand this over yourself?{' '}
        <a href="mailto:pgs@embiggen.co.in?subject=OKR%20Ally%20admin%20override%20request" style={{ color: T.emeraldDark, fontWeight: 600 }}>
          Email pgs@embiggen.co.in
        </a>{' '}
        for a manual override.
      </p>
    </div>
  )
}

function PoolStat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', color: T.gold }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: 'var(--font-inter), sans-serif',
          fontSize: strong ? 26 : 22,
          fontWeight: 600,
          color: strong ? T.emeraldDark : T.charcoal,
        }}
      >
        {value}
      </div>
    </div>
  )
}

function Msg({ m }: { m: { kind: 'ok' | 'err'; text: string } | null }) {
  if (!m) return null
  return (
    <p style={{ fontSize: 12.5, marginTop: 8, color: m.kind === 'err' ? T.error : T.emeraldDark }}>{m.text}</p>
  )
}

const textarea: React.CSSProperties = { ...input, minHeight: 90, lineHeight: 1.5, resize: 'vertical', fontFamily: 'inherit' }

function ContextPanel({ status, onDone }: { status: OrgStatus; onDone: () => void }) {
  const [company, setCompany] = useState(status.companyContext ?? '')
  const [business, setBusiness] = useState(status.businessContext ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const dirty =
    company.trim() !== (status.companyContext ?? '').trim() ||
    business.trim() !== (status.businessContext ?? '').trim()
  const published = status.contextConfirmedAt !== null

  async function publish() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ companyContext: company.trim(), businessContext: business.trim() }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ kind: 'err', text: j.error || 'Could not publish.' })
        return
      }
      setMsg({ kind: 'ok', text: 'Published. Your team can run reviews with this context now.' })
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was published.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 4 }}>
        Company context for your team
      </div>
      <p style={{ fontSize: 12, color: T.muted, margin: '0 0 12px', lineHeight: 1.5 }}>
        Every employee runs their review on the company and business context you set here — they can&apos;t
        change it, and each only adds their own role. Nothing takes effect until you publish.
      </p>

      {!published && (
        <div
          style={{
            border: `1px solid ${T.gold}`,
            borderRadius: 10,
            padding: '10px 12px',
            marginBottom: 14,
            background: T.goldTint,
            fontSize: 12.5,
            color: T.charcoal,
            lineHeight: 1.55,
          }}
        >
          <strong>Get this right before you publish.</strong> This is set once for your whole
          organization, not per employee. The moment your team starts running reviews, each one keeps the
          context it was run with — changing this later only affects reviews from that point forward, not
          anything already run.
        </div>
      )}

      <label style={{ display: 'block', fontSize: 12.5, color: T.muted, margin: '0 0 4px' }}>
        Company context — what the company does, who it serves, roughly how big it is
      </label>
      <textarea
        style={textarea}
        maxLength={COMPANY_CONTEXT_MAX}
        value={company}
        onChange={(e) => setCompany(e.target.value)}
        placeholder="A few sentences."
      />
      <label style={{ display: 'block', fontSize: 12.5, color: T.muted, margin: '12px 0 4px' }}>
        Business context — strategic direction, current challenges, opportunities, trends
      </label>
      <textarea
        style={textarea}
        maxLength={BUSINESS_CONTEXT_MAX}
        value={business}
        onChange={(e) => setBusiness(e.target.value)}
        placeholder="A few sentences."
      />

      <p style={{ fontSize: 11.5, color: T.muted, margin: '10px 0 0', lineHeight: 1.5 }}>
        {published ? (
          <>Published {fmtDate(status.contextConfirmedAt!)}. Republishing updates it for future reviews only —
          reviews already run keep the context they were run with.</>
        ) : (
          <>Not published yet — your team can&apos;t run reviews until you publish this.</>
        )}
      </p>

      <div style={{ marginTop: 10 }}>
        <Btn
          small
          onClick={publish}
          disabled={busy || !company.trim() || !business.trim() || (published && !dirty)}
        >
          {busy ? 'Publishing…' : published ? (dirty ? 'Confirm and publish changes' : 'Published') : 'Confirm and publish'}
        </Btn>
      </div>
      <Msg m={msg} />
    </div>
  )
}

function AllocatePanel({
  available,
  brand,
  isDemo,
  onDone,
}: {
  available: number
  brand: Brand
  isDemo: boolean
  onDone: () => void
}) {
  const v = vocab(brand)
  const [email, setEmail] = useState('')
  const [credits, setCredits] = useState('1')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  async function allocate() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/allocate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), credits: Number(credits), brand }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ kind: 'err', text: j.error || 'Allocation failed.' })
        return
      }
      setMsg({
        kind: 'ok',
        text:
          `${reviewCount(brand, j.credits)} allocated to ${j.email} ` +
          `(their company balance: ${j.employeeOrgBalance}; pool left: ${j.poolAvailable}). ` +
          (isDemo
            ? 'Email not sent (demo).'
            : j.emailed
              ? 'They have been emailed.'
              : 'Note: the notification email did not send.'),
      })
      setEmail('')
      setCredits('1')
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was allocated.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 10 }}>
        Allocate {v.reviews} to an employee
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: '2fr 1fr' }}>
        <input style={input} placeholder="employee email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input
          style={input}
          type="number"
          min={1}
          placeholder="how many"
          value={credits}
          onChange={(e) => setCredits(e.target.value)}
        />
      </div>
      <div style={{ marginTop: 10 }}>
        <Btn small onClick={allocate} disabled={busy || !email.trim() || !credits || Number(credits) < 1}>
          {busy ? 'Allocating…' : 'Allocate'}
        </Btn>
        <span style={{ fontSize: 11.5, color: T.muted, marginLeft: 10 }}>{available} available in the pool</span>
      </div>
      <p style={{ fontSize: 11.5, color: T.muted, marginTop: 8 }}>
        {isDemo
          ? 'Demo company: use any @example.com address. No email is sent. '
          : 'Creates the account if it doesn’t exist. The employee is emailed. '}
        Their reviews spend these before any personal {v.reviews}.
      </p>
      <Msg m={msg} />
    </div>
  )
}

interface BulkRowError {
  row: number
  email: string
  error: string
}

function BulkAllocatePanel({ brand, isDemo, onDone }: { brand: Brand; isDemo: boolean; onDone: () => void }) {
  const v = vocab(brand)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [rowErrors, setRowErrors] = useState<BulkRowError[] | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function upload() {
    if (!file) return
    setBusy(true)
    setMsg(null)
    setRowErrors(null)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('brand', brand)
      const res = await fetch('/api/okr-ally/org/allocate/bulk', { method: 'POST', body: form })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (Array.isArray(j.errors)) {
          setRowErrors(j.errors)
          setMsg({
            kind: 'err',
            text: `${j.errors.length} row${j.errors.length === 1 ? '' : 's'} failed — nothing was allocated.`,
          })
        } else {
          setMsg({ kind: 'err', text: j.error || 'Upload failed.' })
        }
        return
      }
      setMsg({
        kind: 'ok',
        text:
          `Allocated ${reviewCount(brand, j.totalCredits)} across ${j.allocated} employee${j.allocated === 1 ? '' : 's'}. ` +
          (isDemo ? 'Emails not sent (demo).' : 'Everyone has been emailed.'),
      })
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was allocated.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 10 }}>
        Bulk-allocate {v.reviews} from a CSV
      </div>
      <p style={{ fontSize: 12, color: T.muted, margin: '0 0 10px', lineHeight: 1.5 }}>
        Two columns: email and {v.reviews} to give each person.{' '}
        <a
          href={`/api/okr-ally/org/allocate/template?brand=${brand}`}
          style={{ color: T.emeraldDark, fontWeight: 600 }}
        >
          Download template
        </a>
        .
      </p>
      <div className="flex gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          style={{ fontSize: 12.5 }}
        />
        <Btn small onClick={upload} disabled={busy || !file}>
          {busy ? 'Uploading…' : 'Upload and allocate'}
        </Btn>
      </div>
      <p style={{ fontSize: 11.5, color: T.muted, marginTop: 8 }}>
        Every row is checked first — a bad row (an invalid email, a non-positive amount, a duplicate email, or
        a total over the pool) cancels the whole file. Nothing is allocated unless every row passes.
      </p>
      <Msg m={msg} />
      {rowErrors && rowErrors.length > 0 && (
        <div
          style={{
            marginTop: 10,
            maxHeight: 220,
            overflowY: 'auto',
            border: `1px solid ${T.hairline}`,
            borderRadius: 8,
          }}
        >
          {rowErrors.map((e, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                padding: '6px 10px',
                borderTop: i === 0 ? 'none' : `1px solid ${T.hairline}`,
                color: T.charcoal,
              }}
            >
              <strong>{e.row > 0 ? `Row ${e.row}` : 'File'}</strong>
              {e.email ? ` (${e.email})` : ''}: <span style={{ color: T.error }}>{e.error}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ReclaimPanel({ brand, onDone }: { brand: Brand; onDone: () => void }) {
  const v = vocab(brand)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  async function reclaim() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/reclaim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), brand }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ kind: 'err', text: j.error || 'Reclaim failed.' })
        return
      }
      setMsg({
        kind: 'ok',
        text:
          j.reclaimed > 0
            ? `Reclaimed ${reviewCount(brand, j.reclaimed)} from ${j.email} — unused, back in the pool. Pool now: ${j.poolAvailable}.`
            : `${j.email} has no unused ${v.reviews} to reclaim. Anything already spent on a review isn't clawed back.`,
      })
      setEmail('')
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was reclaimed.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 10 }}>
        Reclaim unused {v.reviews}
      </div>
      <div className="flex gap-2">
        <input style={input} placeholder="employee email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Btn small variant="ghost" onClick={reclaim} disabled={busy || !email.trim()}>
          {busy ? 'Reclaiming…' : 'Reclaim'}
        </Btn>
      </div>
      <p style={{ fontSize: 11.5, color: T.muted, marginTop: 8 }}>
        Returns only what&apos;s still unused to the pool. Spent {v.reviews} stay spent.
      </p>
      <Msg m={msg} />
    </div>
  )
}

function ReportPanel({ brand }: { brand: Brand }) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    setErr(null)
    setReport(null)
    try {
      const res = await fetch(`/api/okr-ally/org/report?email=${encodeURIComponent(email.trim())}&brand=${brand}`)
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErr(j.error || 'Could not load the report.')
        return
      }
      setReport(j as Report)
    } catch {
      setErr('Network problem loading the report.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 10 }}>Usage report</div>
      <div className="flex gap-2">
        <input style={input} placeholder="employee email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Btn small onClick={run} disabled={busy || !email.trim()}>
          {busy ? 'Loading…' : 'View'}
        </Btn>
      </div>
      {err && <p style={{ fontSize: 12.5, color: T.error, marginTop: 8 }}>{err}</p>}
      {report && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 13, color: T.charcoal, marginBottom: 8 }}>
            {report.name ? `${report.name} · ` : ''}
            {report.email}
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, textAlign: 'center' }}>
            <Fig label="Allocated" value={report.allocated} />
            <Fig label="Used" value={report.used} />
            <Fig label="Reclaimed" value={report.reclaimed} />
            <Fig label="Remaining" value={report.remaining} strong />
          </div>
          {report.ledger.length > 0 && (
            <div style={{ marginTop: 12 }}>
              {report.ledger.map((e, i) => (
                <div
                  key={i}
                  className="flex justify-between"
                  style={{ fontSize: 12, color: T.muted, padding: '4px 0', borderTop: `1px solid ${T.hairline}` }}
                >
                  <span>{fmtDate(e.at)}</span>
                  <span>
                    {e.kind === 'allocation' ? `Allocated ${e.credits}` : `Reclaimed ${-e.credits}`}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div style={{ marginTop: 12 }}>
            <a
              href={`/api/okr-ally/org/report/pdf?email=${encodeURIComponent(report.email)}&brand=${brand}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Btn small variant="ghost">
                Download PDF
              </Btn>
            </a>
          </div>
          <p style={{ fontSize: 11, color: T.muted, marginTop: 8 }}>
            {report.organizationName} only — nothing from this person&apos;s personal account.
          </p>
        </div>
      )}
    </div>
  )
}

interface OrgMember {
  id: string
  email: string
  name: string
  isOrgAdmin: boolean
  createdAt: string
}

const fmtDateTime = (s: string) =>
  new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * Admin handover. Two paths:
 *  - an EXISTING member of this org → transfer is immediate.
 *  - a new email → a pending invite, inactive until that person signs in and
 *    explicitly accepts (see acceptAdminInvite in lib/okrAllyOrg.ts).
 * A successful transfer means THIS signed-in user is no longer the admin, so
 * the page reloads afterwards rather than trying to keep this screen alive
 * with stale access.
 */
function TransferAdminPanel({
  status,
  brand,
  isDemo,
  onDone,
}: {
  status: OrgStatus
  brand: Brand
  isDemo: boolean
  onDone: () => void
}) {
  const v = vocab(brand)
  const [members, setMembers] = useState<OrgMember[] | null>(null)
  const [selected, setSelected] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    fetch('/api/okr-ally/org/members')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { members: OrgMember[] }) => setMembers(j.members))
      .catch(() => setMembers([]))
  }, [])

  const otherMembers = (members ?? []).filter((m) => !m.isOrgAdmin)

  async function transferToExisting() {
    if (!selected) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/transfer-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetUserId: selected, brand }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ kind: 'err', text: j.error || 'Transfer failed.' })
        setBusy(false)
        return
      }
      setMsg({
        kind: 'ok',
        text:
          `${j.newAdminEmail} is now the admin. Reloading…` +
          (isDemo
            ? ' Email not sent (demo).'
            : j.emailed
              ? ''
              : ' (the notification email did not send — let them know directly.)'),
      })
      setTimeout(() => window.location.reload(), 1200)
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was transferred.' })
      setBusy(false)
    }
  }

  async function invite() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/invite-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail.trim(), brand }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ kind: 'err', text: j.error || 'Could not send the invite.' })
        return
      }
      setMsg({
        kind: 'ok',
        text: isDemo
          ? `Invited ${j.invitedEmail}. Email not sent (demo). Use “View as invited admin” in the banner to show the accept step.`
          : `Invited ${j.invitedEmail}. You stay admin until they accept.`,
      })
      setInviteEmail('')
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — nothing was invited.' })
    } finally {
      setBusy(false)
    }
  }

  async function cancelInvite() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/okr-ally/org/cancel-admin-invite', { method: 'POST' })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setMsg({ kind: 'err', text: j.error || 'Could not cancel the invite.' })
        return
      }
      setMsg({ kind: 'ok', text: 'Invite cancelled.' })
      onDone()
    } catch {
      setMsg({ kind: 'err', text: 'Network problem — the invite is still pending.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={card}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: T.charcoal, marginBottom: 4 }}>
        Transfer admin
      </div>
      <p style={{ fontSize: 12, color: T.muted, margin: '0 0 12px', lineHeight: 1.5 }}>
        Hand the Company Admin role for {status.organization.name} to someone else. Picking an existing
        member takes effect immediately; inviting a new email keeps you as admin until they sign in and
        accept.
      </p>

      {status.pendingAdminEmail ? (
        <div
          style={{
            border: `1px solid ${T.gold}`,
            borderRadius: 10,
            padding: '10px 12px',
            marginBottom: 14,
            background: T.goldTint,
            fontSize: 12.5,
            color: T.charcoal,
          }}
        >
          Invited <strong>{status.pendingAdminEmail}</strong>
          {status.pendingAdminInvitedAt ? ` on ${fmtDateTime(status.pendingAdminInvitedAt)}` : ''} — pending
          their sign-in and acceptance.{' '}
          <button
            type="button"
            onClick={cancelInvite}
            disabled={busy}
            style={{ background: 'none', border: 'none', padding: 0, color: T.emeraldDark, fontWeight: 600, cursor: 'pointer', font: 'inherit' }}
          >
            Cancel invite
          </button>
        </div>
      ) : (
        <>
          <label style={{ display: 'block', fontSize: 12.5, color: T.muted, margin: '0 0 4px' }}>
            Transfer to an existing member
          </label>
          {members === null ? (
            <p style={{ fontSize: 12.5, color: T.muted }}>Loading members…</p>
          ) : otherMembers.length === 0 ? (
            <p style={{ fontSize: 12.5, color: T.muted }}>
              No other members yet — allocate {v.reviews} to someone first, or invite a new email below.
            </p>
          ) : (
            <div className="flex gap-2">
              <select style={input} value={selected} onChange={(e) => setSelected(e.target.value)}>
                <option value="">Choose a member…</option>
                {otherMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.email})
                  </option>
                ))}
              </select>
              <Btn small variant="danger" onClick={transferToExisting} disabled={busy || !selected}>
                {busy ? 'Transferring…' : 'Transfer now'}
              </Btn>
            </div>
          )}

          <label style={{ display: 'block', fontSize: 12.5, color: T.muted, margin: '14px 0 4px' }}>
            Or invite someone not yet in the system
          </label>
          <div className="flex gap-2">
            <input
              style={input}
              placeholder="new admin's email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <Btn small variant="ghost" onClick={invite} disabled={busy || !inviteEmail.trim()}>
              {busy ? 'Inviting…' : 'Invite'}
            </Btn>
          </div>
        </>
      )}
      <Msg m={msg} />
    </div>
  )
}

function Fig({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: T.gold }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: 'var(--font-inter), sans-serif',
          fontSize: 20,
          fontWeight: 600,
          color: strong ? T.emeraldDark : T.charcoal,
        }}
      >
        {value}
      </div>
    </div>
  )
}
