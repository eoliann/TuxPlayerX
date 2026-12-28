import type { VodItem } from './types';

/** Selected period: '' (any), 'unknown', a decade such as '1990s' or a year such as '1994'. */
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
  if (year === null) return false;
  return filter.endsWith('s') ? Math.floor(year / 10) * 10 === parseInt(filter, 10) : year === Number(filter);
}

/**
 * Periods to offer. A complete list shows only what it contains, with counts. A partially loaded
 * one (MAC portals) offers every year, because later pages can hold years not seen yet.
 */
export function yearOptions(years: (number | null)[], partial: boolean, now = new Date().getFullYear()) {
  const totals = new Map<number, number>();
  let unknown = 0;
  for (const year of years) {
    if (year === null) unknown++; else totals.set(year, (totals.get(year) ?? 0) + 1);
  }
  if (partial) for (let year = FIRST_YEAR; year <= now; year++) if (!totals.has(year)) totals.set(year, 0);
  const decades = new Map<number, number>();
  for (const [year, total] of totals) {
    const decade = Math.floor(year / 10) * 10;
    decades.set(decade, (decades.get(decade) ?? 0) + total);
  }
  const list = (source: Map<number, number>, suffix: string): YearOption[] => [...source]
    .sort(([a], [b]) => b - a)
    .map(([year, total]) => ({ value: `${year}${suffix}`, label: partial ? `${year}${suffix}` : count(`${year}${suffix}`, total) }));
  return {
    decades: list(decades, 's'),
    years: list(totals, ''),
    unknown: partial ? 'Unknown year' : unknown ? count('Unknown year', unknown) : '',
  };
}
