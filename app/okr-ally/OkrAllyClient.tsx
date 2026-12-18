'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AllyLoading } from './_loading'
import { loadDraftAndProfile } from '@/lib/okrAllyLoad'
import { Page, TopBar, InstallAppBanner, AllyRow, Btn, Field, ShareCard, T, AllyAvatar, keyframes } from './_ui'
import StepForm from './_form'
import ReportScreen, { FullReport } from './_report'
import PricingTab, { type Plan } from './_pricing'
import HistoryTab from './_history'
import HelpTab from './_help'
import { AdminList, AdminReviewScreen } from './_admin'
import Walkthrough, { OrgAdminWalkthrough, EmployeeWalkthrough } from './_walkthrough'
import OrgAdminScreen from './_org'
import { FormState, emptyForm, CtxFieldState, OrgContext } from './_formState'
import { type Brand, DEFAULT_BRAND, vocab, reviewCount } from '@/lib/okrAllyBrand'
import HelpChatbot from '@/components/HelpChatbot/HelpChatbot'

type RoleWalkthrough = 'org_admin' | 'employee'

type Phase = 'loading' | 'intro' | 'walkthrough' | 'email' | 'app' | 'signedout'
type Tab = 'ally' | 'pricing' | 'history' | 'help' | 'admin' | 'company'
/** Signed-out menu. Only public content lives here. */
type PubTab = 'about' | 'ally' | 'pricing' | 'help'

interface Me {
  authenticated: boolean
  user?: {
    id: string
    name: string
    email: string
    isAdmin: boolean
    isOrgAdmin: boolean
    organizationId: string | null
  }
  orgContext?: OrgContext | null
  /** Admin handover (migration 016) — set only when this signed-in email has
   *  been invited to become an org's admin and hasn't accepted (or declined
   *  by ignoring it) yet. Signing in alone never grants admin. */
  pendingAdminInvite?: { organizationName: string; invitedAt: string } | null
  seenWalkthroughs?: string[]
  /** Demo session (migrations 014/015) — nothing is charged/emailed/recorded.
   *  Drives the demo banner and the simulated sign-in. */
  isDemo?: boolean
  /** Corporate demo — enables the "View as employee / admin" toggle. */
  demoCorporate?: boolean
  demoRole?: 'admin' | 'employee' | 'invitee' | null
  /** Demo company: the address an admin-handover invite is pending for. */
  demoPendingInvite?: string | null
  /** PGS's own admin login — may open the demo company admin view. */
  canOpenDemoCompany?: boolean
}
interface Status {
  creditsRemaining: number
  personalCredits: number
  orgCredits: { name: string; credits: number }[]
  freeReviewAvailable: boolean
  links: { booking: string | null; substack: string | null; linkedin: string | null }
}

