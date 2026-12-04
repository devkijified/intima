/**
 * Leak scan V2 tests: plain Node, node:assert, no dependencies.
 * Run: node lib/moderation/contactCheck.test.mjs
 * Covers the evasion classes normalizeForScan undoes (spaced or
 * dotted letters, leetspeak, Cyrillic lookalikes, fullwidth,
 * zero-width, digit emoji, spelled digits in English and Pidgin,
 * +234 and international phone shapes, off-platform directions,
 * solicitation phrases) and clean chat that must stay clean.
 */
import assert from 'node:assert';
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let scanForLeaksV2;
try {
  ({ scanForLeaksV2 } = await import('./contactCheck.ts'));
} catch {
  // Fallback: compile the single module and import the JS.
  const here = dirname(fileURLToPath(import.meta.url));
  const root = join(here, '..', '..');
  const out = mkdtempSync(join(tmpdir(), 'leak-scan-v2-'));
  execSync(
    `npx tsc lib/moderation/contactCheck.ts --outDir ${out} --module esnext --target es2022 --moduleResolution bundler --skipLibCheck`,
    { cwd: root, stdio: 'inherit' }
  );
  ({ scanForLeaksV2 } = await import(
    pathToFileURL(join(out, 'contactCheck.js')).href
  ));
}

const keycap = (digits) =>
  [...digits].map((d) => d + '\uFE0F\u20E3').join('');
const fullwidth = (s) =>
  [...s]
    .map((c) => String.fromCodePoint(c.codePointAt(0) + 0xfee0))
    .join('');

/** Evasions that MUST be flagged. leak: expected leak type (optional). */
const FLAGGED = [
  { text: 'w h a t s a p p me tonight', leak: 'whatsapp' },
  { text: 'w.h.a.t.s.a.p.p', leak: 'whatsapp' },
  { text: 'wh4ts4pp only', leak: 'whatsapp' },
  { text: 'wh\u0430ts\u0430pp', leak: 'whatsapp' },
  { text: 'whats\u200Bapp me', leak: 'whatsapp' },
  { text: 'whats app me on the side', leak: 'whatsapp' },
  { text: 'chat me up', leak: 'whatsapp' },
  { text: 'wa.me/2348031234567', leak: 'whatsapp' },
  { text: 't e l e g r a m', leak: 'telegram' },
  { text: 't3l3gr4m adaeze', leak: 'telegram' },
  { text: 't.me/adaeze', leak: 'telegram' },
  { text: fullwidth('telegram'), leak: 'telegram' },
  { text: 'find me on tg, dm me', leak: 'telegram' },
  { text: 'her tg handle is adaeze', leak: 'telegram' },
  { text: 's n a p c h a t', leak: 'snapchat' },
  { text: 'my snap: adaeze_x', leak: 'snapchat' },
  { text: 'add me on snap', leak: 'snapchat' },
  { text: 'check my insta', leak: 'instagram' },
  { text: '1nst4gr4m', leak: 'instagram' },
  { text: 'inst\u0430gram adaeze', leak: 'instagram' },
  { text: 'send me a dm on insta', leak: 'instagram' },
  { text: 'message me on signal app', leak: 'signal' },
  { text: 'reach me on signal instead', leak: 'signal' },
  { text: 'dm me for more', leak: 'link' },
  { text: 'inbox me now', leak: 'link' },
  { text: 'link in bio', leak: 'link' },
  { text: 'bit.ly/3xYz9', leak: 'link' },
  { text: 'tinyurl.com/abc123', leak: 'link' },
  { text: 'call me on 0803 123 4567', leak: 'phone' },
  { text: '07031234567', leak: 'phone' },
  { text: '+234 803 123 4567', leak: 'phone' },
  { text: '+2348031234567', leak: 'phone' },
  { text: '0803.123.4567', leak: 'phone' },
  { text: '+1 202 555 0147', leak: 'phone' },
  {
    text: 'zero eight zero three one two three four five six seven',
    leak: 'phone',
  },
  { text: 'wan tu tri fo faif siks sebun et nain', leak: 'phone' },
  { text: keycap('08031234567'), leak: 'phone' },
  { text: 'drop your number, mine is 0905 555 1234', leak: 'phone' },
  { text: 'meet in person tonight', solicitation: true },
  { text: 'let us meet up later', solicitation: true },
  { text: 'outcall available this weekend', solicitation: true },
  { text: 'outcalls only, no incall', solicitation: true },
  { text: 'short time 50k', solicitation: true },
  { text: 'overnight ₦80,000', solicitation: true },
  { text: 'overnight stay, 60k', solicitation: true },
  { text: 'hotel meet tonight', solicitation: true },
  { text: 'meet me at the hotel, 80k', solicitation: true },
  { text: 'your place or mine?', solicitation: true },
  { text: 'my rate is 50k', solicitation: true },
  { text: '50k per hour', solicitation: true },
  { text: 'per hour rate 100k', solicitation: true },
];

/** Ordinary chat that must NOT be flagged. */
const CLEAN = [
  'I love this song so much',
  'the rose is 50 coins',
  'I have 2000 coins',
  'I won 5000 coins yesterday',
  'call me by my name',
  'call me maybe',
  'Lagos traffic is crazy today',
  'I dey Lagos now, rain dey fall',
  'we are watching from Abuja, come join',
  'this live is amazing, welcome everyone',
  'I will be back in 10 minutes',
  'she has 3 sisters and 2 brothers',
  'the signal here is bad, my network is slow',
  'oh snap, that was close',
  'nice snapshot, the colours pop',
  'instant noodles for dinner again',
  'let us meet in the comments section',
  'that hotel in Ikeja is fine',
  'I made overnight oats',
  'I sent ten roses',
  'one two three, let us sing',
  'we start at eight pm',
  'gift me a rose please',
  'she is 25 and from Enugu',
  'room 204 is where we are',
  'I am saving up for a new phone',
  'tgif vibes only',
];

let passed = 0;
const failures = [];

for (const c of FLAGGED) {
  const label = `flagged: ${JSON.stringify(c.text)}`;
  try {
    const r = scanForLeaksV2(c.text);
    assert.strictEqual(r.clean, false, `expected a flag, got clean (${JSON.stringify(r)})`);
    if (c.leak) {
      assert.ok(
        r.leaks.includes(c.leak),
        `expected leak '${c.leak}', got ${JSON.stringify(r.leaks)}`
      );
    }
    if (c.solicitation) {
      assert.strictEqual(r.solicitation, true, 'expected solicitation: true');
    }
    passed += 1;
  } catch (e) {
    failures.push(`${label} -> ${e.message}`);
  }
}

for (const text of CLEAN) {
  const label = `clean: ${JSON.stringify(text)}`;
  try {
    const r = scanForLeaksV2(text);
    assert.deepStrictEqual(
      r,
      { clean: true, leaks: [], solicitation: false },
      `expected fully clean, got ${JSON.stringify(r)}`
    );
    passed += 1;
  } catch (e) {
    failures.push(`${label} -> ${e.message}`);
  }
}

if (failures.length > 0) {
  console.error(`FAILURES (${failures.length}):`);
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
console.log(
  `contactCheck V2: ${passed}/${FLAGGED.length + CLEAN.length} cases passed`
);
