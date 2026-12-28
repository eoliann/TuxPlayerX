import type { VodItem } from './types';

/** Selected year: '' (any), 'unknown' or a year such as '1994'. */
export type YearFilter = string;
export interface YearOption { value: YearFilter; label: string }

const FIRST_YEAR = 1950;
const count = (label: string, total: number) => `${label} (${total})`;

/** Release year from the provider, or from the title ("Name (2024)") when the provider sends none. */
export function vodYear(item: Pick<VodItem, 'name' | 'year'>, now = new Date().getFullYear()): number | null {
  const valid = (text?: string) => { const year = Number(text); return year >= 1880 && year <= now + 2 ? year : null; };
  const provided = valid(/(?:18|19|20)\d{2}/.exec(item.year ?? '')?.[0]);
  if (provided) return provided;
  const bracketed = [...item.name.matchAll(/[([]((?:18|19|20)\d{2})[)\]]/g)].at(-1);
  return valid(bracketed?.[1]) ?? valid(/\S[ ._-]+((?:18|19|20)\d{2})\s*$/.exec(item.name)?.[1]);
}

export function matchesYear(year: number | null, filter: YearFilter) {
  if (!filter) return true;
  if (filter === 'unknown') return year === null;
  return year === Number(filter);
}

/**
 * Years to offer. A complete list shows only what it contains, with counts. A partially loaded
 * one (MAC portals) offers every year, because later pages can hold years not seen yet.
 */
export function yearOptions(years: (number | null)[], partial: boolean, now = new Date().getFullYear()) {
  const totals = new Map<number, number>();
  let unknown = 0;
  for (const year of years) {
    if (year === null) unknown++; else totals.set(year, (totals.get(year) ?? 0) + 1);
  }
  if (partial) for (let year = FIRST_YEAR; year <= now; year++) if (!totals.has(year)) totals.set(year, 0);
  const list: YearOption[] = [...totals]
    .sort(([a], [b]) => b - a)
    .map(([year, total]) => ({ value: String(year), label: partial ? String(year) : count(String(year), total) }));
  return {
    years: list,
    unknown: partial ? 'Unknown year' : unknown ? count('Unknown year', unknown) : '',
  };
}