export default function OkrAllyClient({ brand = DEFAULT_BRAND }: { brand?: Brand }) {
  const v = vocab(brand)
  const [phase, setPhase] = useState<Phase>('loading')
  const [tab, setTab] = useState<Tab>('ally')
  const [initialPlan, setInitialPlan] = useState<Plan>('corporate')
  // Signed-out visitors: which public tab is open, and where to send them after sign-in.
  const [pubTab, setPubTab] = useState<PubTab>('about')
  const [returnTo, setReturnTo] = useState<string | null>(null)
  // Message after a failed "Continue with Google" (?signin_error=… on return).
  const [signinError, setSigninError] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [draft, setDraft] = useState<FormState | null>(null)
  const [profilePrefill, setProfilePrefill] = useState<FormState | null>(null)
  const [resumeOffer, setResumeOffer] = useState<FormState | null>(null)
  const [reportId, setReportId] = useState<string | null>(null)
  const [report, setReport] = useState<FullReport | null>(null)
  const [adminId, setAdminId] = useState<string | null>(null)
  const [roleWalkthrough, setRoleWalkthrough] = useState<RoleWalkthrough | null>(null)

  const isAdmin = !!me?.user?.isAdmin
  const isOrgAdmin = !!me?.user?.isOrgAdmin
  const orgCtx = me?.orgContext ?? null
  const seenWalkthroughs = me?.seenWalkthroughs
  // "Seen" is authoritative from the server (`/me`), but we also stamp
  // localStorage on dismiss so an immediate reload can't race the POST and
  // re-pop the walkthrough on the same device.
  const localSeenKey = (k: RoleWalkthrough) => `okr_ally_wt_seen_${k}`
  const localSeen = (k: RoleWalkthrough) => {
    try {
      return localStorage.getItem(localSeenKey(k)) === '1'
    } catch {
      return false
    }
  }
  const hasSeen = (k: RoleWalkthrough) => !!seenWalkthroughs?.includes(k) || localSeen(k)

  // Dismiss a role walkthrough — record it (idempotent) so it won't auto-pop
  // again, and reflect that locally. It stays reopenable from the "see this
  // again" link, which calls setRoleWalkthrough directly.
  const dismissRoleWalkthrough = useCallback(
    (k: RoleWalkthrough) => {
      setRoleWalkthrough(null)
      try {
        localStorage.setItem(`okr_ally_wt_seen_${k}`, '1')
      } catch {
        /* private mode / storage blocked — the server POST still covers it */
      }
      setMe((m) =>
        m && !m.seenWalkthroughs?.includes(k)
          ? { ...m, seenWalkthroughs: [...(m.seenWalkthroughs ?? []), k] }
          : m
      )
      fetch('/api/okr-ally/walkthrough-seen', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: k }),
        keepalive: true,
      }).catch(() => {})
    },
    []
  )

  // Register the minimal service worker — the last PWA-installability criterion
  // (Chrome/Edge, desktop + Android). It does no caching.
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(`${v.path}/sw.js`, { scope: v.path }).catch(() => {})
    }
  }, [v.path])

  const refreshStatus = useCallback(() => {
    fetch('/api/okr-ally/status')
      .then((r) => r.json())
      .then((s: Status) => setStatus(s))
      .catch(() => {})
  }, [])

  const refreshMe = useCallback(() => {
    fetch('/api/okr-ally/me')
      .then((r) => r.json())
      .then((m: Me) => m.authenticated && setMe(m))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    // Leave ?signedout=1 in the URL until the user leaves the screen — stripping
    // it here would make a StrictMode re-run of this effect fall through to the
    // normal load and skip the signed-out screen.
    if (params.get('signedout') === '1') {
      setPhase('signedout')
      return
    }
    // `?tab=company` — the corporate admin-welcome email links here directly.
    const googleErr = GOOGLE_ERRORS[params.get('signin_error') || '']
    if (googleErr) {
      setSigninError(googleErr)
      window.history.replaceState({}, '', v.path)
    }
    const wantsCompanyTab = params.get('tab') === 'company'
    // `?demo=intro` — set by demo start/reset: show the first-time intro screen
    // even though the demo session is already authenticated. Like `?signedout=1`,
    // it stays in the URL until the user leaves the intro (startFlow strips it) —
    // stripping it here would let a StrictMode re-run fall through to the app.
    const demoWantsIntro = params.get('demo') === 'intro'
    // `?plan=corporate|individual` (or `?tab=pricing`) — opens Pricing & Plans on that rate card.
    const planParam = params.get('plan')
    const wantsPricing = params.get('tab') === 'pricing' || planParam === 'corporate' || planParam === 'individual'
    if (planParam === 'corporate' || planParam === 'individual') setInitialPlan(planParam)
    if (params.has('tab') || params.has('plan')) window.history.replaceState({}, '', v.path)
    ;(async () => {
      try {
        const m: Me = await (await fetch('/api/okr-ally/me')).json()
        setMe(m)
        if (!m.authenticated) {
          if (wantsPricing) setPubTab('pricing')
          // Back from a failed Google attempt: land on the sign-in screen with the reason.
          setPhase(googleErr ? 'email' : 'intro')
          return
        }
        if (m.isDemo && demoWantsIntro) {
          refreshStatus() // populate booking/share links for the report screen
          // Corporate demo, admin view, context not yet published → land on the
          // Company tab once past the intro (mirrors the real org-admin route).
          if (m.user?.isOrgAdmin && m.orgContext && !m.orgContext.confirmed) setTab('company')
          setPhase('intro')
          return
        }
        // A corporate admin whose org context isn't published yet has one real
        // job — set it up. Route them straight to the Company tab instead of the
        // generic intro/chat. Once context_confirmed_at is set, they land
        // normally (the Company tab stays available in the tab bar).
        if (m.user?.isOrgAdmin && (wantsCompanyTab || (m.orgContext && !m.orgContext.confirmed))) {
          setTab('company')
        }
        if (wantsPricing && !(m.user?.isOrgAdmin && (wantsCompanyTab || (m.orgContext && !m.orgContext.confirmed)))) setTab('pricing')
        refreshStatus()
        // Both requests start together; wait for both.
        const { draft: d, profile: prof } = await loadDraftAndProfile<
          { formState?: FormState | null },
          Parameters<typeof prefillFromProfile>[0]
        >()
        const prefill = prof ? prefillFromProfile(prof, m) : null
        setProfilePrefill(prefill)
        // "Meaningful progress" = past the first stop of whichever flow applies.
        // 'name' (stepwise start) and 'profile_summary' (summary start) don't count.
        const savedStep = d.formState?.step
        if (d.formState && savedStep && savedStep !== 'name' && savedStep !== 'profile_summary') {
          setResumeOffer(d.formState as FormState)
        } else {
          setDraft(prefill)
        }
        setPhase('app')
      } catch {
        if (wantsPricing) setPubTab('pricing')
        setPhase('intro')
      }
    })()
  }, [refreshStatus, v.path])

  // Org-admin walkthrough — auto once, the first time the Company tab is opened.
  useEffect(() => {
    if (
      phase === 'app' &&
      tab === 'company' &&
      isOrgAdmin &&
      seenWalkthroughs !== undefined &&
      !hasSeen('org_admin') &&
      !roleWalkthrough
    ) {
      setRoleWalkthrough('org_admin')
    }
    // hasSeen is derived from seenWalkthroughs; roleWalkthrough guards re-trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, tab, isOrgAdmin, seenWalkthroughs, roleWalkthrough])

  // load the full report when reportId is set
  useEffect(() => {
    if (!reportId) return
    setReport(null)
    fetch(`/api/okr-ally/submission/${reportId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((rep: FullReport | null) => setReport(rep))
      .catch(() => setReport(null))
  }, [reportId])

  const startForm = useCallback((f: FormState | null) => {
    setDraft(f)
    setResumeOffer(null)
    setReportId(null)
    setTab('ally')
  }, [])

  // Intro / walkthrough "start" → the email gate. In demo mode the gate is the
  // real screens but simulated (no email sent, any 6 digits advance) — the
  // sign-in step is shown, not skipped.
  const isDemo = !!me?.isDemo
  const startFlow = useCallback(() => {
    if (typeof window !== 'undefined' && window.location.search.includes('demo=')) {
      window.history.replaceState({}, '', v.path)
    }
    if (!me?.authenticated) {
      // Signed out: the Ally tab is the sign-in screen.
      setReturnTo(null)
      setPubTab('ally')
      setPhase('intro')
      return
    }
    setPhase('email')
  }, [v.path, me?.authenticated])

  function prefillFromProfile(
    prof: {
      name?: string
      phone?: string | null
      companyName?: string | null
      companyContext?: string | null
      businessContext?: string | null
      roleContext?: string | null
    },
    m: Me
  ): FormState | null {
    const hasContext = prof.companyContext || prof.businessContext || prof.roleContext
    if (!prof.companyName && !hasContext && !prof.phone) return null

    // A "full" saved profile — company name + all three context fields — gets the
    // returning-user summary screen. Anything partial falls back to the
    // step-by-step flow (prefilled), unchanged.
    const full =
      !!prof.companyName && !!prof.companyContext && !!prof.businessContext && !!prof.roleContext

    const f = emptyForm()
    f.mode = full ? 'summary' : 'stepwise'
    f.step = full ? 'profile_summary' : 'name'
    f.saveProfile = full // returning users keep their profile current by default
    f.name = prof.name || m.user?.name || ''
    f.phone = prof.phone || ''
    f.companyName = prof.companyName || ''
    const seed = (text: string | null | undefined): CtxFieldState => {
      const t = (text || '').trim()
      return {
        raw: t,
        lastCheckedText: t,
        clarifyingQuestion: null,
        clarifyingAnswer: null,
        paraphraseSuggested: null,
        finalText: t,
        paraphraseAction: t ? 'not_offered' : '',
        // 'done' in summary mode: the field is already resolved and is skipped
        // unless the user edits it on the summary screen.
        phase: full ? 'done' : 'input',
      }
    }
    f.ctx = { company: seed(prof.companyContext), business: seed(prof.businessContext), role: seed(prof.roleContext) }
    return f
  }

  if (phase === 'loading') {
    return <AllyLoading brand={brand} animate={false} />
  }

  const showingReport = phase === 'app' && reportId !== null
  const showingAdmin = phase === 'app' && adminId !== null
  // Admin / Company tabs only make sense with the matching flag; fall back if
  // it isn't (or is no longer) set.
  const activeTab: Tab =
    (tab === 'admin' && !isAdmin) || (tab === 'company' && !isOrgAdmin) ? 'ally' : tab

  return (
    <Page>
      <style>{keyframes}</style>

      {!roleWalkthrough && (
        <HelpChatbot surface={brand} initialEmail={me?.user?.email ?? null} />
      )}

      {roleWalkthrough && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: T.cream, overflowY: 'auto' }}>
          <div style={{ maxWidth: 640, margin: '0 auto', padding: '28px 24px 80px' }}>
            {roleWalkthrough === 'org_admin' ? (
              <OrgAdminWalkthrough brand={brand} onClose={() => dismissRoleWalkthrough('org_admin')} />
            ) : (
              <EmployeeWalkthrough brand={brand} onClose={() => dismissRoleWalkthrough('employee')} />
            )}
          </div>
        </div>
      )}

      <TopBar
        brand={brand}
        right={
          isDemo ? (
            <span style={{ color: T.muted, fontSize: 12.5 }}>Demo</span>
          ) : me?.authenticated ? (
            <>
              <span
                style={{ color: T.muted }}
                title={
                  status && status.orgCredits.length
                    ? `${status.personalCredits} personal · ` +
                      status.orgCredits.map((o) => `${o.credits} from ${o.name}`).join(' · ')
                    : undefined
                }
              >
                {reviewCount(brand, status?.creditsRemaining ?? 0)}
                {status && status.orgCredits.length > 0 && (
                  <span style={{ color: T.emeraldDark }}>
                    {' '}
                    ({status.orgCredits.reduce((s, o) => s + o.credits, 0)} company)
                  </span>
                )}
              </span>
              <a href={`/api/okr-ally/logout?brand=${brand}`} style={{ color: T.emeraldDark, fontWeight: 600 }}>
                Sign out
              </a>
            </>
          ) : null
        }
      />

      <InstallAppBanner brand={brand} />

      {isDemo && (
        <DemoBanner
          brand={brand}
          corporate={!!me?.demoCorporate}
          role={me?.demoRole ?? null}
          pendingInvite={me?.demoPendingInvite ?? null}
        />
      )}

      {me?.authenticated && phase === 'app' && me.pendingAdminInvite && (
        <AdminInviteBanner brand={brand} invite={me.pendingAdminInvite} onDone={refreshMe} />
      )}

      {me?.authenticated && phase === 'app' && !showingReport && !showingAdmin && (
        <TabBar tab={activeTab} onChange={setTab} isAdmin={isAdmin} isOrgAdmin={isOrgAdmin} />
      )}

      {phase === 'signedout' && (
        <SignedOut
          brand={brand}
          onContinue={() => {
            window.history.replaceState({}, '', v.path)
            setPhase('intro')
          }}
        />
      )}
      {phase === 'intro' && !me?.authenticated && (
        <>
          <NavBar
            tab={pubTab}
            items={[
              ['about', 'About'],
              ['ally', 'Ally'],
              ['pricing', 'Pricing & Plans'],
              ['help', 'Help'],
            ]}
            onChange={(t) => {
              setReturnTo(null)
              setPubTab(t)
            }}
          />
          {pubTab === 'about' && (
            <Intro
              brand={brand}
              onStart={startFlow}
              onSeeHow={() => setPhase('walkthrough')}
              onSeePricing={() => setPubTab('pricing')}
              onSignIn={startFlow}
            />
          )}
          {pubTab === 'ally' && (
            <>
              {returnTo && (
                <p style={{ color: T.muted, fontSize: 13.5, margin: '0 0 12px' }}>
                  Sign in to continue — you&apos;ll come straight back to Pricing &amp; Plans.
                </p>
              )}
              <EmailGate brand={brand} returnTo={returnTo} initialError={signinError} />
            </>
          )}
          {pubTab === 'pricing' && (
            <PricingTab
              brand={brand}
              signedIn={false}
              initialPlan={initialPlan}
              onBalanceChange={() => {}}
              onRequireSignIn={(plan) => {
                setReturnTo(`${v.path}?tab=pricing&plan=${plan}`)
                setPubTab('ally')
              }}
            />
          )}
          {pubTab === 'help' && <HelpTab brand={brand} />}
        </>
      )}
      {phase === 'intro' && me?.authenticated && (
        <Intro brand={brand} onStart={startFlow} onSeeHow={() => setPhase('walkthrough')} />
      )}
      {phase === 'walkthrough' && (
        <Walkthrough brand={brand} onBack={() => setPhase('intro')} onStart={startFlow} />
      )}
      {phase === 'email' && (
        <EmailGate brand={brand} isDemo={isDemo} onDemoVerified={() => setPhase('app')} initialError={signinError} />
      )}

      {phase === 'app' && showingReport && (
        <>
          <button
            onClick={() => {
              setReportId(null)
              setTab('ally')
            }}
            style={{ background: 'none', border: 'none', color: T.emeraldDark, fontWeight: 600, cursor: 'pointer', fontSize: 13, marginBottom: 12, padding: 0 }}
          >
            ← Back
          </button>
          {report ? (
            <ReportScreen
              report={report}
              brand={report.brand ?? brand}
              onStartAnother={() => startForm(null)}
              bookingUrl={status?.links.booking ?? null}
              substackUrl={status?.links.substack ?? null}
              linkedinUrl={status?.links.linkedin ?? null}
            />
          ) : (
            <p style={{ color: T.muted, fontSize: 14 }}>Loading your report…</p>
          )}
        </>
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'ally' && orgCtx && !orgCtx.confirmed && (
        <OrgContextPending orgCtx={orgCtx} isOrgAdmin={isOrgAdmin} brand={brand} onGoToCompany={() => setTab('company')} />
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'ally' && !(orgCtx && !orgCtx.confirmed) && resumeOffer && (
        <>
          <AllyRow>You have a review in progress. Pick up where you left off, or start fresh?</AllyRow>
          <div className="flex gap-2 mb-4">
            <Btn onClick={() => startForm(resumeOffer)}>Resume</Btn>
            <Btn variant="ghost" onClick={() => startForm(profilePrefill)}>
              Start fresh
            </Btn>
          </div>
        </>
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'ally' && !(orgCtx && !orgCtx.confirmed) && !resumeOffer && (
        <>
          {orgCtx?.confirmed && (
            <SeeAgainLink onClick={() => setRoleWalkthrough('employee')}>
              See how {v.product} works at your company
            </SeeAgainLink>
          )}
          <StepForm
            initialForm={draft}
            orgContext={orgCtx}
            brand={brand}
            isDemo={isDemo}
            onReachedContextScreens={() => {
              if (!hasSeen('employee')) setRoleWalkthrough('employee')
            }}
            onSubmitted={(r) => {
              setReportId(r.submissionId)
              refreshStatus()
            }}
          />
        </>
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'pricing' && (
        <PricingTab
          brand={brand}
          isDemo={isDemo}
          initialPlan={initialPlan}
          onBalanceChange={(n) => setStatus((s) => (s ? { ...s, creditsRemaining: n } : s))}
        />
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'history' && (
        <HistoryTab brand={brand} onOpen={(id) => setReportId(id)} />
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'help' && <HelpTab brand={brand} />}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'company' && isOrgAdmin && (
        <>
          <SeeAgainLink onClick={() => setRoleWalkthrough('org_admin')}>
            See the admin walkthrough again
          </SeeAgainLink>
          <OrgAdminScreen
            brand={brand}
            isDemo={isDemo}
            onPoolChange={() => {
              refreshStatus()
              refreshMe()
            }}
          />
        </>
      )}

      {phase === 'app' && !showingReport && !showingAdmin && activeTab === 'admin' && isAdmin && (
        <AdminList brand={brand} canOpenDemoCompany={!!me?.canOpenDemoCompany} onOpen={(id) => setAdminId(id)} />
      )}

      {phase === 'app' && showingAdmin && (
        <AdminReviewScreen
          submissionId={adminId!}
          onBack={() => {
            setAdminId(null)
            setTab('admin')
          }}
        />
      )}
    </Page>
  )
}

function TabBar({
  tab,
  onChange,
  isAdmin,
  isOrgAdmin,
}: {
  tab: Tab
  onChange: (t: Tab) => void
  isAdmin: boolean
  isOrgAdmin: boolean
}) {
  const tabs: [Tab, string][] = [
    ['ally', 'Ally'],
    ['pricing', 'Pricing & Plans'],
    ['history', 'History'],
    ['help', 'Help'],
    ...(isOrgAdmin ? ([['company', 'Company']] as [Tab, string][]) : []),
    ...(isAdmin ? ([['admin', 'Admin']] as [Tab, string][]) : []),
  ]
  return <NavBar tab={tab} items={tabs} onChange={onChange} />
}

/** The top menu — shared by the signed-in and signed-out tab sets. */
function NavBar<K extends string>({
  tab,
  items: tabs,
  onChange,
}: {
  tab: K
  items: [K, string][]
  onChange: (t: K) => void
}) {
  return (
    <div
      className="flex gap-1 mb-6"
      style={{ borderBottom: `1px solid ${T.hairline}`, overflowX: 'auto' }}
    >
      {tabs.map(([id, label]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            letterSpacing: '.03em',
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
            flexShrink: 0,
            color: tab === id ? T.charcoal : T.muted,
            background: 'none',
            border: 'none',
            padding: '10px 8px',
            cursor: 'pointer',
            borderBottom: `2px solid ${tab === id ? T.emerald : 'transparent'}`,
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Intro({
  brand,
  onStart,
  onSeeHow,
  onSeePricing,
  onSignIn,
}: {
  brand: Brand
  onStart: () => void
  onSeeHow: () => void
  /** Signed-out About tab only. */
  onSeePricing?: () => void
  onSignIn?: () => void
}) {
  const v = vocab(brand)
  return (
    <div style={{ textAlign: 'center', padding: '8px 0 24px' }}>
      <AllyAvatar size={84} ring={3} brand={brand} alt={v.product} style={{ margin: '0 auto 16px' }} />
      <h1 style={{ fontFamily: 'var(--font-inter), sans-serif', fontSize: 24, fontWeight: 600, color: T.charcoal, margin: 0 }}>
        Hi, I&apos;m Ally.
      </h1>
      <p style={{ color: T.muted, marginTop: 12, lineHeight: 1.6, maxWidth: 460, marginLeft: 'auto', marginRight: 'auto' }}>
        Send me the {v.objective} and {v.krPlural} you wrote, and I&apos;ll tell you honestly where they&apos;re strong,
        where they&apos;re not, score them against a clear rubric, and rewrite them two ways.
      </p>
      <p style={{ color: T.muted, marginTop: 14, fontSize: 13.5, maxWidth: 460, marginLeft: 'auto', marginRight: 'auto' }}>
        I&apos;m built by Subramaniam P G, who has spent over 40 years helping leadership teams turn strategy into
        goals their people can actually execute. He&apos;s authored 7 books, including <em>The Language of OKRs</em>,
        and is a certified OKR and executive coach who has guided over 100 companies. I bring his rubric and his ear
        for a sharp goal to whatever you send me.
      </p>
      <div style={{ marginTop: 22, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        <Btn onClick={onStart}>Say hi to Ally</Btn>
        <Btn variant="ghost" onClick={onSeeHow}>
          See how it works
        </Btn>
        {onSeePricing && (
          <Btn variant="ghost" onClick={onSeePricing}>
            See pricing
          </Btn>
        )}
        {onSignIn && (
          <Btn variant="ghost" onClick={onSignIn}>
            Sign in
          </Btn>
        )}
      </div>
      <p style={{ marginTop: 12, fontSize: 12.5, color: T.muted }}>Your first review is free.</p>
      <div
        style={{
          marginTop: 28,
          paddingTop: 12,
          borderTop: `1px solid ${T.hairline}`,
          fontSize: 11.5,
          color: T.muted,
          display: 'flex',
          gap: 14,
          justifyContent: 'center',
          flexWrap: 'wrap',
        }}
      >
        <span>More from PGS:</span>
        <a href="/work/okr-consulting" style={{ color: T.muted, textDecoration: 'underline' }}>
          OKR consulting
        </a>
        <a href="/assessment" style={{ color: T.muted, textDecoration: 'underline' }}>
          Leadership Execution Assessment
        </a>
      </div>
    </div>
  )
}

function DemoBanner({
  brand,
  corporate,
  role,
  pendingInvite,
}: {
  brand: Brand
  corporate: boolean
  role: 'admin' | 'employee' | 'invitee' | null
  pendingInvite: string | null
}) {
  const [busy, setBusy] = useState<'reset' | 'exit' | 'view' | null>(null)

  async function go(action: 'reset' | 'exit') {
    setBusy(action)
    try {
      const r = await fetch(`/api/okr-ally/demo/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brand }),
      })
      const j = await r.json().catch(() => ({}))
      window.location.assign(j.redirect || vocab(brand).path)
    } catch {
      setBusy(null)
    }
  }

  async function viewAs(next: 'admin' | 'employee' | 'invitee') {
    setBusy('view')
    try {
      const r = await fetch('/api/okr-ally/demo/view-as', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brand, role: next }),
      })
      const j = await r.json().catch(() => ({}))
      window.location.assign(j.redirect || vocab(brand).path)
    } catch {
      setBusy(null)
    }
  }

  const btn: React.CSSProperties = {
    background: 'none',
    border: `1px solid ${T.gold}`,
    borderRadius: 7,
    padding: '4px 10px',
    color: T.gold,
    fontWeight: 600,
    cursor: 'pointer',
    fontSize: 12,
  }

  return (
    <div
      className="flex items-center justify-between gap-3 flex-wrap"
      style={{
        background: T.goldTint,
        border: `1px solid ${T.gold}`,
        borderRadius: 10,
        padding: '9px 13px',
        margin: '0 0 16px',
        fontSize: 12.5,
        color: T.gold,
      }}
    >
      {corporate ? (
        <span style={{ lineHeight: 1.5 }}>
          <strong>Demo company. Sample data only.</strong> Nothing here is charged or emailed, and no real
          company is touched.
          {role === 'employee' && (
            <span style={{ display: 'block' }}>You&apos;re viewing as an employee of the demo company.</span>
          )}
          {role === 'invitee' && (
            <span style={{ display: 'block' }}>You&apos;re viewing as the person invited to become admin.</span>
          )}
        </span>
      ) : (
        <span style={{ lineHeight: 1.5 }}>
          <strong>Demo mode.</strong> Nothing here is charged, emailed, or added to the review list — the
          review itself is real.
        </span>
      )}
      <span className="flex gap-2 flex-shrink-0 flex-wrap">
        {corporate && role === 'admin' && pendingInvite && (
          <button onClick={() => viewAs('invitee')} disabled={busy !== null} style={btn}>
            {busy === 'view' ? '…' : 'View as invited admin'}
          </button>
        )}
        {corporate &&
          (role === 'admin' ? (
            <button onClick={() => viewAs('employee')} disabled={busy !== null} style={btn}>
              {busy === 'view' ? '…' : 'View as employee'}
            </button>
          ) : (
            <button onClick={() => viewAs('admin')} disabled={busy !== null} style={btn}>
              {busy === 'view' ? '…' : 'Back to admin'}
            </button>
          ))}
        <button onClick={() => go('reset')} disabled={busy !== null} style={btn}>
          {busy === 'reset' ? 'Resetting…' : 'Reset demo'}
        </button>
        <button
          onClick={() => go('exit')}
          disabled={busy !== null}
          style={{ background: 'none', border: 'none', padding: '4px 6px', color: T.gold, fontWeight: 600, cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}
        >
          {busy === 'exit' ? 'Exiting…' : 'Exit demo'}
        </button>
      </span>
    </div>
  )
}

function SeeAgainLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'block',
        marginBottom: 12,
        background: 'none',
        border: 'none',
        padding: 0,
        cursor: 'pointer',
        fontSize: 12.5,
        color: T.emeraldDark,
        textDecoration: 'underline',
      }}
    >
      {children}
    </button>
  )
}

function OrgContextPending({
  orgCtx,
  isOrgAdmin,
  brand,
  onGoToCompany,
}: {
  orgCtx: OrgContext
  isOrgAdmin: boolean
  brand: Brand
  onGoToCompany: () => void
}) {
  return (
    <div>
      <AllyRow>
        <strong>{orgCtx.organizationName}</strong> runs {vocab(brand).product} on a shared company context, and it hasn&apos;t
        been published yet. Until it is, reviews are on hold for everyone on the team.
      </AllyRow>
      {isOrgAdmin ? (
        <div style={{ marginTop: 12 }}>
          <p style={{ fontSize: 13.5, color: T.charcoal, lineHeight: 1.6, marginBottom: 12 }}>
            You&apos;re the admin. Open the Company tab, write your company and business context, and click
            <strong> Confirm and publish</strong>. Your team can run reviews the moment you do.
          </p>
          <Btn onClick={onGoToCompany}>Go to the Company tab</Btn>
        </div>
      ) : (
        <p style={{ fontSize: 13.5, color: T.charcoal, lineHeight: 1.6, marginTop: 12 }}>
          Ask your company admin{orgCtx.adminEmail ? <> (<a href={`mailto:${orgCtx.adminEmail}`} style={{ color: T.emeraldDark, fontWeight: 600 }}>{orgCtx.adminEmail}</a>)</> : null}{' '}
          to set it up on the Company tab. You&apos;ll be able to run reviews as soon as they publish it —
          your role context is still yours to fill in when you do.
        </p>
      )}
    </div>
  )
}

