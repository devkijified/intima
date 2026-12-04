/**
 * The Verification copy kit. Every user-facing sentence in the
 * vetting flow comes from here, verbatim, so the wording stays
 * identical on the page, in the routes and in notifications.
 * The fee line is built from the live settings values by the
 * caller; nothing here hardcodes a price.
 */

export const VETTING_COPY = {
  cardTitle: 'Get verified',
  explainer:
    "This pays for your own government ID check. You pick your NIN, BVN or driver's licence. It is not a fee for any person or any meeting. While it is valid, requests are free.",
  pick: "Choose one ID to check: NIN, BVN or driver's licence.",
  selfie:
    "Take a selfie. We match it to the photo on the official record, so nobody can use someone else's number.",
  declinedNote:
    'If a request is not accepted, you stay verified. You are never charged again for it.',
  waiting: 'We are checking your ID. This usually takes a few seconds.',
  notFound: 'We could not find this ID. Check the number and try again.',
  nameMismatch:
    'The name or date of birth did not match this ID. Check the details and try again.',
  selfieMismatch:
    'The selfie did not match the photo on this ID. Try again in good light, or use a different ID.',
  noPhoto:
    "This ID has no photo on the official record. Please verify with your NIN or driver's licence instead.",
  needsReview:
    'Our team is taking a closer look. We will tell you as soon as it is done.',
  notVerified: 'We could not verify you this time. You can try again for free for 30 days.',
  blocked: 'We could not complete your verification. Please contact support.',
  duplicate: 'This ID is already linked to another account.',
  companionsFree: 'Companions verify free.',
  insufficientCoins:
    'You do not have enough coins for Verification yet. Top up your wallet, or pay by card instead.',
  alreadyVerified: 'You are already verified.',
  refundCompleted:
    'A completed Verification cannot be refunded. The check was done and the result stands.',
  refundTooEarly:
    'A refund is due only if your check cannot be completed. If it is still not complete 7 days after you paid, the full amount comes back through the way you paid.',
  refundDone: 'Your Verification fee has been refunded through the way you paid.',
  refundPending:
    'Your refund is being processed through the way you paid. It can take a few days to land.',
  refundFailed:
    'The refund did not go through. Your money is still recorded here, and our team can complete it from the admin queue.',
  payFirst: 'Pay for Verification first, then the ID check opens.',
  providerError:
    'We could not complete the check just now. Please try again in a few minutes.',
  nothingToRefund: 'There is no Verification payment to refund.',
} as const;

/** "Verification: ₦5,000 (500 coins). Valid for 12 months." */
export function vettingFeeLine(feeNgn: number, validMonths: number): string {
  const coins = Math.round(feeNgn / 10);
  return `Verification: ₦${feeNgn.toLocaleString('en-NG')} (${coins.toLocaleString(
    'en-NG'
  )} coins). Valid for ${validMonths} months.`;
}

/** "Your verification ends on {date}. Renew to keep sending and receiving meetup requests." */
export function vettingExpiringLine(validUntil: string | Date): string {
  const date = new Date(validUntil).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return `Your verification ends on ${date}. Renew to keep sending and receiving meetup requests.`;
}

/** "Companions verify at a discount: ₦X." style line for a nonzero companion fee. */
export function companionFeeLine(feeNgn: number): string {
  if (feeNgn <= 0) return VETTING_COPY.companionsFree;
  return `Companions verify for ₦${feeNgn.toLocaleString('en-NG')}.`;
}
