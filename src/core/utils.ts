import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
export { daysUntilExpiry, formatExpiry, EXPIRY_WARNING_DAYS } from './expiry';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function maskMac(value?: string | null): string {
  if (!value) return '';
  const clean = value.trim();
  if (clean.length < 8) return clean;
  return `${clean.slice(0, 8)}:**:**:**`;
}

export function formatConnections(active?: number | null, max?: number | null): string {
  if (active == null && max == null) return 'Unknown';
  return `${active ?? 'Unknown'} / ${max ?? 'Unknown'}`;
}

/** True when a programme that started at `start` (Unix seconds) can be replayed from the channel's TV archive. */
export function isCatchupAvailable(catchupDays: number | null | undefined, start: number, nowSeconds = Date.now() / 1000): boolean {
  if (!catchupDays || catchupDays <= 0) return false;
  return start < nowSeconds - 60 && start > nowSeconds - catchupDays * 86_400;
}
