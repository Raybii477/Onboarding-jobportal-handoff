import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import {
  DEFAULT_SETTINGS,
  PAYROLL_HEADER,
  addDays,
  dailyTotals,
  downloadCsv,
  fmtHours,
  fmtMinutes,
  fmtRange,
  isoDow,
  loadSettings,
  payroll,
  payrollCsvRows,
  toCsv,
  today,
  zonedToUtc,
} from "../../lib/attendance";
import { errorMessage, plural } from "../../lib/format";
import type { AttendanceSettings, LeaveRequest, Profile, Shift } from "../../lib/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/ui";
import { ChartIcon, DownloadIcon } from "../../components/icons";

type Preset = "pay" | "lastPay" | "month" | "lastMonth" | "custom";

const lastOfMonth = (d: string) => addDays(`${addDays(`${d.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);

/** Pay periods run 1–15 and 16–end of month. */
function rangeFor(p: Preset, t: string): [string, string] {
  const first = `${t.slice(0, 7)}-01`;
  const mid = `${t.slice(0, 7)}-15`;
  switch (p) {
    case "pay":
      return t <= mid ? [first, mid] : [addDays(mid, 1), lastOfMonth(t)];
    case "lastPay": {
      if (t > mid) return [first, mid];
      const prev = addDays(first, -1);
      return [`${prev.slice(0, 7)}-16`, prev];
    }
    case "month":
      return [first, lastOfMonth(t)];
    case "lastMonth": {
      const prev = addDays(first, -1);
      return [`${prev.slice(0, 7)}-01`, prev];
    }
    default:
      return [first, t];
  }
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export default function ReportsPage() {
  const [rules, setRules] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [people, setPeople] = useState<Pick<Profile, "user_id" | "full_name" | "email">[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [leave, setLeave] = useState<LeaveRequest[]>([]);
  const [preset, setPreset] = useState<Preset>("pay");
  const [custom, setCustom] = useState<[string, string] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const t = today(rules.timezone);
  const [from, to] = preset === "custom" && custom ? custom : rangeFor(preset, t);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await loadSettings();
      const tt = today(r.timezone);
      const [f, e] = preset === "custom" && custom ? custom : rangeFor(preset, tt);
      const [pp, sh, lv] = await Promise.all([
        supabase.from("profiles").select("user_id, full_name, email").in("role", ["employee", "reviewer", "admin"]),
        supabase
          .from("shifts")
          .select("*")
          .gte("clock_in_at", zonedToUtc(f, "00:00", r.timezone).toISOString())
          .lt("clock_in_at", zonedToUtc(addDays(e, 1), "00:00", r.timezone).toISOString()),
        supabase.from("leave_requests").select("*").eq("status", "approved").lte("start_date", e).gte("end_date", f),
      ]);
      for (const res of [pp, sh, lv]) if (res.error) throw res.error;
      setRules(r);
      setPeople(pp.data ?? []);
      setShifts((sh.data ?? []) as Shift[]);
      setLeave((lv.data ?? []) as LeaveRequest[]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [preset, custom]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => payroll(people, shifts, leave, rules, from, to), [people, shifts, leave, rules, from, to]);

  const totalMin = rows.reduce((n, r) => n + r.regularMinutes + r.overtimeMinutes, 0);
  const otMin = rows.reduce((n, r) => n + r.overtimeMinutes, 0);
  const otPeople = rows.filter((r) => r.overtimeMinutes > 0);
  const late = rows.reduce((n, r) => n + r.lateArrivals, 0);
  const shiftCount = rows.reduce((n, r) => n + r.shiftCount, 0);
  const lateAfter = rules.late_after.slice(0, 5);

  // Late arrivals by weekday: a person's first clock-in of the day.
  const lateByDay = useMemo(() => {
    const counts = [0, 0, 0, 0, 0];
    for (const days of dailyTotals(shifts, rules).values())
      for (const [d, tot] of days) {
        const dow = isoDow(d);
        if (d >= from && d <= to && dow < 6 && tot.firstIn && tot.firstIn > lateAfter) counts[dow - 1]++;
      }
    return counts;
  }, [shifts, rules, from, to, lateAfter]);

  const topOvertime = [...otPeople].sort((a, b) => b.overtimeMinutes - a.overtimeMinutes).slice(0, 5);
  const filename = `payroll_${from}_to_${to}.csv`;
  const csvRows = payrollCsvRows(rows);
  const csv = toCsv(PAYROLL_HEADER, csvRows);
  const preview = csv.split("\r\n").slice(0, 4).join("\n");

  return (
    <div className="reports">
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p>Payroll hours, overtime and late arrivals</p>
        </div>
        <div className="row-wrap report-controls">
          <label className="sr-only" htmlFor="period">
            Period
          </label>
          <select
            id="period"
            value={preset}
            onChange={(e) => {
              const p = e.target.value as Preset;
              if (p === "custom") setCustom([from, to]);
              setPreset(p);
            }}
          >
            <option value="pay">This pay period</option>
            <option value="lastPay">Last pay period</option>
            <option value="month">This month</option>
            <option value="lastMonth">Last month</option>
            <option value="custom">Custom dates</option>
          </select>
          {preset === "custom" && custom && (
            <>
              <input
                type="date"
                aria-label="From"
                value={custom[0]}
                max={custom[1]}
                onChange={(e) => e.target.value && setCustom([e.target.value, custom[1]])}
              />
              <input
                type="date"
                aria-label="To"
                value={custom[1]}
                min={custom[0]}
                onChange={(e) => e.target.value && setCustom([custom[0], e.target.value])}
              />
            </>
          )}
          <button onClick={() => downloadCsv(filename, csv)} disabled={loading || rows.length === 0}>
            <DownloadIcon /> Export CSV
          </button>
        </div>
      </div>
      <p className="muted small period-line">{fmtRange(from, to)}</p>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <ErrorState title="Couldn't build the report" message={error} onRetry={() => void load()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<ChartIcon />} title="No hours in this period">
          Pick another period, or check back once people have clocked in.
        </EmptyState>
      ) : (
        <>
          <div className="kpis">
            <Stat label="Total hours" value={fmtHours(totalMin)} sub={plural(rows.length, "employee")} />
            <Stat
              label="Overtime"
              value={fmtHours(otMin)}
              sub={`${plural(otPeople.length, "employee")} · after ${rules.overtime_after_hours} h a day`}
              tone={otMin ? "warning" : undefined}
            />
            <Stat label="Late arrivals" value={String(late)} sub={`after ${lateAfter}`} />
            <Stat label="Average shift" value={shiftCount ? fmtMinutes(totalMin / shiftCount) : "—"} sub="this period" />
          </div>

          <div className="reports-grid">
            <section className="card" aria-labelledby="payroll-h">
              <div className="panel-head">
                <h2 id="payroll-h">Payroll export</h2>
                <span className="muted small">hours, one decimal</span>
              </div>
              <div className="table-wrap">
                <table className="data-table numeric">
                  <thead>
                    <tr>
                      <th scope="col">Employee</th>
                      <th scope="col">Regular</th>
                      <th scope="col">Overtime</th>
                      <th scope="col">Leave days</th>
                      <th scope="col">Total hrs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.userId}>
                        <th scope="row">
                          {r.name}
                          {r.openShifts > 0 && (
                            <span className="small tone-text-warning row-note">{plural(r.openShifts, "unfinished shift")} not counted yet</span>
                          )}
                        </th>
                        <td>{fmtHours(r.regularMinutes)}</td>
                        <td>{fmtHours(r.overtimeMinutes)}</td>
                        <td>{r.leaveDays}</td>
                        <td>
                          <strong>{fmtHours(r.regularMinutes + r.overtimeMinutes)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="stack">
              <section className="card card-pad" aria-labelledby="late-h">
                <h2 id="late-h">Late arrivals by day</h2>
                <ColumnChart labels={WEEKDAYS} values={lateByDay} unit="late arrival" />
              </section>

              <section className="card card-pad" aria-labelledby="ot-h">
                <h2 id="ot-h">Overtime hours</h2>
                {topOvertime.length === 0 ? (
                  <p className="muted small">No overtime in this period.</p>
                ) : (
                  <ul className="list-reset hbars">
                    {topOvertime.map((r) => {
                      const pct = (r.overtimeMinutes / topOvertime[0].overtimeMinutes) * 100;
                      return (
                        <li key={r.userId} title={`${r.name}: ${fmtHours(r.overtimeMinutes)} overtime hours`}>
                          <span className="truncate">{r.name}</span>
                          <span className="hbar-track">
                            <span className="hbar" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="mono">{fmtHours(r.overtimeMinutes)}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          </div>

          <section className="card card-pad csv-preview" aria-labelledby="csv-h">
            <div className="row between">
              <div>
                <h2 id="csv-h" className="mono">
                  {filename}
                </h2>
                <span className="muted small">
                  Preview, {Math.min(3, rows.length)} of {plural(rows.length, "row")}
                </span>
              </div>
              <button className="secondary" onClick={() => downloadCsv(filename, csv)}>
                <DownloadIcon /> Download
              </button>
            </div>
            <pre>{preview}</pre>
          </section>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "warning" }) {
  return (
    <div className="card kpi">
      <span className="label">{label}</span>
      <span className={`value${tone ? ` tone-text-${tone}` : ""}`}>{value}</span>
      <span className="muted small">{sub}</span>
    </div>
  );
}

/** One series, one hue: bars rise from a shared baseline, rounded only at
 *  the data end, with the value printed above each bar. */
function ColumnChart({ labels, values, unit }: { labels: string[]; values: number[]; unit: string }) {
  const max = Math.max(1, ...values);
  return (
    <figure className="colchart">
      <div className="colchart-plot" role="list">
        {values.map((v, i) => (
          <div key={labels[i]} className="col" role="listitem" aria-label={`${labels[i]}: ${plural(v, unit)}`} title={`${labels[i]}: ${plural(v, unit)}`}>
            <span className="col-value">{v}</span>
            <span className={`col-bar${v === 0 ? " zero" : ""}`} style={{ height: `${(v / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="colchart-axis" aria-hidden="true">
        {labels.map((l) => (
          <span key={l}>{l}</span>
        ))}
      </div>
    </figure>
  );
}
