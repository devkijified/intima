# Intima standing laws

These laws govern every feature, migration and piece of copy in this repo. A change that breaks one is rejected, whoever wrote it. They were set by the owner for the meetups rebuild and they replace the old connection era rules in full.

## 1. Where the money comes from

Value flows through Live, gifts, content and Verification. Intima earns from:

- The platform share of gifts, tickets, replays, private show minutes and fan club subscriptions. The percent is read from platform_settings, never hardcoded.
- Boosts, paid in coins.
- The one-time Verification fee, which pays for a member's own identity check.

Intima never charges for a meeting, never takes a cut of a meeting, never sets, shows, suggests or collects a price for anyone's time or company, and never ties coins, gifts, tickets or tips to a meetup.

The old rule that protected the connection fee is retired. It treated contact details as something that leaks around the fee. That rule is gone from these laws, from the docs and from code comments, and it must not come back.

## 2. Consent first

A meetup exists only when both people are verified and both have said yes inside the app. Meetups are off by default. Nobody can be browsed, ranked, sorted, mapped, filtered or discovered for meetups. Declining is free, silent and has no effect on anyone's profile, reach or ranking. No decline counters, no response rates, no acceptance percentages anywhere.

## 3. No location, no contact

Intima never shows, stores for display, or shares a home location, live location, address, phone number, WhatsApp, Telegram, Instagram, Snapchat, email or any handle between users. The only place two people are told about is the public venue they both agreed to, at the time they both agreed to. There is no geolocation API anywhere in the meetup feature.

## 4. The fee is called Verification

The only fee in the meetup world is Verification, and user-facing copy calls it that. Copy never calls it an unlock, a connection, an introduction, a booking fee or access. The fee pays for the payer's own government ID check, it is valid for a fixed period, it is never tied to a person, and it never changes because of the outcome of a request. Say "identity check" or "government ID check". Never claim a criminal record check or a background check.

## 5. Money for sex is banned and reported

Any attempt to arrange payment, rates, tips or gifts for a meeting, or any exchange of money for sex, is a rule break. It is scanned for, flagged to the admin queue, and it earns strikes, suspension, and reporting where the law requires.

## 6. House style

- Mobile first. Primary actions (Request, Accept, Check in, I'm safe, Panic, Pay for Verification) are pinned and visible on arrival, never inside a sideways scroll row. Bottom sheets, not modals, on phones.
- Fonts: Aeonik Pro Bold for display (font-display), Figtree for body, both self hosted.
- Icons: IconSax only, through @/lib/icons. Never import lucide-react.
- Type floors: body text never under 14px, meta text never under 11px. Counts render compact through formatCompactCount. Money always renders exact.
- Coin prices carry their exact naira twin (1 coin = ₦10) through the shared CoinPrice component. The Verification fee shows both: "₦5,000 (500 coins)".
- Zero em dashes in user-facing copy, docs and migration comments. No en dashes as separators either. Use commas, colons or periods.
- Every priced, gated or stateful surface carries a short plain HelpTip (components/ui/Tooltip.tsx).
- Wording: "Companion" for Companions, "member" for everyone else. Never "Model", "Provider", "client" or "escort" in anything a user can read. The database role value model stays. Marketing copy must not limit Intima to Nigeria.
- Errors are plain human sentences from lib/meetups/copy.ts. Never show raw system, SDK, Supabase or Paystack messages.

## 7. Engineering laws

- The server is the authority. Every rule is enforced in a SECURITY DEFINER SQL function or a server route using the service client. The client only displays. A hand-crafted request must fail the same way the UI does.
- Migrations are numbered, idempotent, with RLS on every table and explicit grant statements in the same file for every new table and function.
- SQL is run through the Management API and verified with a read. SQL is never handed to the owner to run.
- Device targets: iPhone XR on iOS 16 Safari, iPhone 17 Pro Safari, current Android Chrome. iOS 16 rules apply (no Promise.withResolvers, no Object.groupBy, no :has(), 100svh fallbacks, 16px inputs, safe-area insets on bars, animate only transform and opacity).
- Honesty: if something cannot be verified, the report says so and the code fails closed.
