// Server-only Dojah adapter for the Verification flow (Phase 1
// of the meetups rebuild). Every Dojah call in the vetting flow
// lives in this file, behind typed functions, so nothing else in
// the codebase knows a Dojah URL, header or response shape.
//
// Environment: DOJAH_ENV = 'production' talks to
// https://api.dojah.io; anything else (including unset) talks to
// https://sandbox.dojah.io. Failing closed to the sandbox means
// a missing env value can never charge a live lookup. Auth
// headers follow the Dojah API reference: AppId carries
// DOJAH_APP_ID and Authorization carries DOJAH_SECRET_KEY itself
// (no Bearer scheme), the same shape lib/verification uses.
//
// ASSUMPTION (isolated here on purpose): the KYC lookup calls
// answer { entity: { first_name, last_name, date_of_birth,
// photo, ... } } and the photo check answers
// { entity: { selfie: { match, confidence_value } } }, the
// shapes the older adapter already reads. The normalizers below
// accept a few neighbouring key spellings, and if the sandbox
// proof shows different shapes, only this file needs edits.
//
// Nothing returned here is persisted by callers except the
// normalized fields the state machine asks for. The raw payload
// rides along on the result for in-memory inspection only and
// must never be written to a table or a log.

export type VettingIdType = 'nin' | 'bvn' | 'dl';

export interface DojahLookupResult {
  found: boolean;
  firstName: string | null;
  lastName: string | null;
  /** yyyy-mm-dd, or null when the record carries no usable date. */
  dateOfBirth: string | null;
  /** URL or base64 of the photo on the official record, or null. */
  photo: string | null;
  raw: unknown;
}

export interface SelfieMatchResult {
  match: boolean;
  /** 0 to 100 when the provider reports one, else null. */
  confidence: number | null;
  /** The pass threshold applied by this adapter. */
  threshold: number;
}

function dojahBaseUrl(): string {
  return process.env.DOJAH_ENV === 'production'
    ? 'https://api.dojah.io'
    : 'https://sandbox.dojah.io';
}

export function dojahVettingConfigured(): boolean {
  return Boolean(process.env.DOJAH_APP_ID && process.env.DOJAH_SECRET_KEY);
}

/**
 * The face match pass threshold. The older adapter's guidance:
 * the provider calls 60 a pass and 90 strong; Intima's standing
 * auto-approve line is 80. DOJAH_FACE_MATCH_AUTO_APPROVE_CONFIDENCE
 * overrides it.
 */
export function selfiePassThreshold(): number {
  const n = Number(process.env.DOJAH_FACE_MATCH_AUTO_APPROVE_CONFIDENCE ?? 80);
  if (!Number.isFinite(n)) return 80;
  return Math.min(100, Math.max(0, n));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = record[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/** Any date-ish value to yyyy-mm-dd, or null. */
function toIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  const direct = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (direct) return `${direct[1]}-${direct[2]}-${direct[3]}`;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

async function callDojahGet(path: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${dojahBaseUrl()}${path}`, {
      method: 'GET',
      headers: {
        AppId: process.env.DOJAH_APP_ID!,
        Authorization: process.env.DOJAH_SECRET_KEY!,
      },
      signal: controller.signal,
    });
    const payload: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const message = asRecord(payload).error;
      throw new Error(
        `Dojah lookup failed (${res.status})${typeof message === 'string' ? `: ${message}` : ''}`
      );
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

async function callDojahPost(path: string, body: Record<string, unknown>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${dojahBaseUrl()}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        AppId: process.env.DOJAH_APP_ID!,
        Authorization: process.env.DOJAH_SECRET_KEY!,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const message = asRecord(payload).error;
      throw new Error(
        `Dojah photo check failed (${res.status})${typeof message === 'string' ? `: ${message}` : ''}`
      );
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeLookup(payload: unknown): DojahLookupResult {
  const entity = asRecord(asRecord(payload).entity);
  const firstName = pickString(entity, ['first_name', 'firstName', 'firstname']);
  const lastName = pickString(entity, ['last_name', 'lastName', 'surname', 'lastname']);
  const dateOfBirth = toIsoDate(
    entity.date_of_birth ?? entity.dob ?? entity.birth_date ?? null
  );
  const photo = pickString(entity, ['photo', 'image', 'photograph', 'photo_url']);
  const found = Boolean(firstName || lastName || dateOfBirth);
  return { found, firstName, lastName, dateOfBirth, photo, raw: payload };
}

export async function lookupNin(nin: string): Promise<DojahLookupResult> {
  const payload = await callDojahGet(
    `/api/v1/kyc/nin?nin=${encodeURIComponent(nin)}`
  );
  return normalizeLookup(payload);
}

export async function lookupBvn(bvn: string): Promise<DojahLookupResult> {
  const payload = await callDojahGet(
    `/api/v1/kyc/bvn?bvn=${encodeURIComponent(bvn)}`
  );
  return normalizeLookup(payload);
}

export async function lookupDriverLicence(number: string): Promise<DojahLookupResult> {
  const payload = await callDojahGet(
    `/api/v1/kyc/dl?dl_number=${encodeURIComponent(number)}`
  );
  return normalizeLookup(payload);
}

/** Strip a data URL prefix, leaving raw base64. */
function toBase64(image: string): string {
  const comma = image.indexOf(',');
  if (image.startsWith('data:') && comma >= 0) return image.slice(comma + 1);
  return image;
}

/** The official photo may arrive as a URL: fetch it to base64. */
async function photoToBase64(photo: string): Promise<string> {
  if (/^https?:\/\//i.test(photo)) {
    const res = await fetch(photo);
    if (!res.ok) throw new Error('Could not read the photo on the official record');
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.toString('base64');
  }
  return toBase64(photo);
}

/**
 * Match a member's selfie against the photo on the official
 * record. Field names mirror the older adapter's photo check:
 * photoid_image is the record photo, selfie_image is the member.
 */
export async function matchSelfieToPhoto(
  selfieBase64: string,
  officialPhoto: string
): Promise<SelfieMatchResult> {
  const threshold = selfiePassThreshold();
  const [photoidImage, selfieImage] = [
    await photoToBase64(officialPhoto),
    toBase64(selfieBase64),
  ];
  const payload = await callDojahPost('/api/v1/kyc/photoid/verify', {
    photoid_image: photoidImage,
    selfie_image: selfieImage,
  });
  const entity = asRecord(asRecord(payload).entity);
  const selfie = asRecord(entity.selfie ?? entity);
  const matchRaw = selfie.match ?? entity.match;
  const match = typeof matchRaw === 'boolean' ? matchRaw : false;
  const confidenceRaw = Number(selfie.confidence_value ?? selfie.confidence ?? entity.confidence_value);
  const confidence = Number.isFinite(confidenceRaw) ? confidenceRaw : null;
  return { match, confidence, threshold };
}
