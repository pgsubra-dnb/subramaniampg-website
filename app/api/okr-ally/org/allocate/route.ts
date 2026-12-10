import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/okrAlly'
import { withDemoContext } from '@/lib/okrAllyDemoRoute'
import { allocateOrgCredits, OrgError } from '@/lib/okrAllyOrg'
import { toBrand } from '@/lib/okrAllyBrand'

export const dynamic = 'force-dynamic'

/** Company Admin — allocate credits from the org pool to an employee email.
 *  Body: { email, credits }. */
export const POST = withDemoContext(async function POST(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  try {
    const result = await allocateOrgCredits(user, {
      email: typeof body.email === 'string' ? body.email : '',
      credits: Number(body.credits),
      brand: toBrand(body.brand),
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof OrgError) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    console.error('OKR Ally org allocate error:', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
})
