/**
 * Counting a group: the same rules as backend/api/duyuf/mutawif/headcount.py,
 * both checked against sample/headcount_cases.json.
 */

export const PLACES = ["bus", "hotel", "airport", "site", "other"] as const;
export type Place = (typeof PLACES)[number];

/* What a Rafeeq card's QR code holds: a link ending in #rfq_<secret>, or the secret alone. */
const CARD = /(?:^|[#/?=&\s])(rfq_[A-Za-z0-9_\-.]{4,120})(?:$|[\s&])/;

/** The Rafeeq card secret in what the camera read, or null if it is not a Rafeeq card. */
export function cardIn(text: string): string | null {
  return CARD.exec((text ?? "").trim())?.[1] ?? null;
}

/** Who is here and who is missing, in the group's order; marks for people not expected are not counted. */
export function tally(expected: readonly string[], marked: readonly string[]): { expected: number; here: number; missing: string[] } {
  const seen = new Set(marked);
  const missing = expected.filter((p) => !seen.has(p));
  return { expected: expected.length, here: expected.length - missing.length, missing };
}