/** Shown to an invited user until they explicitly accept or dismiss —
 *  signing in never grants admin on its own (lib/okrAllyOrg.ts acceptAdminInvite). */
function AdminInviteBanner({
  brand,
  invite,
  onDone,
}: {
  brand: Brand
  invite: { organizationName: string; invitedAt: string }
  onDone: () => void
}) {
  const v = vocab(brand)
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  if (dismissed) return null

  async function accept() {
    setBusy(true)
    setErr(null)
    try {
      const res = await fetch('/api/okr-ally/org/accept-admin-invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brand }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErr(j.error || 'Could not accept the invite.')
        setBusy(false)
        return
      }
      onDone()
    } catch {
      setErr('Network problem — nothing was accepted.')
      setBusy(false)
    }
  }

  return (
    <div
      style={{
        border: `1px solid ${T.gold}`,
        borderRadius: 12,
        padding: 16,
        marginBottom: 18,
        background: T.goldTint,
      }}
    >
      <p style={{ fontSize: 13.5, color: T.charcoal, lineHeight: 1.6, margin: '0 0 10px' }}>
        You&apos;ve been invited to become the {v.product} admin for <strong>{invite.organizationName}</strong>.
        Nothing changes until you accept.
      </p>
      <div className="flex gap-2">
        <Btn small onClick={accept} disabled={busy}>
          {busy ? 'Accepting…' : 'Accept and become admin'}
        </Btn>
        <Btn small variant="ghost" onClick={() => setDismissed(true)} disabled={busy}>
          Not now
        </Btn>
      </div>
      {err && <p style={{ fontSize: 12.5, color: T.error, marginTop: 8 }}>{err}</p>}
    </div>
  )
}

