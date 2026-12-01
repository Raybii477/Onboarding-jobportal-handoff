import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import {
  DEFAULT_SETTINGS,
  addDays,
  dailyTotals,
  daysBetween,
  fmtDow,
  fmtMinutes,
  fmtRange,
  isoDow,
  leaveDays,
  loadSettings,
  mondayOf,
  today,
  zonedToUtc,
} from "../../lib/attendance";
import { errorMessage } from "../../lib/format";
import {
  LEAVE_LABEL,
  type AttendanceSettings,
  type LeaveRequest,
  type Shift,
  type ShiftCorrection,
  type ShiftFlag,
} from "../../lib/types";
import { Badge, ErrorState, SkeletonRows } from "../../components/ui";
import {
  AlertIcon,
  ArrowLeftIcon,
  CalendarIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  HistoryIcon,
  MinusIcon,
} from "../../components/icons";

type Tone = "success" | "warning" | "danger" | "info" | "violet" | "neutral";

// Status is never colour alone: each tag carries an icon and a word.
const TAG_ICON: Record<string, typeof CheckIcon> = {
  Verified: CheckIcon,
  "On shift": ClockIcon,
  "Needs review": AlertIcon,
  "Under review": AlertIcon,
  Corrected: HistoryIcon,
  Leave: CalendarIcon,
  Upcoming: CalendarIcon,
  Today: ClockIcon,
  "No shift": MinusIcon,
};

