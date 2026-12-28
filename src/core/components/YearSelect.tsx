import type { useYearFilter } from '../useYearFilter';

/** Year picker: decades first, then single years. A native select also works with a TV remote. */
export function YearSelect({ filter: { year, setYear, options }, className }: { filter: ReturnType<typeof useYearFilter>; className: string }) {
  const known = !year || (year === 'unknown' ? options.unknown : [...options.decades, ...options.years].some((option) => option.value === year));
  return (
    <select value={year} onChange={(event) => setYear(event.target.value)} className={className} aria-label="Filter by year">
      <option value="">All years</option>
      {/* Keep the choice visible when the current list has no title from that period. */}
      {!known && <option value={year}>{year === 'unknown' ? 'Unknown year' : year} (0)</option>}
      {options.unknown && <option value="unknown">{options.unknown}</option>}
      {options.decades.length > 0 && <optgroup label="Decades">
        {options.decades.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </optgroup>}
      {options.years.length > 0 && <optgroup label="Years">
        {options.years.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </optgroup>}
    </select>
  );
}
