import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import {
  DEFAULT_SETTINGS,
  PAYROLL_HEADER,
  addDays,
  dailyTotals,
  daysBetween,
  downloadCsv,
  fmtDayMonth,
  fmtDow,
  fmtHours,
  fmtLongDay,
  fmtMinutes,
  fmtRange,
  isoDow,
  leaveDays,
  loadSettings,
  mondayOf,
  payroll,
  payrollCsvRows,
  toCsv,
  today,
  zoned,
  zonedToUtc,
} from "../../lib/attendance";
import { displayName, errorMessage, plural } from "../../lib/format";
import type { AttendanceSettings, LeaveRequest, Profile, Shift, ShiftFlag } from "../../lib/types";
import { Avatar, Badge, Banner, EmptyState, ErrorState, Modal, SkeletonRows } from "../../components/ui";
import {
  AlertIcon,
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  DownloadIcon,
  QrIcon,
  RefreshIcon,
} from "../../components/icons";

type Person = Pick<Profile, "user_id" | "full_name" | "email" | "role">;

const FLAG_LABEL: Record<ShiftFlag["kind"], string> = {
  long_shift: "Long shift",
  poor_gps: "Poor GPS",
  left_site: "Left site",
  no_location: "No location",
};

export default function AttendancePage() {
  const { isAdmin } = useAuth();
  const [rules, setRules] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [people, setPeople] = useState<Person[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [flags, setFlags] = useState<ShiftFlag[]>([]);
  const [leave, setLeave] = useState<LeaveRequest[]>([]);
  const [siteCount, setSiteCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fixing, setFixing] = useState<ShiftFlag | null>(null);
  const [now, setNow] = useState(Date.now());
  const [week, setWeek] = useState<string | null>(null);

  const tz = rules.timezone;
  const day = today(tz);
  const monday = week ?? mondayOf(day);
  const friday = addDays(monday, 4);
  const sunday = addDays(monday, 6);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await loadSettings();
      const t = today(r.timezone);
      const mon = week ?? mondayOf(t);
      // Roster: anyone who clocked in during the past two weeks.
      const since = mon < addDays(t, -14) ? mon : addDays(t, -14);
      const from = zonedToUtc(since, "00:00", r.timezone).toISOString();
      const to = zonedToUtc(addDays(mon, 7), "00:00", r.timezone).toISOString();

      await supabase.rpc("refresh_shift_flags");
      const [pp, sh, open, fl, lv, st] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name, email, role").in("role", ["employee", "reviewer", "admin"]),
        supabase.from("shifts").select("*, work_sites(name)").gte("clock_in_at", from).lt("clock_in_at", to),
        supabase.from("shifts").select("*, work_sites(name)").is("clock_out_at", null),
        supabase
          .from("shift_flags")
          .select("*, shifts(*, work_sites(name), profiles(full_name, email))")
          .is("resolved_at", null)
          .order("created_at", { ascending: false }),
        supabase
          .from("leave_requests")
          .select("*")
          .eq("status", "approved")
          .lte("start_date", addDays(mon, 6) > t ? addDays(mon, 6) : t)
          .gte("end_date", mon < t ? mon : t),
        supabase.from("work_sites").select("id", { count: "exact", head: true }).eq("active", true),
      ]);
      for (const res of [pp, sh, open, fl, lv, st]) if (res.error) throw res.error;
      const byId = new Map<string, Shift>();
      for (const s of [...(sh.data ?? []), ...(open.data ?? [])] as Shift[]) byId.set(s.id, s);
      setRules(r);
      setPeople((pp.data ?? []) as Person[]);
      setShifts([...byId.values()]);
      setFlags((fl.data ?? []) as ShiftFlag[]);
      setLeave((lv.data ?? []) as LeaveRequest[]);
      setSiteCount(st.count ?? 0);
      setNow(Date.now());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [week]);

  useEffect(() => {
    void load();
  }, [load]);

  // Durations tick; data refreshes every minute.
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    const reload = setInterval(() => void load(), 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(reload);
    };
  }, [load]);

  const nameOf = useMemo(() => {
    const m = new Map(people.map((p) => [p.user_id, displayName(p)]));
    return (id: string) => m.get(id) ?? "Former employee";
  }, [people]);

  const limitMs = rules.long_shift_hours * 3600_000;
  const onShift = shifts
    .filter((s) => !s.clock_out_at && now - new Date(s.clock_in_at).getTime() <= limitMs)
    .sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));

  const awayToday = leaveDays(leave, day, day);
  const totals = dailyTotals(shifts, rules, now);
  const twoWeeksAgo = addDays(day, -14);
  const roster = new Set(
    shifts.filter((s) => zoned(s.clock_in_at, tz).date >= twoWeeksAgo).map((s) => s.user_id),
  );
  const inToday = new Set([...totals].filter(([, d]) => d.has(day)).map(([u]) => u));
  const notInYet = [...roster].filter((u) => !inToday.has(u) && !awayToday.has(u));

  const weekDays = daysBetween(monday, sunday).filter(
    (d) => isoDow(d) < 6 || [...totals.values()].some((m) => m.has(d)),
  );
  const awayWeek = leaveDays(leave, monday, sunday);
  const sheetPeople = people
    .filter((p) => totals.get(p.user_id)?.size || awayWeek.has(p.user_id))
    .filter((p) =>
      weekDays.some((d) => totals.get(p.user_id)?.has(d) || awayWeek.get(p.user_id)?.has(d)),
    )
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));

  function exportWeek() {
    const rows = payroll(people, shifts, leave, rules, monday, sunday, now);
    const header = [...PAYROLL_HEADER, ...weekDays.map((d) => d)];
    const body = payrollCsvRows(rows).map((r, i) => {
      const days = totals.get(rows[i].userId);
      return [...r, ...weekDays.map((d) => (days?.get(d) ? (days.get(d)!.open ? "unfinished" : fmtHours(days.get(d)!.minutes)) : awayWeek.get(rows[i].userId)?.has(d) ? "leave" : ""))];
    });
    downloadCsv(`attendance_${monday}_to_${sunday}.csv`, toCsv(header, body));
  }

  async function dismiss(f: ShiftFlag) {
    const { error: e } = await supabase.rpc("dismiss_shift_flag", { p_flag: f.id });
    if (e) setNotice(errorMessage(e));
    else setNotice(`Dismissed the ${FLAG_LABEL[f.kind].toLowerCase()} flag for ${flagName(f)}.`);
    await load();
  }

  const flagName = (f: ShiftFlag) => displayName(f.shifts?.profiles) || "Employee";

  if (loading)
    return (
      <div>
        <div className="page-head">
          <div>
            <h1>Attendance</h1>
          </div>
        </div>
        <SkeletonRows rows={4} />
      </div>
    );

  if (error)
    return (
      <div>
        <div className="page-head">
          <div>
            <h1>Attendance</h1>
          </div>
        </div>
        <ErrorState title="Couldn't load attendance" message={error} onRetry={() => void load()} />
      </div>
    );

  return (
    <div className="attendance-admin">
      <div className="page-head">
        <div>
          <h1>Attendance</h1>
          <p>
            {fmtLongDay(day)} {day.slice(0, 4)} · times shown in {tz === "Africa/Johannesburg" ? "SAST" : tz}
          </p>
        </div>
        <div className="row-wrap">
          <Link to="/kiosk" className="btn secondary">
            <QrIcon /> QR kiosk
          </Link>
          <button className="secondary" onClick={exportWeek}>
            <DownloadIcon /> Export CSV for payroll
          </button>
        </div>
      </div>

      {siteCount === 0 && (
        <Banner tone="warning" icon={<AlertIcon />}>
          No work location is set up, so nobody can clock in yet.{" "}
          {isAdmin ? <Link to="/settings#sites">Add one in Settings</Link> : "Ask an admin to add one in Settings."}
        </Banner>
      )}
      {notice && (
        <Banner tone="info" icon={<CheckIcon />}>
          {notice}
        </Banner>
      )}

      <div className="kpis">
        <Kpi label="Clocked in now" value={onShift.length} tone="success" />
        <Kpi
          label="Not in yet"
          value={notInYet.length}
          hint="People who clocked in during the past two weeks but not today"
        />
        <Kpi label="On leave" value={awayToday.size} tone="violet" />
        <Kpi label="Flagged shifts" value={flags.length} tone={flags.length ? "warning" : undefined} />
      </div>

      <div className="attendance-grid">
        <section className="card" aria-labelledby="onshift-h">
          <div className="panel-head">
            <h2 id="onshift-h">On shift now</h2>
            <button className="icon-btn" aria-label="Refresh" onClick={() => void load()}>
              <RefreshIcon />
            </button>
          </div>
          {onShift.length === 0 ? (
            <EmptyState compact icon={<ClockIcon />} title="Nobody is clocked in">
              People appear here the moment they clock in.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Employee</th>
                    <th scope="col">Location</th>
                    <th scope="col">In</th>
                    <th scope="col">Duration</th>
                    <th scope="col">GPS</th>
                  </tr>
                </thead>
                <tbody>
                  {onShift.map((s) => {
                    const local = zoned(s.clock_in_at, tz);
                    return (
                      <tr key={s.id}>
                        <td>
                          <span className="row" style={{ gap: 10 }}>
                            <Avatar name={nameOf(s.user_id)} size="sm" />
                            <strong className="truncate">{nameOf(s.user_id)}</strong>
                          </span>
                        </td>
                        <td>
                          {s.work_sites?.name ?? "—"}
                          {s.in_method === "qr" && (
                            <span className="muted small"> · QR</span>
                          )}
                        </td>
                        <td className="mono">
                          {local.date === day ? local.time : `${fmtDayMonth(local.date)} ${local.time}`}
                        </td>
                        <td className="mono">{fmtMinutes((now - new Date(s.clock_in_at).getTime()) / 60000)}</td>
                        <td>
                          {s.in_accuracy_m != null ? (
                            <Badge tone={s.in_accuracy_m <= rules.max_accuracy_m / 2 ? "success" : "neutral"}>
                              ±{Math.round(s.in_accuracy_m)} m
                            </Badge>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="flags-h">
          <div className="panel-head">
            <h2 id="flags-h">Needs review</h2>
            {flags.length > 0 && <span className="muted small">{plural(flags.length, "shift")}</span>}
          </div>
          {flags.length === 0 ? (
            <EmptyState compact icon={<CheckIcon />} title="Nothing to review">
              Long shifts, poor GPS and clock-outs away from site show up here.
            </EmptyState>
          ) : (
            <ul className="list-reset flag-list">
              {flags.map((f) => {
                const s = f.shifts;
                const openFor =
                  f.kind === "long_shift" && s && !s.clock_out_at
                    ? `Open ${fmtMinutes((now - new Date(s.clock_in_at).getTime()) / 60000)}`
                    : FLAG_LABEL[f.kind];
                return (
                  <li key={f.id}>
                    <div className="row between" style={{ gap: 8 }}>
                      <strong className="truncate">{flagName(f)}</strong>
                      <Badge tone="warning" icon={<AlertIcon />}>
                        {openFor}
                      </Badge>
                    </div>
                    <p className="muted small">{f.note}</p>
                    <div className="row" style={{ gap: 8 }}>
                      {isAdmin && (
                        <button className="sm" onClick={() => setFixing(f)}>
                          Correct time
                        </button>
                      )}
                      <button className="sm secondary" onClick={() => void dismiss(f)}>
                        Dismiss
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted small flag-foot">Every correction is logged with who changed it and when.</p>
        </section>
      </div>

      <section className="card" aria-labelledby="sheet-h" style={{ marginTop: 24 }}>
        <div className="panel-head">
          <div>
            <h2 id="sheet-h">Weekly timesheet</h2>
            <span className="muted small">{fmtRange(monday, friday)} · hours worked</span>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button className="icon-btn" aria-label="Previous week" onClick={() => setWeek(addDays(monday, -7))}>
              <ArrowLeftIcon />
            </button>
            <button
              className="icon-btn"
              aria-label="Next week"
              disabled={addDays(monday, 7) > day}
              onClick={() => setWeek(addDays(monday, 7))}
            >
              <ChevronRightIcon />
            </button>
          </div>
        </div>
        {sheetPeople.length === 0 ? (
          <EmptyState compact icon={<ClockIcon />} title="No hours this week">
            Shifts appear here as people clock in.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="data-table numeric">
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  {weekDays.map((d) => (
                    <th scope="col" key={d}>
                      {fmtDow(d)} <span className="muted">{Number(d.slice(8))}</span>
                    </th>
                  ))}
                  <th scope="col">Total</th>
                </tr>
              </thead>
              <tbody>
                {sheetPeople.map((p) => {
                  const days = totals.get(p.user_id);
                  const away = awayWeek.get(p.user_id);
                  let sum = 0;
                  return (
                    <tr key={p.user_id}>
                      <th scope="row">{displayName(p)}</th>
                      {weekDays.map((d) => {
                        const t = days?.get(d);
                        if (t) sum += t.minutes;
                        return (
                          <td key={d} className={d === day ? "today" : undefined}>
                            {t ? (
                              t.stale ? (
                                <span className="tone-text-warning" title="Open too long: counted once corrected">
                                  open
                                </span>
                              ) : (
                                <>
                                  {fmtHours(t.minutes)}
                                  {t.open && <span className="muted">+</span>}
                                </>
                              )
                            ) : away?.has(d) ? (
                              <span className="tone-text-violet">Leave</span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        );
                      })}
                      <td>
                        <strong>{fmtHours(sum)}</strong>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {fixing && (
        <CorrectShift
          flag={fixing}
          tz={tz}
          name={flagName(fixing)}
          onClose={() => setFixing(null)}
          onSaved={(msg) => {
            setFixing(null);
            setNotice(msg);
            void load();
          }}
        />
      )}
    </div>
  );
}

function Kpi({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: number | string;
  tone?: "success" | "warning" | "violet";
  hint?: string;
}) {
  return (
    <div className="card kpi" title={hint}>
      <span className="label">{label}</span>
      <span className={`value${tone ? ` tone-text-${tone}` : ""}`}>{value}</span>
    </div>
  );
}

function CorrectShift({
  flag,
  tz,
  name,
  onClose,
  onSaved,
}: {
  flag: ShiftFlag;
  tz: string;
  name: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const s = flag.shifts!;
  const inLocal = zoned(s.clock_in_at, tz);
  const outLocal = s.clock_out_at ? zoned(s.clock_out_at, tz) : null;
  const [inDate, setInDate] = useState(inLocal.date);
  const [inTime, setInTime] = useState(inLocal.time);
  const [outDate, setOutDate] = useState(outLocal?.date ?? inLocal.date);
  const [outTime, setOutTime] = useState(outLocal?.time ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!outTime) return setErr("Enter the time they finished.");
    const newIn = zonedToUtc(inDate, inTime, tz);
    const newOut = zonedToUtc(outDate, outTime, tz);
    if (newOut <= newIn) return setErr("The end time must be after the start time.");
    setBusy(true);
    const { error } = await supabase.rpc("correct_shift", {
      p_shift: s.id,
      p_clock_in_at: newIn.toISOString(),
      p_clock_out_at: newOut.toISOString(),
      p_reason: reason,
    });
    setBusy(false);
    if (error) return setErr(errorMessage(error));
    onSaved(
      `Corrected ${name}'s shift to ${inTime} – ${outTime} (${fmtMinutes((newOut.getTime() - newIn.getTime()) / 60000)}).`,
    );
  }

  return (
    <Modal onClose={onClose} label="Correct shift time">
      <form onSubmit={save} className="stack">
        <div>
          <h2>Correct {name}'s shift</h2>
          <p className="muted small">{flag.note}</p>
        </div>
        <fieldset className="time-pair">
          <legend>Started</legend>
          <input type="date" aria-label="Start date" value={inDate} onChange={(e) => setInDate(e.target.value)} required />
          <input type="time" aria-label="Start time" value={inTime} onChange={(e) => setInTime(e.target.value)} required />
        </fieldset>
        <fieldset className="time-pair">
          <legend>Finished</legend>
          <input type="date" aria-label="End date" value={outDate} onChange={(e) => setOutDate(e.target.value)} required />
          <input type="time" aria-label="End time" value={outTime} onChange={(e) => setOutTime(e.target.value)} required />
        </fieldset>
        <div className="field">
          <label htmlFor="why">Reason</label>
          <textarea
            id="why"
            rows={2}
            maxLength={500}
            required
            placeholder="For example: forgot to clock out, confirmed with their manager"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <p className="muted small">The old and new times and your reason are kept. {name} can see the change.</p>
        {err && (
          <Banner tone="danger" icon={<AlertIcon />}>
            {err}
          </Banner>
        )}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !reason.trim()}>
            {busy ? "Saving…" : "Save correction"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
