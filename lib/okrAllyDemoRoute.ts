import type { NextRequest } from 'next/server'
import { getSessionUser } from '@/lib/okrAlly'
import { runInDemoContext } from '@/lib/okrAllyDemoContext'

/**
 * Wrap a route handler so a demo session runs it inside the demo request
 * context (lib/okrAllyDemoContext.ts): sendBrevoEmail and createAndSendInvoice
 * become logged no-ops for the whole request. Used by every Company Admin
 * (`/api/okr-ally/org/*`) route, so allocation, CSV upload and admin handover
 * show their full flow in the demo company without a single email going out.
 */
export function withDemoContext<A extends unknown[], R>(
  handler: (req: NextRequest, ...rest: A) => Promise<R>
): (req: NextRequest, ...rest: A) => Promise<R> {
  return async (req, ...rest) => {
    const user = await getSessionUser(req).catch(() => null)
    return runInDemoContext(user?.is_demo === true, () => handler(req, ...rest))
  }
}
