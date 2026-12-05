import { redirect } from 'next/navigation'

/**
 * Bookings retired with the legacy connection model (meetups
 * rebuild). The hub is /meetups now.
 */
export default function BookingsPage() {
  redirect('/meetups')
}
