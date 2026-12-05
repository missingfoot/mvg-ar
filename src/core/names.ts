/** Station/destination name normalisation shared by the GTFS matcher and live departure matching. */

export function normaliseName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/\bmuenchen\b/g, ' ')
    .replace(/\bu-bahn\b/g, ' ')
    .replace(/\bstr\./g, 'strasse')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bst\b/g, 'sankt')
    .trim();
}

export function namesMatch(a: string, b: string): boolean {
  const x = normaliseName(a);
  const y = normaliseName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const tx = x.split(' ');
  const ty = y.split(' ');
  return tx.every((t) => ty.includes(t)) || ty.every((t) => tx.includes(t));
}
