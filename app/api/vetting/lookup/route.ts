import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createVettingDb,
  loadOpenRow,
  runLookup,
  vettingStatePayload,
  type VettingIdType,
} from '@/lib/vetting';
import { VETTING_COPY } from '@/lib/vetting/copy';

/**
 * POST /api/vetting/lookup
 * The government ID check itself. Only a paid row (or a waived
 * fee) can run it. Body: { id_type, number, legal_name,
 * date_of_birth, selfie } where the selfie is a base64 data
 * URL. The number and the selfie are used in memory only:
 * never logged, never stored. The answer is the new state and,
 * on failure, the plain sentence for the member.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    id_type?: string;
    number?: string;
    legal_name?: string;
    date_of_birth?: string;
    selfie?: string;
  } | null;

  const idType = body?.id_type as VettingIdType | undefined;
  if (idType !== 'nin' && idType !== 'bvn' && idType !== 'dl') {
    return NextResponse.json(
      { error: 'Pick the ID you are checking: NIN, BVN or driver\'s licence.' },
      { status: 400 }
    );
  }
  const number = typeof body?.number === 'string' ? body.number.trim() : '';
  const legalName = typeof body?.legal_name === 'string' ? body.legal_name.trim() : '';
  const dateOfBirth = typeof body?.date_of_birth === 'string' ? body.date_of_birth.trim() : '';
  const selfie = typeof body?.selfie === 'string' ? body.selfie : '';
  if (!number || !legalName || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || !selfie) {
    return NextResponse.json(
      { error: 'Add the ID number, your legal name, your date of birth and a selfie, then try again.' },
      { status: 400 }
    );
  }

  const svc = createVettingDb();
  const row = await loadOpenRow(svc, user.id);
  if (!row) {
    return NextResponse.json({ error: VETTING_COPY.payFirst }, { status: 402 });
  }
  if (row.status === 'verified') {
    const payload = await vettingStatePayload(svc, user.id, row);
    return NextResponse.json({ ...payload, ok: true, message: VETTING_COPY.alreadyVerified });
  }
  if (row.status !== 'paid') {
    return NextResponse.json({ error: VETTING_COPY.payFirst }, { status: 402 });
  }

  try {
    const outcome = await runLookup(svc, row.id, {
      idType,
      number,
      legalName,
      dateOfBirth,
      selfieBase64: selfie,
    });
    const payload = await vettingStatePayload(svc, user.id, outcome.row ?? row);
    return NextResponse.json({
      ...payload,
      ok: outcome.ok,
      message: outcome.message,
    });
  } catch {
    return NextResponse.json(
      { error: VETTING_COPY.providerError },
      { status: 502 }
    );
  }
}