export default function TimesheetPage() {
  const { session } = useAuth();
  const uid = session?.user.id;
  const [params, setParams] = useSearchParams();
  const [rules, setRules] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [flags, setFlags] = useState<ShiftFlag[]>([]);
  const [fixes, setFixes] = useState<ShiftCorrection[]>([]);
  const [leave, setLeave] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const tz = rules.timezone;
  const now = today(tz);
  const monday = mondayOf(params.get("week") || now);
  const sunday = addDays(monday, 6);

  const load = useCallback(async () => {
    if (!uid) return;
    setLoading(true);
    setError(null);
    try {
      const r = await loadSettings();
      const from = zonedToUtc(monday, "00:00", r.timezone).toISOString();
      const to = zonedToUtc(addDays(monday, 7), "00:00", r.timezone).toISOString();
      const sh = await supabase
        .from("shifts")
        .select("*, work_sites(name)")
        .eq("user_id", uid)
        .gte("clock_in_at", from)
        .lt("clock_in_at", to)
        .order("clock_in_at");
      if (sh.error) throw sh.error;
      const list = (sh.data ?? []) as Shift[];
      const ids = list.map((s) => s.id);
      const [fl, fx, lv] = await Promise.all([
        ids.length
          ? supabase.from("shift_flags").select("*").in("shift_id", ids).is("resolved_at", null)
          : Promise.resolve({ data: [], error: null }),
        ids.length
          ? supabase.from("shift_corrections").select("*").in("shift_id", ids).order("created_at")
          : Promise.resolve({ data: [], error: null }),
        supabase
          .from("leave_requests")
          .select("*")
          .eq("user_id", uid)
          .eq("status", "approved")
          .lte("start_date", sunday)
          .gte("end_date", monday),
      ]);
      if (fl.error) throw fl.error;
      if (fx.error) throw fx.error;
      if (lv.error) throw lv.error;
      setRules(r);
      setShifts(list);
      setFlags((fl.data ?? []) as ShiftFlag[]);
      setFixes((fx.data ?? []) as ShiftCorrection[]);
      setLeave((lv.data ?? []) as LeaveRequest[]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [uid, monday, sunday]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = uid ? dailyTotals(shifts, rules).get(uid) : undefined;
  const away = uid ? leaveDays(leave, monday, sunday).get(uid) : undefined;
  const weekMinutes = [...(totals?.values() ?? [])].reduce((n, t) => n + t.minutes, 0);
  const goal = rules.overtime_after_hours * 60;

  const days = daysBetween(monday, sunday).filter((d) => isoDow(d) < 6 || totals?.has(d));

  function row(day: string) {
    const t = totals?.get(day);
    const l = away?.get(day);
    const ids = new Set(t?.shifts.map((s) => s.id));
    const flagged = flags.some((f) => ids.has(f.shift_id));
    const corrected = fixes.filter((c) => ids.has(c.shift_id));
    let tag: { label: string; tone: Tone };
    let range = "Not started";
    if (t) {
      range = `${t.firstIn} – ${t.open ? "now" : t.lastOut}`;
      if (t.stale) tag = { label: "Needs review", tone: "warning" };
      else if (t.open) tag = { label: "On shift", tone: "info" };
      else if (flagged) tag = { label: "Under review", tone: "warning" };
      else if (corrected.length) tag = { label: "Corrected", tone: "violet" };
      else tag = { label: "Verified", tone: "success" };
    } else if (l) {
      range = LEAVE_LABEL[l.type];
      tag = { label: "Leave", tone: "violet" };
    } else if (day > now) {
      tag = { label: "Upcoming", tone: "neutral" };
    } else if (day === now) {
      tag = { label: "Today", tone: "neutral" };
    } else {
      range = "No shift";
      tag = { label: "No shift", tone: "neutral" };
    }
    const mins = t?.minutes ?? 0;
    return { day, t, tag, range, mins, corrected };
  }

  const shiftWeek = (n: number) => setParams({ week: addDays(monday, n * 7) }, { replace: true });

  return (
    <div className="container page attendance">
      <div className="page-head">
        <div>
          <h1>Timesheet</h1>
          <p>Times shown in {tz === "Africa/Johannesburg" ? "SAST" : tz}.</p>
        </div>
      </div>

      <div className="week-nav card">
        <button className="icon-btn" aria-label="Previous week" onClick={() => shiftWeek(-1)}>
          <ArrowLeftIcon />
        </button>
        <strong aria-live="polite">{fmtRange(monday, sunday)}</strong>
        <button
          className="icon-btn"
          aria-label="Next week"
          onClick={() => shiftWeek(1)}
          disabled={addDays(monday, 7) > now}
        >
          <ChevronRightIcon />
        </button>
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : error ? (
        <ErrorState title="Couldn't load your timesheet" message={error} onRetry={() => void load()} />
      ) : (
        <>
          <div className="card week-total">
            <span className="muted">Hours this week</span>
            <strong>{fmtMinutes(weekMinutes)}</strong>
          </div>
          <ul className="list-reset card day-list">
            {days.map(row).map((r) => (
              <li key={r.day} className={r.day === now ? "today" : undefined}>
                <span className="day-date">
                  <span className="dow">{fmtDow(r.day)}</span>
                  <span className="n">{Number(r.day.slice(8))}</span>
                </span>
                <span className="grow day-main">
                  <span className="row between">
                    <span className="muted small">{r.range}</span>
                    <span className="mono">{r.t ? fmtMinutes(r.mins) : "—"}</span>
                  </span>
                  <span
                    className="day-bar"
                    role="presentation"
                    style={{ ["--pct" as string]: `${Math.min(100, (r.mins / goal) * 100)}%` }}
                  />
                  {r.corrected.map((c) => (
                    <span key={c.id} className="muted small correction">
                      <HistoryIcon /> Corrected by an admin: {c.reason}
                    </span>
                  ))}
                </span>
                <Badge tone={r.tag.tone} icon={(() => {
                  const Icon = TAG_ICON[r.tag.label] ?? CheckIcon;
                  return <Icon />;
                })()}>
                  {r.tag.label}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="muted small center" style={{ marginTop: 16 }}>
            Spotted a mistake? Ask your admin to correct it. Every change is logged.
          </p>
        </>
      )}
    </div>
  );
}
