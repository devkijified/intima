import { redirect } from 'next/navigation'

/**
 * The request board retired with the legacy connection model
 * (meetups rebuild). The hub is /meetups now. The board's read
 * and refund code stays in place until the Phase 5 drain proves
 * zero open requests and zero pending refunds.
 */
export default function BoardPage() {
  redirect('/meetups')
}
