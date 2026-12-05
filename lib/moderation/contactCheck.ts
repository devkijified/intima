/**
 * Contact-info leak detection for companion content.
 * Catches phone numbers, social handles, and messaging app references
 * in public text (posts, captions, bios) to protect platform revenue.
 *
 * This is a deterrent, not a wall: it stops the casual cases. Determined
 * users will spell numbers out, and no regex catches that. The real
 * defense is platform economics (gifts, verification, reviews).
 */

/** Nigerian mobile: 08031234567, +2348031234567, 0803 123 4567, etc. */
const NIGERIAN_PHONE =
  /(?:\+?234|0)[\s.-]?([789][01]\d)[\s.-]?(\d{3})[\s.-]?(\d{4})/;

/** Generic long digit runs that look like phone numbers. */
const DIGIT_RUN = /(?:\d[\s.-]?){10,}/;

/** Spelled-out digits: "zero eight zero three..." (basic catch). */
const SPELLED_DIGITS =
  /(zero|one|two|three|four|five|six|seven|eight|nine)(\s+(zero|one|two|three|four|five|six|seven|eight|nine)){5,}/i;

/** Instagram: @handle, instagram.com/handle, "ig:", "my ig". */
const INSTAGRAM =
  /(@[a-zA-Z0-9._]{2,30}|instagram\.com\/[a-zA-Z0-9._]+|\big\b\s*[:\-]?\s*[@a-zA-Z0-9._]+|my\s+ig\b)/i;

/** WhatsApp: wa.me links, "whatsapp", "chat me up". */
const WHATSAPP = /(wa\.me\/|whatsapp|chat\s+me\s+up|dm\s+me\s+on\s+whatsapp)/i;

/** Telegram: t.me links, "telegram". */
const TELEGRAM = /(t\.me\/|telegram)/i;

/** Snapchat: "snapchat", "snap:". */
const SNAPCHAT = /(snapchat|\bsnap\s*[:\-])/i;

/** Email addresses. */
const EMAIL = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

export type LeakType =
  | 'phone'
  | 'instagram'
  | 'whatsapp'
  | 'telegram'
  | 'snapchat'
  | 'email'
  | 'link'
  | 'signal';

export interface LeakResult {
  clean: boolean;
  leaks: LeakType[];
}

/** Returns every leak type found in the text. */
export function scanForLeaks(text: string): LeakResult {
  if (!text) return { clean: true, leaks: [] };
  const leaks: LeakType[] = [];
  if (NIGERIAN_PHONE.test(text) || DIGIT_RUN.test(text) || SPELLED_DIGITS.test(text)) {
    leaks.push('phone');
  }
  if (INSTAGRAM.test(text)) leaks.push('instagram');
  if (WHATSAPP.test(text)) leaks.push('whatsapp');
  if (TELEGRAM.test(text)) leaks.push('telegram');
  if (SNAPCHAT.test(text)) leaks.push('snapchat');
  if (EMAIL.test(text)) leaks.push('email');
  return { clean: leaks.length === 0, leaks };
}

/** Backwards-compatible: true if any phone-like content. */
export function containsPhoneNumber(text: string): boolean {
  return scanForLeaks(text).leaks.includes('phone');
}

export const CONTACT_WARNING =
  'Contact details are not allowed in public posts. Members reach you through Intima, so there is no need to share them.';

export function leakWarning(leaks: LeakType[]): string {
  const labels: Record<LeakType, string> = {
    phone: 'phone numbers',
    instagram: 'Instagram handles',
    whatsapp: 'WhatsApp references',
    telegram: 'Telegram references',
    snapchat: 'Snapchat references',
    email: 'email addresses',
    link: 'off-platform links or directions',
    signal: 'Signal references',
  };
  return `We spotted ${leaks.map((l) => labels[l]).join(', ')} in your post. ${CONTACT_WARNING}`;
}

/* ------------------------------------------------------------------ */
/* Leak scan V2: normalization-resistant scanning for live surfaces.      */
/*                                                                    */
/* V1 above stays exactly as it is for its existing callers. V2 runs  */
/* the V1 patterns against both the raw text and a normalized copy   */
/* that undoes the common evasions (spaced or dotted letters,        */
/* leetspeak, Cyrillic lookalikes, fullwidth characters, zero-width  */
/* characters, digit emoji, spelled-out digits), then adds platform  */
/* patterns and a solicitation class on top.                          */
/* ------------------------------------------------------------------ */

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;

