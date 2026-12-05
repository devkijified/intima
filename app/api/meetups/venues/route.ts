import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb, listActiveVenues } from '@/lib/meetups/server';

/**
 * GET /api/meetups/venues
 * The active curated venues a request may pick. The list is
 * empty until an admin enters real venues; nothing here invents
 * a place.
 */
export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createMeetupsDb();
  const venues = await listActiveVenues(svc);
  return NextResponse.json({ venues });
}
