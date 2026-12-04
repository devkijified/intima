// Server-only Prembly adapter for the Verification flow (Phase 1
// of the meetups rebuild). Every Prembly call in the vetting flow
// lives in this file, behind typed functions, so nothing else in
// the codebase knows a Prembly URL, header or response shape.
// This file replaces the previous provider adapter: the owner
// picked Prembly on 2026-12-04 because the previous provider's
// signup had become a sales-led form with no self-serve keys.
//
// Environment: PREMBLY_API_KEY carries the secret key and
// PREMBLY_APP_ID carries the app id when one exists. There is a
// single base URL, https://api.prembly.com, for sandbox and live:
// the key decides the environment (Prembly 2.0), so there is no
// separate sandbox host. PREMBLY_ENV ('production' vs anything
// else) only records which side the deploy is on; it never
// changes the URL. A missing key means nothing auto-verifies:
// the state machine parks the row in manual review.
//
// CONFIRMED (researched 2026-12-04, from the provider's public
// API documentation as summarized in the swap brief): the single
// base URL above; auth headers x-api-key plus app-id; the 2.0
// lookup endpoints POST /verification/vnin-basic for NIN and
// POST /verification/bvn_validation for BVN; response codes
// "00" found, "01" not found, "02" service unavailable,
// "03" wallet empty.
//
// UNCONFIRMED (needs the sandbox key to pin; every guess below
// is flagged where it is used):
//   - Request body field names for the lookups. This file sends
//     { number } and the header comment lists the alternatives
//     to try first if the sandbox answers 400: nin / bvn /
//     bvn_number / number_nin.
//   - Response payload shape. The normalizer reads the code
//     from response_code, code or status (string "00" etc.),
//     then reads the record from a data, entity, verification
//     or top-level payload, accepting neighbouring field
//     spellings. If the sandbox shows a different shape, only
//     the normalizer needs edits.
//   - The driver's licence endpoint path. This file uses
//     POST /verification/drivers_license, following the same
//     /verification pattern; the path is a guess.
//   - The combined number-plus-face endpoints. Prembly's older
//     SDKs expose nin_face (NIN plus user image) and
//     bvn_with_face (BVN plus image). This file calls
//     POST /verification/nin_face and /verification/bvn_with_face
//     with { number, image }, both paths and field names
//     unconfirmed.
//   - A standalone face-compare endpoint (selfie against a
//     supplied official photo, with no ID number). None could
//     be established confidently, so none is called: that path
//     throws a provider error and the state machine returns
//     the member to 'paid' with a free retry, which is the
//     existing fail-closed behaviour. Driver's licence checks
//     therefore cannot auto-complete on the selfie step until
//     a face endpoint for licences is pinned; NIN and BVN can,
//     through the combined calls.
//
// Nothing returned here is persisted by callers except the
// normalized fields the state machine asks for. The raw payload
// rides along on the result for in-memory inspection only and
// must never be written to a table or a log. No function here
// logs the ID number, the selfie or the official photo.

export type VettingIdType = 'nin' | 'bvn' | 'dl';

export interface PremblyLookupResult {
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

/** Extra scope for the face check: the ID the selfie belongs to. */
export interface SelfieMatchScope {
  idType: VettingIdType;
  number: string;
}

const PREMBLY_BASE_URL = 'https://api.prembly.com';

export function premblyVettingConfigured(): boolean {
  return Boolean(process.env.PREMBLY_API_KEY);
}

/**
 * The face match pass threshold. The standing auto-approve line
 * is 80. PREMBLY_FACE_MATCH_THRESHOLD overrides it.
 */
export function selfiePassThreshold(): number {
  const n = Number(process.env.PREMBLY_FACE_MATCH_THRESHOLD ?? 80);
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

function premblyHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': process.env.PREMBLY_API_KEY!,
  };
  if (process.env.PREMBLY_APP_ID) headers['app-id'] = process.env.PREMBLY_APP_ID;
  return headers;
}

