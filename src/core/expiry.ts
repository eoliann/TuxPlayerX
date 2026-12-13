export const EXPIRY_WARNING_DAYS = 7;

/** A provider's zero/invalid date means unknown, not an expired subscription. */
function expiryDate(raw?: string | null): Date | null {
  const match = raw?.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?(?:Z|[+-](\d{2}):([0-5]\d))?)?$/i);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || Number(match[4] ?? 0) > 23 || Number(match[7] ?? 0) > 23) return null;
  // setUTCFullYear avoids JavaScript's special handling of years 0–99 as 1900–1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

export function formatExpiry(raw?: string | null): string {
  if (/^(?:0|-1|unlimited)$/i.test(raw?.trim() || '')) return 'Unlimited';
  return expiryDate(raw)?.toISOString().slice(0, 10) ?? 'Unknown';
}

/** Calendar days until expiry in the user's local calendar; null for unknown/unlimited. */
export function daysUntilExpiry(raw?: string | null, now = new Date()): number | null {
  const expiry = expiryDate(raw);
  if (!expiry || !Number.isFinite(now.getTime())) return null;
  const today = new Date(0);
  today.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  today.setUTCHours(0, 0, 0, 0);
  return Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
}
