import { useEffect, useMemo, useRef, useState } from 'react';
import type { VodItem } from './types';
import { matchesYear, vodYear, yearOptions, type YearFilter } from './vodYears';

/** Matches to look for, and pages to read at most, before waiting for "Load more". */
const BATCH_MATCHES = 24;
const BATCH_PAGES = 10;

interface Source {
  items: VodItem[];
  hasMore: boolean;
  /** True while loading or after an error: no further page is requested. */
  paused: boolean;
  /** Identifies the list (subscription, kind, category, search). */
  listKey: string;
  loadNext: () => void;
}

/**
 * Year filter for a VOD list. MAC portals send small pages, so while a year is selected further
 * pages are read automatically, in bounded batches, until enough titles match.
 */
export function useYearFilter({ items, hasMore, paused, listKey, loadNext }: Source) {
  const [year, setYearState] = useState<YearFilter>('');
  const batch = useRef({ target: BATCH_MATCHES, pages: BATCH_PAGES });
  const lastList = useRef(listKey);

  const years = useMemo(() => items.map((item) => vodYear(item)), [items]);
  const filtered = useMemo(() => (year ? items.filter((_, index) => matchesYear(years[index], year)) : items), [items, years, year]);
  const options = useMemo(() => yearOptions(years, hasMore), [years, hasMore]);

  useEffect(() => {
    if (lastList.current !== listKey) {
      // The new list is still being requested; `items` and `hasMore` describe the old one.
      lastList.current = listKey;
      batch.current = { target: BATCH_MATCHES, pages: BATCH_PAGES };
      return;
    }
    if (!year || !hasMore || paused || batch.current.pages <= 0 || filtered.length >= batch.current.target) return;
    batch.current.pages--;
    loadNext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, items, hasMore, paused, listKey]);

  return {
    year,
    filtered,
    options,
    setYear: (value: YearFilter) => {
      batch.current = { target: BATCH_MATCHES, pages: BATCH_PAGES };
      setYearState(value);
    },
    /** "Load more" pressed: read the next page and allow another batch. */
    loadMore: () => {
      batch.current = { target: filtered.length + BATCH_MATCHES, pages: BATCH_PAGES - 1 };
      loadNext();
    },
  };
}
