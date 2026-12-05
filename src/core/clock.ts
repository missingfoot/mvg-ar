/** Europe/Berlin wall-clock helpers for GTFS service days. */
import type { ScheduleService } from './types.ts';

export const TZ = 'Europe/Berlin';

export interface LocalTime {
  /** YYYYMMDD */
  ymd: string;
  /** 0 = Monday … 6 = Sunday */
  weekday: number;
  /** seconds since local midnight */
  sec: number;
}

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function berlinTime(epochMs: number): LocalTime {
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(new Date(epochMs))) parts[p.type] = p.value;
  const y = +parts.year;
  const m = +parts.month;
  const d = +parts.day;
  const ms = epochMs % 1000;
  return {
    ymd: `${parts.year}${parts.month}${parts.day}`,
    weekday: (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7,
    sec: +parts.hour * 3600 + +parts.minute * 60 + +parts.second + (ms >= 0 ? ms : ms + 1000) / 1000,
  };
}

/** Calendar date shifted by `days`, as YYYYMMDD with its weekday. */
export function shiftDate(ymd: string, days: number): { ymd: string; weekday: number } {
  const dt = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + days));
  const s = dt.toISOString().slice(0, 10).replace(/-/g, '');
  return { ymd: s, weekday: (dt.getUTCDay() + 6) % 7 };
}

export function serviceRunsOn(svc: ScheduleService, ymd: string, weekday: number): boolean {
  if (svc.removed.includes(ymd)) return false;
  if (svc.added.includes(ymd)) return true;
  return ymd >= svc.start && ymd <= svc.end && svc.days[weekday] === '1';
}

/**
 * Epoch ms of a GTFS time (seconds after midnight of service day `ymd`, may exceed 24 h) in Berlin.
 * GTFS defines times relative to "noon minus 12 h", which equals local midnight except on DST days.
 */
export function gtfsToEpoch(ymd: string, sec: number): number {
  const y = +ymd.slice(0, 4);
  const m = +ymd.slice(4, 6) - 1;
  const d = +ymd.slice(6, 8);
  // noon UTC of that date, corrected by Berlin's offset at noon, minus 12 h
  const noonUtc = Date.UTC(y, m, d, 12);
  const lt = berlinTime(noonUtc);
  const offsetSec = lt.sec - 12 * 3600; // +3600 (CET) or +7200 (CEST)
  return noonUtc - offsetSec * 1000 - 12 * 3600 * 1000 + sec * 1000;
}
