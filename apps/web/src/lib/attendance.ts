import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { AttendanceSettings, LeaveRequest, Shift, WorkSite } from "./types";

/* Everything about time here is in the workspace time zone
   (attendance_settings.timezone, SAST by default), never the
   browser's: a payroll day is the same day for everyone. */

export const DEFAULT_TZ = "Africa/Johannesburg";

export const DEFAULT_SETTINGS: AttendanceSettings = {
  max_accuracy_m: 50,
  require_qr: false,
  long_shift_hours: 14,
  late_after: "08:15:00",
  overtime_after_hours: 9,
  timezone: DEFAULT_TZ,
  annual_days: 15,
  sick_days: 10,
  family_days: 3,
  updated_at: "",
};

// ---------------------------------------------------------------
// Time zone helpers
// ---------------------------------------------------------------

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFmt(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** Calendar date ("2026-11-18") and clock time ("08:02") in `tz`. */
export function zoned(at: Date | string, tz: string) {
  const d = typeof at === "string" ? new Date(at) : at;
  const p: Record<string, string> = {};
  for (const x of partsFmt(tz).formatToParts(d)) p[x.type] = x.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    seconds: Number(p.second),
  };
}

/** The instant at which `date` `time` happens in `tz` (for admin corrections). */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const z = zoned(new Date(guess), tz);
    const [zy, zm, zd] = z.date.split("-").map(Number);
    const [zh, zmin] = z.time.split(":").map(Number);
    const seen = Date.UTC(zy, zm - 1, zd, zh, zmin);
    guess += wanted - seen;
  }
  return new Date(guess);
}

export function today(tz: string): string {
  return zoned(new Date(), tz).date;
}

/** Date arithmetic on "YYYY-MM-DD" strings, in UTC so DST never shifts a day. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function isoDow(date: string): number {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export function mondayOf(date: string): string {
  return addDays(date, 1 - isoDow(date));
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function weekdaysBetween(from: string, to: string): number {
  if (!from || !to || to < from) return 0;
  return daysBetween(from, to).filter((d) => isoDow(d) < 6).length;
}

const longDay = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dowShort = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

const asUtc = (date: string) => new Date(`${date}T00:00:00Z`);
export const fmtLongDay = (date: string) => longDay.format(asUtc(date));
export const fmtShortDay = (date: string) => shortDay.format(asUtc(date));
export const fmtDayMonth = (date: string) => dayMonth.format(asUtc(date));
export const fmtDow = (date: string) => dowShort.format(asUtc(date));

/** "16 – 22 Nov 2026", "28 Nov – 4 Dec 2026", "16 Nov 2026". */
export function fmtRange(from: string, to: string): string {
  if (from === to) return dayMonthYear.format(asUtc(from));
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const left = sameMonth ? String(Number(from.slice(8))) : sameYear ? fmtDayMonth(from) : dayMonthYear.format(asUtc(from));
  return `${left} – ${dayMonthYear.format(asUtc(to))}`;
}