async function callPremblyPost(
  path: string,
  body: Record<string, unknown>,
  label: string
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${PREMBLY_BASE_URL}${path}`, {
      method: 'POST',
      headers: premblyHeaders(),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const message = pickString(asRecord(payload), ['detail', 'message', 'error']);
      throw new Error(
        `Prembly ${label} failed (${res.status})${message ? `: ${message}` : ''}`
      );
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

/** The provider's answer code ("00", "01", "02", "03"), or null. */
function responseCode(payload: unknown): string | null {
  const top = asRecord(payload);
  const nested = asRecord(top.data ?? top.entity ?? top.verification);
  for (const record of [top, nested]) {
    for (const key of ['response_code', 'code', 'status']) {
      const v = record[key];
      if (typeof v === 'string' && /^\d{2}$/.test(v.trim())) return v.trim();
    }
  }
  return null;
}

/** The record object: data, entity, verification wrapper, or top level. */
function recordOf(payload: unknown): Record<string, unknown> {
  const top = asRecord(payload);
  for (const key of ['data', 'entity', 'verification']) {
    const inner = asRecord(top[key]);
    if (Object.keys(inner).length > 0) return inner;
  }
  return top;
}

function normalizeLookup(payload: unknown): PremblyLookupResult {
  const code = responseCode(payload);
  // "02" service unavailable and "03" wallet empty are provider
  // trouble, never a not-found.
  if (code === '02' || code === '03') {
    throw new Error(`Prembly lookup unavailable (code ${code})`);
  }
  const record = recordOf(payload);
  const firstName = pickString(record, ['first_name', 'firstname', 'firstName']);
  const lastName = pickString(record, ['last_name', 'lastname', 'lastName', 'surname']);
  const dateOfBirth = toIsoDate(
    record.date_of_birth ?? record.birthdate ?? record.birth_date ?? record.dob ?? null
  );
  const photo = pickString(record, ['photo', 'image', 'photograph', 'photo_url']);
  const found = code === '01' ? false : Boolean(firstName || lastName || dateOfBirth);
  return { found, firstName, lastName, dateOfBirth, photo, raw: payload };
}

// UNCONFIRMED body field: { number } is the guess; try nin /
// bvn / bvn_number / number_nin first if the sandbox answers 400.
export async function lookupNin(nin: string): Promise<PremblyLookupResult> {
  const payload = await callPremblyPost(
    '/verification/vnin-basic',
    { number: nin },
    'NIN lookup'
  );
  return normalizeLookup(payload);
}

// UNCONFIRMED body field: { number } is the guess; try bvn /
// bvn_number first if the sandbox answers 400.
export async function lookupBvn(bvn: string): Promise<PremblyLookupResult> {
  const payload = await callPremblyPost(
    '/verification/bvn_validation',
    { number: bvn },
    'BVN lookup'
  );
  return normalizeLookup(payload);
}

// UNCONFIRMED endpoint: Prembly's catalogue includes FRSC
// driver's licence verification, but the 2.0 path was not
// established from the researched facts. This follows the same
// /verification pattern; pin it against the sandbox before any
// driver's licence check is allowed to auto-complete.
export async function lookupDriverLicence(number: string): Promise<PremblyLookupResult> {
  const payload = await callPremblyPost(
    '/verification/drivers_license',
    { number },
    'driver licence lookup'
  );
  return normalizeLookup(payload);
}

/** Strip a data URL prefix, leaving raw base64. */
function toBase64(image: string): string {
  const comma = image.indexOf(',');
  if (image.startsWith('data:') && comma >= 0) return image.slice(comma + 1);
  return image;
}

function normalizeFaceResult(payload: unknown, threshold: number): SelfieMatchResult {
  const code = responseCode(payload);
  if (code === '02' || code === '03') {
    throw new Error(`Prembly face check unavailable (code ${code})`);
  }
  const record = recordOf(payload);
  const matchRaw =
    record.match ?? record.face_match ?? record.matched ?? record.is_match ?? null;
  const confidenceRaw = Number(
    record.confidence ?? record.confidence_value ?? record.score ?? record.similarity ?? record.match_score
  );
  const confidence = Number.isFinite(confidenceRaw) ? confidenceRaw : null;
  // Fail closed: with no explicit verdict, a confidence at or
  // above the threshold passes, a "00" answer code passes, and
  // anything else does not.
  const match =
    typeof matchRaw === 'boolean'
      ? matchRaw
      : confidence !== null
        ? confidence >= threshold
        : code === '00';
  return { match, confidence, threshold };
}

/**
 * Match a member's selfie against the photo on the official
 * record. Prembly's combined number-plus-face checks are
 * preferred: with the ID type and number in scope (the third
 * argument, which runLookup passes), a NIN or BVN selfie is
 * checked in the same call that proves the number, against the
 * provider's own record photo, so the supplied official photo
 * is not needed on that path. Without the number in scope there
 * is no established standalone face-compare endpoint, so this
 * throws a provider error and the caller returns the member to
 * 'paid' with a free retry. That covers driver's licence
 * selfies until a licence face endpoint is pinned.
 *
 * UNCONFIRMED: the combined endpoint paths and body fields
 * (/verification/nin_face and /verification/bvn_with_face with
 * { number, image }) come from the older SDK method names
 * nin_face and bvn_with_face, not from a confirmed 2.0 path.
 */
export async function matchSelfieToPhoto(
  selfieBase64: string,
  officialPhoto: string,
  scope?: SelfieMatchScope
): Promise<SelfieMatchResult> {
  const threshold = selfiePassThreshold();
  void officialPhoto;
  if (!scope || !scope.number) {
    throw new Error('Prembly standalone face compare is not pinned yet');
  }
  if (scope.idType === 'dl') {
    throw new Error('Prembly driver licence face check is not pinned yet');
  }
  const path =
    scope.idType === 'nin' ? '/verification/nin_face' : '/verification/bvn_with_face';
  const payload = await callPremblyPost(
    path,
    { number: scope.number, image: toBase64(selfieBase64) },
    'face check'
  );
  return normalizeFaceResult(payload, threshold);
}
