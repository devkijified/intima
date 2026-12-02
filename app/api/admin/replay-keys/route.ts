import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { replayStorageConfigured } from '@/lib/live/egress'

export const dynamic = 'force-dynamic'

// The replay storage keys (Admin Settings, wave 3). LiveKit
// egress records replays into Supabase Storage through its S3
// endpoint, and S3 access keys for the project can only be
// minted in the Supabase dashboard (Storage, S3 Connection,
// New access key), so the owner pastes them here once. They
// live in platform_settings under replay_s3_access_key_id and
// replay_s3_secret_access_key, outside the get_public_setting
// whitelist. This route only ever answers whether keys are
// configured: the values are never returned, never rendered,
// and never logged. Writing them is a super admin act.

const ACCESS_KEY = 'replay_s3_access_key_id'
const SECRET_KEY = 'replay_s3_secret_access_key'

function serviceDb() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

async function requireSuperAdmin() {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()
  if (!profile || profile.role !== 'super_admin') return null
  return user
}

export async function GET() {
  const user = await requireSuperAdmin()
  if (!user) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  const configured = await replayStorageConfigured(serviceDb())
  return NextResponse.json({ configured })
}

export async function POST(req: NextRequest) {
  const user = await requireSuperAdmin()
  if (!user) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as {
    accessKeyId?: unknown
    secretAccessKey?: unknown
  } | null
  const accessKeyId =
    typeof body?.accessKeyId === 'string' ? body.accessKeyId.trim() : ''
  const secretAccessKey =
    typeof body?.secretAccessKey === 'string' ? body.secretAccessKey.trim() : ''
  if (!accessKeyId || !secretAccessKey) {
    return NextResponse.json(
      { error: 'Paste both the access key ID and the secret access key.' },
      { status: 400 }
    )
  }
  if (accessKeyId.length > 200 || secretAccessKey.length > 300) {
    return NextResponse.json(
      { error: 'Those keys look too long. Check them and try again.' },
      { status: 400 }
    )
  }

  const svc = serviceDb()
  const now = new Date().toISOString()
  const rows = [
    {
      key: ACCESS_KEY,
      value: accessKeyId,
      description:
        'Supabase Storage S3 access key ID for LiveKit replay egress. Secret: never served by any API.',
      updated_at: now,
    },
    {
      key: SECRET_KEY,
      value: secretAccessKey,
      description:
        'Supabase Storage S3 secret access key for LiveKit replay egress. Secret: never served by any API.',
      updated_at: now,
    },
  ]
  for (const row of rows) {
    const { error } = await svc
      .from('platform_settings')
      .upsert(row, { onConflict: 'key' })
    if (error) {
      return NextResponse.json(
        { error: 'Could not save the keys.' },
        { status: 500 }
      )
    }
  }

  try {
    await svc.from('admin_audit_logs').insert({
      admin_id: user.id,
      action: 'replay_storage_keys_updated',
      target_type: 'platform_setting',
      target_id: 'replay_s3_keys',
      details: { configured: true },
    })
  } catch {
    // The audit trail is best effort; the save itself has landed.
  }

  return NextResponse.json({ ok: true, configured: true })
}