/** Fullwidth forms (U+FF01 to U+FF5E) sit exactly 0xFEE0 above ASCII. */
const FULLWIDTH = /[\uFF01-\uFF5E]/g;
const IDEOGRAPHIC_SPACE = /\u3000/g;

const CYRILLIC_LOOKALIKES: Record<string, string> = {
  '\u0430': 'a',
  '\u0435': 'e',
  '\u043E': 'o',
  '\u0440': 'p',
  '\u0441': 'c',
  '\u0445': 'x',
  '\u0443': 'y',
  '\u0410': 'a',
  '\u0415': 'e',
  '\u041E': 'o',
  '\u0420': 'p',
  '\u0421': 'c',
  '\u0425': 'x',
  '\u0423': 'y',
};
const CYRILLIC = /[\u0430\u0435\u043E\u0440\u0441\u0445\u0443\u0410\u0415\u041E\u0420\u0421\u0425\u0423]/g;

/** Keycap digit emoji: the digit, an optional variation selector, U+20E3. */
const KEYCAP = /([0-9])\uFE0F?\u20E3/g;
const KEYCAP_TEN = /\u{1F51F}/gu;
const CIRCLED_DIGIT = /[\u2460-\u2468]/g;
const CIRCLED_ZERO = /\u24EA/g;

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  $: 's',
  '@': 'a',
};

/**
 * Leetspeak is only undone inside tokens that also contain a letter,
 * so plain digit runs (phone numbers, prices) keep their digits.
 */
function deLeetToken(token: string): string {
  if (!/[a-z]/.test(token)) return token;
  return token.replace(/[013457$@]/g, (c) => LEET[c] ?? c);
}

const DIGIT_WORDS: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  wan: '1',
  tu: '2',
  tri: '3',
  fo: '4',
  faif: '5',
  siks: '6',
  sebun: '7',
  et: '8',
  nain: '9',
  ten: '10',
};
const DIGIT_WORD =
  /\b(zero|three|seven|eight|faif|sebun|siks|nain|one|two|four|five|six|nine|wan|tri|ten|fo|tu|et)\b/g;

/**
 * A copy of the text with evasions undone, for scanning only.
 * The original text is never changed.
 */
export function normalizeForScan(text: string): string {
  let out = (text ?? '').toLowerCase();
  out = out.replace(ZERO_WIDTH, '');
  out = out.replace(FULLWIDTH, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0)
  );
  out = out.replace(IDEOGRAPHIC_SPACE, ' ');
  out = out.replace(CYRILLIC, (c) => CYRILLIC_LOOKALIKES[c] ?? c);
  out = out.replace(KEYCAP_TEN, '10');
  out = out.replace(KEYCAP, '$1');
  out = out.replace(CIRCLED_DIGIT, (c) =>
    String(c.charCodeAt(0) - 0x2460 + 1)
  );
  out = out.replace(CIRCLED_ZERO, '0');
  out = out.replace(/[a-z0-9$@]+/g, deLeetToken);
  // Collapse spaced or dotted single letters: "w h a t s a p p" and
  // "w.h.a.t.s" both become the plain word.
  out = out.replace(/\b(?:[a-z][\s.]+){2,}[a-z]\b/g, (m) =>
    m.replace(/[\s.]+/g, '')
  );
  out = out.replace(DIGIT_WORD, (w) => DIGIT_WORDS[w] ?? w);
  return out;
}

/**
 * Phone-shaped digit runs in normalized text: 7 to 15 digits total,
 * counting digits across spaces, dots, or dashes. A bare run of 7 to
 * 9 digits with no separator and no leading plus is treated as an
 * amount or a count, not a phone number.
 */
function hasPhoneRun(normalized: string): boolean {
  const candidates = normalized.match(/\+?\d(?:[ .-]?\d){5,20}/g) ?? [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '').length;
    if (digits < 7 || digits > 15) continue;
    if (candidate.startsWith('+') || /[ .-]/.test(candidate) || digits >= 10) {
      return true;
    }
  }
  return false;
}