/** "8h 36m", "45m", "0m". */
export function fmtMinutes(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}m`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/** Hours with one decimal, as payroll reads them: "8.6". */
export const fmtHours = (mins: number) => (Math.round(mins / 6) / 10).toFixed(1);

/** "03:12:45" for the running clock. */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

export function fmtDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

// ---------------------------------------------------------------
// Distance (mirrors public.distance_m in the migration)
// ---------------------------------------------------------------

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const a =
    Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function nearestSite(sites: WorkSite[], lat: number, lng: number) {
  let best: { site: WorkSite; distance: number } | null = null;
  for (const site of sites) {
    if (!site.active) continue;
    const distance = distanceM(lat, lng, site.latitude, site.longitude);
    if (!best || distance < best.distance) best = { site, distance };
  }
  return best;
}

// ---------------------------------------------------------------
// Location
// ---------------------------------------------------------------

export type GeoState =
  | { status: "locating" }
  | { status: "unsupported" }
  | { status: "denied" }
  | { status: "error"; message: string }
  | { status: "ok"; latitude: number; longitude: number; accuracy: number; at: number };

/** Watches the device position while the page is open. */
export function usePosition(enabled = true): GeoState {
  const [state, setState] = useState<GeoState>(() =>
    typeof navigator !== "undefined" && "geolocation" in navigator ? { status: "locating" } : { status: "unsupported" },
  );
  useEffect(() => {
    if (!enabled || !("geolocation" in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      (p) =>
        setState({
          status: "ok",
          latitude: p.coords.latitude,
          longitude: p.coords.longitude,
          accuracy: p.coords.accuracy,
          at: p.timestamp,
        }),
      (err) =>
        setState(
          err.code === err.PERMISSION_DENIED
            ? { status: "denied" }
            : { status: "error", message: err.message || "Your location could not be found." },
        ),
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled]);
  return state;
}

// ---------------------------------------------------------------
// Shared loads
// ---------------------------------------------------------------

export async function loadSettings(): Promise<AttendanceSettings> {
  const { data, error } = await supabase.from("attendance_settings").select("*").maybeSingle();
  if (error) throw error;
  return { ...DEFAULT_SETTINGS, ...(data ?? {}) } as AttendanceSettings;
}

export async function loadSites(): Promise<WorkSite[]> {
  const { data, error } = await supabase.from("work_sites").select("*").order("name");
  if (error) throw error;
  return (data ?? []) as WorkSite[];
}

/** Result of clock_in / clock_out: refusals come back as data, not errors. */
export interface ClockResult {
  ok: boolean;
  reason?: string;
  message?: string;
  site_name?: string;
  distance_m?: number;
  clock_in_at?: string;
  clock_out_at?: string;
}

// ---------------------------------------------------------------
// Totals: one row per person per day
// ---------------------------------------------------------------

export interface DayTotal {
  minutes: number;
  firstIn: string | null; // "08:02" local
  lastOut: string | null; // "16:34" local, null while open
  open: boolean;
  /** Open past the long-shift limit: counted as 0 until an admin fixes it. */
  stale: boolean;
  shifts: Shift[];
}

/** Worked minutes per local day. A shift belongs to the day it started.
 *  An open shift counts up to now, unless it has run past the long-shift
 *  limit, when it counts nothing until an admin confirms the end time. */
export function dailyTotals(shifts: Shift[], rules: AttendanceSettings, now = Date.now()) {
  const byUser = new Map<string, Map<string, DayTotal>>();
  const limitMs = rules.long_shift_hours * 3600_000;
  for (const s of [...shifts].sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at))) {
    const start = new Date(s.clock_in_at).getTime();
    const end = s.clock_out_at ? new Date(s.clock_out_at).getTime() : now;
    const stale = !s.clock_out_at && end - start > limitMs;
    const minutes = stale ? 0 : (end - start) / 60_000;
    const inLocal = zoned(s.clock_in_at, rules.timezone);
    const days = byUser.get(s.user_id) ?? new Map<string, DayTotal>();
    byUser.set(s.user_id, days);
    const t = days.get(inLocal.date) ?? { minutes: 0, firstIn: null, lastOut: null, open: false, stale: false, shifts: [] };
    t.minutes += minutes;
    t.firstIn = t.firstIn ?? inLocal.time;
    t.lastOut = s.clock_out_at ? zoned(s.clock_out_at, rules.timezone).time : null;
    t.open = t.open || !s.clock_out_at;
    t.stale = t.stale || stale;
    t.shifts.push(s);
    days.set(inLocal.date, t);
  }
  return byUser;
}

/** Approved leave as a set of weekday dates per person, within [from, to]. */
export function leaveDays(leave: LeaveRequest[], from: string, to: string) {
  const byUser = new Map<string, Map<string, LeaveRequest>>();
  for (const r of leave) {
    if (r.status !== "approved") continue;
    const start = r.start_date > from ? r.start_date : from;
    const end = r.end_date < to ? r.end_date : to;
    if (end < start) continue;
    const days = byUser.get(r.user_id) ?? new Map<string, LeaveRequest>();
    for (const d of daysBetween(start, end)) if (isoDow(d) < 6) days.set(d, r);
    byUser.set(r.user_id, days);
  }
  return byUser;
}

export interface PayrollRow {
  userId: string;
  name: string;
  email: string;
  regularMinutes: number;
  overtimeMinutes: number;
  leaveDays: number;
  lateArrivals: number;
  shiftCount: number;
  openShifts: number;
}

/** Payroll counts finished shifts only: a shift still open (in progress,
 *  or forgotten) is reported as unfinished until it ends or an admin
 *  corrects it. Overtime is counted per day, past `overtime_after_hours`.
 *  Late means the day's first clock-in is after `late_after`. */
export function payroll(
  people: { user_id: string; full_name: string | null; email: string }[],
  shifts: Shift[],
  leave: LeaveRequest[],
  rules: AttendanceSettings,
  from: string,
  to: string,
  now = Date.now(),
): PayrollRow[] {
  const totals = dailyTotals(
    shifts.filter((s) => s.clock_out_at),
    rules,
    now,
  );
  // Lateness counts every day someone arrived, finished or not.
  const arrivals = dailyTotals(shifts, rules, now);
  const unfinished = new Map<string, number>();
  for (const s of shifts) {
    if (s.clock_out_at) continue;
    const d = zoned(s.clock_in_at, rules.timezone).date;
    if (d >= from && d <= to) unfinished.set(s.user_id, (unfinished.get(s.user_id) ?? 0) + 1);
  }
  const away = leaveDays(leave, from, to);
  const limit = rules.overtime_after_hours * 60;
  const late = rules.late_after.slice(0, 5);
  return people
    .map((p) => {
      const days = totals.get(p.user_id) ?? new Map<string, DayTotal>();
      let regular = 0;
      let overtime = 0;
      let lateCount = 0;
      let shiftCount = 0;
      const open = unfinished.get(p.user_id) ?? 0;
      for (const [day, t] of days) {
        if (day < from || day > to) continue;
        regular += Math.min(t.minutes, limit);
        overtime += Math.max(0, t.minutes - limit);
        shiftCount += t.shifts.length;
      }
      for (const [day, t] of arrivals.get(p.user_id) ?? []) {
        if (day >= from && day <= to && t.firstIn && t.firstIn > late) lateCount++;
      }
      return {
        userId: p.user_id,
        name: p.full_name?.trim() || p.email,
        email: p.email,
        regularMinutes: regular,
        overtimeMinutes: overtime,
        leaveDays: away.get(p.user_id)?.size ?? 0,
        lateArrivals: lateCount,
        shiftCount,
        openShifts: open,
      };
    })
    .filter((r) => r.shiftCount > 0 || r.leaveDays > 0 || r.openShifts > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------
// CSV
// ---------------------------------------------------------------

/** Quotes every field, and defuses values a spreadsheet would run as a
 *  formula (a name starting with "=" stays text). */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(header: string[], rows: (string | number)[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const PAYROLL_HEADER = [
  "employee",
  "email",
  "regular_hours",
  "overtime_hours",
  "leave_days",
  "total_hours",
  "late_arrivals",
];

export function payrollCsvRows(rows: PayrollRow[]): (string | number)[][] {
  return rows.map((r) => [
    r.name,
    r.email,
    fmtHours(r.regularMinutes),
    fmtHours(r.overtimeMinutes),
    r.leaveDays,
    fmtHours(r.regularMinutes + r.overtimeMinutes),
    r.lateArrivals,
  ]);
}
