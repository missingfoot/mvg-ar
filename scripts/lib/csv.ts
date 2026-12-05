/** Minimal RFC4180-ish CSV line parser (quoted fields, doubled quotes). GTFS fields never contain newlines in practice. */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  while (i <= n) {
    if (line[i] === '"') {
      let v = '';
      i++;
      while (i < n) {
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            v += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else v += line[i++];
      }
      out.push(v);
      if (line[i] === ',') i++;
      else i = n + 1;
    } else {
      const j = line.indexOf(',', i);
      if (j === -1) {
        out.push(line.slice(i).replace(/\r$/, ''));
        i = n + 1;
      } else {
        out.push(line.slice(i, j));
        i = j + 1;
      }
    }
  }
  return out;
}

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.length > 0);
  const header = parseCsvLine(lines[0]);
  return lines.slice(1).map((l) => {
    const f = parseCsvLine(l);
    const row: Record<string, string> = {};
    header.forEach((h, k) => (row[h] = f[k] ?? ''));
    return row;
  });
}

/** "25:03:10" -> seconds (GTFS allows hours >= 24) */
export function gtfsTime(t: string): number {
  const [h, m, s] = t.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

export function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
