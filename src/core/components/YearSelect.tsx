import type { useYearFilter } from '../useYearFilter';

/** Year picker, newest first. A native select also works with a TV remote. */
export function YearSelect({ filter: { year, setYear, options }, className }: { filter: ReturnType<typeof useYearFilter>; className: string }) {
  const known = !year || (year === 'unknown' ? options.unknown : options.years.some((option) => option.value === year));
  return (
    <select value={year} onChange={(event) => setYear(event.target.value)} className={className} aria-label="Filter by year">
      <option value="">All years</option>
      {/* Keep the choice visible when the current list has no title from that year. */}
      {!known && <option value={year}>{year === 'unknown' ? 'Unknown year' : year} (0)</option>}
      {options.unknown && <option value="unknown">{options.unknown}</option>}
      {options.years.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  );
}