function SignedOut({ brand, onContinue }: { brand: Brand; onContinue: () => void }) {
  const v = vocab(brand)
  return (
    <div style={{ textAlign: 'center', padding: '8px 0 24px' }}>
      <AllyAvatar size={72} ring={3} brand={brand} alt={v.product} style={{ margin: '0 auto 14px' }} />
      <h1 style={{ fontFamily: 'var(--font-inter), sans-serif', fontSize: 22, fontWeight: 600, color: T.charcoal, margin: 0 }}>
        You&apos;re signed out.
      </h1>
      <p style={{ color: T.muted, marginTop: 10, fontSize: 13.5, maxWidth: 420, marginLeft: 'auto', marginRight: 'auto' }}>
        Your history and {v.reviews} are saved — sign back in any time with your email.
      </p>
      <div
        style={{
          marginTop: 20,
          textAlign: 'left',
          maxWidth: 420,
          marginLeft: 'auto',
          marginRight: 'auto',
          border: `1px solid ${T.hairline}`,
          borderRadius: 14,
          padding: 18,
          background: T.card,
        }}
      >
        <ShareCard brand={brand} />
      </div>
      <div style={{ marginTop: 20 }}>
        <Btn variant="ghost" onClick={onContinue}>
          Back to the start
        </Btn>
      </div>
    </div>
  )
}