/** Platform patterns that only make sense against normalized text. */
const V2_WHATSAPP = /whats\s?app/;
const V2_TELEGRAM_WORD = /telegram/;
const V2_TME = /t\.me/;
const V2_SNAPCHAT = /snap\s?chat/;
/** Bare "snap" only counts in a contact context, never "oh snap". */
const V2_SNAP_CONTEXT =
  /(\bmy snap\b|\bon snap\b|\badd me on snap\b|\bsnap me\b|\bsnap\s*[:\-])/;
const V2_INSTAGRAM = /instagram|\binsta\b/;
const V2_SIGNAL = /signal\s?app|\bon signal\b|\bmy signal\b/;
const V2_OFFPLATFORM = /\bdm me\b|\binbox me\b|link in bio/;
const V2_SHORTENER = /bit\.ly|tinyurl/;
const V2_TG = /\btg\b/;
const V2_TG_CONTEXT = /(@|\bdm\b|\badd\b|\bmessage\b|\bchat\b|\bon\b|\bmy\b|\bhandle\b|\breach\b)/;

/** A money amount: naira sign plus digits, digits plus k or naira, or 4+ digits. */
const AMOUNT = /(₦\s*\d[\d,.]*|\d[\d,.]*\s*(?:k|naira|ngn)\b|\b\d{4,}\b)/;

/** True when the word and a money amount sit within about 40 characters. */
function nearAmount(text: string, word: RegExp): boolean {
  const forward = new RegExp(word.source + '[\\s\\S]{0,40}?' + AMOUNT.source);
  const reverse = new RegExp(AMOUNT.source + '[\\s\\S]{0,40}?' + word.source);
  return forward.test(text) || reverse.test(text);
}

function hasSolicitation(text: string): boolean {
  if (!text) return false;
  if (/meet in person/.test(text)) return true;
  if (/meet up/.test(text)) return true;
  if (/\boutcalls?\b/.test(text)) return true;
  if (/\bincalls?\b/.test(text)) return true;
  if (/short time/.test(text)) return true;
  if (/your place or mine/.test(text)) return true;
  if (/\brate is\b/.test(text)) return true;
  if (nearAmount(text, /overnight/)) return true;
  if (nearAmount(text, /per hour/)) return true;
  // "hotel" counts only with a meeting or a price next to it.
  if (
    /hotel[\s\S]{0,40}?(meet|₦\s*\d|\d[\d,.]*\s*(?:k|naira|ngn)\b|\b\d{4,}\b)/.test(text) ||
    /(meet|₦\s*\d|\d[\d,.]*\s*(?:k|naira|ngn)\b|\b\d{4,}\b)[\s\S]{0,40}?hotel/.test(text)
  ) {
    return true;
  }
  return false;
}

export interface LeakResultV2 extends LeakResult {
  solicitation: boolean;
}

/**
 * V2 scan: V1 patterns against raw and normalized text, extra
 * platform patterns and phone runs against the normalized text, and
 * the solicitation class against both. `clean` is true only when
 * there are no leaks and no solicitation.
 */
export function scanForLeaksV2(text: string): LeakResultV2 {
  if (!text) return { clean: true, leaks: [], solicitation: false };
  const normalized = normalizeForScan(text);
  const found = new Set<LeakType>();

  for (const candidate of [text, normalized]) {
    for (const leak of scanForLeaks(candidate).leaks) found.add(leak);
  }

  if (hasPhoneRun(normalized)) found.add('phone');
  if (V2_WHATSAPP.test(normalized)) found.add('whatsapp');
  if (V2_TELEGRAM_WORD.test(normalized) || V2_TME.test(normalized)) {
    found.add('telegram');
  }
  if (V2_TG.test(normalized) && V2_TG_CONTEXT.test(normalized)) {
    found.add('telegram');
  }
  if (V2_SNAPCHAT.test(normalized) || V2_SNAP_CONTEXT.test(normalized)) {
    found.add('snapchat');
  }
  if (V2_INSTAGRAM.test(normalized)) found.add('instagram');
  if (V2_SIGNAL.test(normalized)) found.add('signal');
  if (V2_OFFPLATFORM.test(normalized) || V2_SHORTENER.test(normalized)) {
    found.add('link');
  }

  const solicitation =
    hasSolicitation(text.toLowerCase()) || hasSolicitation(normalized);
  const leaks = [...found];
  return { clean: leaks.length === 0 && !solicitation, leaks, solicitation };
}