const RESEND_COOLDOWN_S = 60
const MAX_RESENDS = 3

const DEMO_SIGNIN_CODE = '000000'

function EmailGate({
  brand,
  isDemo = false,
  onDemoVerified,
  returnTo = null,
  initialError = null,
}: {
  brand: Brand
  isDemo?: boolean
  onDemoVerified?: () => void
  /** Client-built same-site path to land on after sign-in (e.g. back to Pricing). */
  returnTo?: string | null
  /** Shown on the email screen, e.g. after a failed "Continue with Google". */
  initialError?: string | null
}) {
  const [email, setEmail] = useState(isDemo ? 'you@company.com' : '')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [localErr, setLocalErr] = useState<string | null>(initialError)
  const [resends, setResends] = useState(0)
  const [cooldownEndsAt, setCooldownEndsAt] = useState(0)
  const [, setTick] = useState(0)
  const [justResent, setJustResent] = useState(false)

  // One interval per cooldown period; `cooldown` is derived from the clock so a
  // dropped tick can't strand the button as disabled.
  useEffect(() => {
    if (cooldownEndsAt <= Date.now()) return
    const id = setInterval(() => {
      setTick((n) => n + 1)
      if (Date.now() >= cooldownEndsAt) clearInterval(id)
    }, 1000)
    return () => clearInterval(id)
  }, [cooldownEndsAt])
  const cooldown = Math.max(0, Math.ceil((cooldownEndsAt - Date.now()) / 1000))

  async function request(isResend: boolean) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLocalErr('That doesn’t look like an email address.')
      return
    }
    if (isDemo) {
      // Simulated — no email is sent. Show the real code screen with a fixed
      // demo code; any 6 digits will advance.
      setLocalErr(null)
      setJustResent(isResend)
      setCode('')
      setSent(true)
      return
    }
    setBusy(true)
    setLocalErr(null)
    setJustResent(false)
    try {
      const r = await fetch('/api/okr-ally/sign-in-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, brand }),
      })
      if (r.status === 429) {
        const j = await r.json().catch(() => ({}))
        setLocalErr(j.error || 'Too many sign-in codes requested — please wait a few minutes.')
        return
      }
      if (!r.ok) {
        const j = await r.json().catch(() => ({}))
        setLocalErr(j.error || 'Could not send the code. Try again in a moment.')
        return
      }
      setSent(true)
      setCode('')
      setCooldownEndsAt(Date.now() + RESEND_COOLDOWN_S * 1000)
      if (isResend) {
        setResends((n) => n + 1)
        setJustResent(true)
      }
    } catch {
      setLocalErr('Could not send the code. Try again in a moment.')
    } finally {
      setBusy(false)
    }
  }
  const send = () => request(false)
  const resend = () => request(true)

  async function verify() {
    if (!/^\d{6}$/.test(code)) {
      setLocalErr(isDemo ? 'Enter any 6 digits (or 000000) to continue.' : 'Enter the 6-digit code from the email.')
      return
    }
    if (isDemo) {
      onDemoVerified?.()
      return
    }
    setBusy(true)
    setLocalErr(null)
    setJustResent(false)
    try {
      const r = await fetch('/api/okr-ally/sign-in-code/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code, brand }),
      })
      const j = await r.json().catch(() => ({}))
      if (r.ok && j.ok) {
        // Full reload so the load effect picks up the freshly-set session cookie.
        window.location.assign(returnTo || j.redirect || vocab(brand).path)
        return
      }
      setLocalErr(j.error || 'That code isn’t right. Check it and try again, or request a new one.')
    } catch {
      setLocalErr('Something went wrong signing you in. Try again in a moment.')
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    const hitCap = resends >= MAX_RESENDS
    return (
      <>
        {isDemo ? (
          <AllyRow>
            This is the real sign-in screen, but in demo mode I don&apos;t actually send an email. Your code
            is <strong style={{ letterSpacing: 2 }}>{DEMO_SIGNIN_CODE}</strong> — type that (or any 6 digits)
            and hit Verify.
          </AllyRow>
        ) : (
          <AllyRow>
            I&apos;ve sent a 6-digit code to <strong>{email}</strong>. Enter it below — it expires in 10 minutes.
          </AllyRow>
        )}
        {justResent && !isDemo && (
          <p style={{ fontSize: 12.5, color: T.emeraldDark, marginTop: 4 }}>New code sent to {email}.</p>
        )}
        {localErr && (
          <div className="mt-2 mb-1 text-sm rounded-lg px-4 py-3" style={{ background: T.errorLight, color: T.error, border: `1px solid ${T.errorBorder}` }}>
            {localErr}
          </div>
        )}
        <div className="flex gap-2" style={{ marginTop: 10 }}>
          <div className="flex-1">
            <Field
              value={code}
              onChange={(x) => setCode(x.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              inputMode="numeric"
              autoComplete="one-time-code"
              ariaLabel="6-digit sign-in code"
              onEnter={verify}
              autoFocus
            />
          </div>
          <Btn onClick={verify} disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Verify'}
          </Btn>
        </div>
        {!isDemo && (
          <p style={{ fontSize: 12.5, color: T.muted, marginTop: 8 }}>
            Didn&apos;t get it? Check your spam or junk folder{cooldown > 0 ? ', then resend it below' : ''}.
          </p>
        )}
        <div style={{ marginTop: 10 }}>
          {isDemo ? null : hitCap ? (
            <p style={{ fontSize: 12.5, color: T.muted }}>
              That&apos;s the resend limit for now. If it still hasn&apos;t arrived, email{' '}
              <a href="mailto:pgs@embiggen.co.in" style={{ color: T.emeraldDark, fontWeight: 600 }}>
                pgs@embiggen.co.in
              </a>
              .
            </p>
          ) : (
            <Btn variant="ghost" onClick={resend} disabled={busy || cooldown > 0}>
              {busy ? 'Sending…' : cooldown > 0 ? `Resend code (${cooldown}s)` : 'Resend code'}
            </Btn>
          )}
        </div>
        <div style={{ marginTop: 6 }}>
          <button
            onClick={() => { setSent(false); setCode(''); setLocalErr(null); setJustResent(false) }}
            style={{ background: 'none', border: 'none', color: T.emeraldDark, fontWeight: 600, cursor: 'pointer', fontSize: 12.5, padding: 0 }}
          >
            Use a different email
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      {isDemo ? (
        <AllyRow>
          Before we start, what&apos;s your email? I&apos;ll send a one-time 6-digit code — no password. This is
          a demo, so I won&apos;t actually email anything; hit <strong>Send code</strong> and I&apos;ll show you
          the next step.
        </AllyRow>
      ) : (
        <AllyRow>
          Before we start, what&apos;s your email? I&apos;ll send a one-time 6-digit code — no password. It&apos;s how
          your history and {vocab(brand).reviews} stay with you.
        </AllyRow>
      )}
      {localErr && (
        <div className="mb-3 text-sm rounded-lg px-4 py-3" style={{ background: T.errorLight, color: T.error, border: `1px solid ${T.errorBorder}` }}>
          {localErr}
        </div>
      )}
      <div className="flex gap-2">
        <div className="flex-1">
          <Field value={email} onChange={setEmail} placeholder="you@company.com" autoComplete="email" onEnter={send} autoFocus />
        </div>
        <Btn onClick={send} disabled={busy}>
          {busy ? 'Sending…' : 'Send code'}
        </Btn>
      </div>
      {!isDemo && (
        <>
          <p style={{ fontSize: 12.5, color: T.muted, margin: '14px 0 8px', textAlign: 'center' }}>or</p>
          <a
            href={googleStartHref(brand, returnTo)}
            style={{
              display: 'block', textAlign: 'center', textDecoration: 'none',
              fontFamily: 'var(--font-inter), sans-serif', fontWeight: 600, fontSize: 15,
              padding: '12px 24px', borderRadius: 8, color: T.charcoal, background: '#fff',
              border: `1px solid ${T.border}`,
            }}
          >
            Continue with Google
          </a>
          <p style={{ fontSize: 12, color: T.muted, marginTop: 8, textAlign: 'center' }}>
            Same account as the emailed code — we match on your verified Google email.
          </p>
        </>
      )}
    </>
  )
}

const GOOGLE_ERRORS: Record<string, string> = {
  google_cancelled: 'Google sign-in was cancelled. You can try again, or use the emailed code.',
  google_unverified: 'Google says that email address isn’t verified, so we can’t sign you in with it. Use the emailed code instead.',
  google_unavailable: 'Google sign-in isn’t available right now. Please use the emailed code.',
  google_failed: 'Google sign-in didn’t complete. Please try again, or use the emailed code.',
}

function googleStartHref(brand: Brand, returnTo: string | null): string {
  const q = new URLSearchParams({ brand })
  if (returnTo) q.set('returnTo', returnTo)
  return `/api/okr-ally/google/start?${q.toString()}`
}
