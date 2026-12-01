import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import {
  type ClockResult,
  DEFAULT_SETTINGS,
  fmtClock,
  fmtDistance,
  fmtLongDay,
  fmtMinutes,
  fmtShortDay,
  loadSettings,
  loadSites,
  nearestSite,
  today,
  usePosition,
  zoned,
} from "../../lib/attendance";
import { errorMessage } from "../../lib/format";
import type { AttendanceSettings, Shift, WorkSite } from "../../lib/types";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "../../components/ui";
import { AlertIcon, CheckIcon, ChevronRightIcon, ClockIcon, PinIcon, QrIcon } from "../../components/icons";

export default function ClockPage() {
  const { session, isInternal } = useAuth();
  const uid = session?.user.id;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const code = params.get("code")?.replace(/\D/g, "").slice(0, 6) || null;
  const codeSite = params.get("site");

  const [rules, setRules] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const geo = usePosition(isInternal);

  const load = useCallback(async () => {
    if (!uid) return;
    setLoadError(null);
    try {
      const [r, s, sh] = await Promise.all([
        loadSettings(),
        loadSites(),
        supabase
          .from("shifts")
          .select("*, work_sites(name)")
          .eq("user_id", uid)
          .order("clock_in_at", { ascending: false })
          .limit(6),
      ]);
      if (sh.error) throw sh.error;
      setRules(r);
      setSites(s);
      setShifts((sh.data ?? []) as Shift[]);
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = shifts.find((s) => !s.clock_out_at) ?? null;
  const recent = shifts.filter((s) => s.clock_out_at).slice(0, 3);

  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);

  const tz = rules.timezone;
  const codeSiteName = codeSite ? sites.find((s) => s.id === codeSite)?.name : null;

  // Where am I relative to the nearest site (or the site the code names)?
  const where = useMemo(() => {
    if (geo.status !== "ok") return null;
    const target = codeSite ? sites.find((s) => s.id === codeSite && s.active) : null;
    if (target) {
      const near = nearestSite([target], geo.latitude, geo.longitude);
      return near;
    }
    return nearestSite(sites, geo.latitude, geo.longitude);
  }, [geo, sites, codeSite]);

  const inRange = !!where && where.distance <= where.site.radius_m;
  const poorGps = geo.status === "ok" && geo.accuracy > rules.max_accuracy_m;
  const needsCode = rules.require_qr && !code;

  async function act() {
    setBusy(true);
    setResult(null);
    const pos = geo.status === "ok" ? geo : null;
    try {
      const { data, error } = open
        ? await supabase.rpc("clock_out", {
            p_latitude: pos?.latitude ?? null,
            p_longitude: pos?.longitude ?? null,
            p_accuracy_m: pos?.accuracy ?? null,
            p_code: code,
          })
        : await supabase.rpc("clock_in", {
            p_latitude: pos?.latitude ?? null,
            p_longitude: pos?.longitude ?? null,
            p_accuracy_m: pos?.accuracy ?? null,
            p_code: code,
            p_site: code ? codeSite : null,
          });
      if (error) throw error;
      const r = data as ClockResult;
      // Refresh first, so the card and the message change together.
      if (r.ok) await load();
      if (!r.ok) {
        setResult({ tone: r.reason === "poor_gps" ? "warning" : "danger", text: r.message ?? "That didn't work." });
      } else if (open) {
        const mins = (new Date(r.clock_out_at!).getTime() - new Date(r.clock_in_at!).getTime()) / 60000;
        setResult({
          tone: "success",
          text: `Clocked out at ${zoned(r.clock_out_at!, tz).time}. That shift: ${mins < 1 ? "under a minute" : fmtMinutes(mins)}.`,
        });
      } else {
        setResult({
          tone: "success",
          text: `Clocked in at ${r.site_name} at ${zoned(r.clock_in_at!, tz).time}.`,
        });
      }
      if (r.ok && code) navigate("/clock", { replace: true });
    } catch (e) {
      setResult({ tone: "danger", text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!isInternal)
    return (
      <div className="container page">
        <EmptyState icon={<ClockIcon />} title="Attendance is for employees">
          Sign in with your work account to clock in, see your timesheet and request leave.
        </EmptyState>
      </div>
    );

  if (loading)
    return (
      <div className="container page attendance">
        <SkeletonRows rows={3} />
      </div>
    );

  if (loadError)
    return (
      <div className="container page attendance">
        <ErrorState title="Couldn't load your attendance" message={loadError} onRetry={() => void load()} />
      </div>
    );

  // ---- the location line under the clock
  let geoLine: { tone: string; text: string };
  if (sites.filter((s) => s.active).length === 0) {
    geoLine = { tone: "warning", text: "No work location is set up yet. Ask an admin to add one under Settings." };
  } else if (geo.status === "locating") {
    geoLine = { tone: "muted", text: "Finding your location…" };
  } else if (geo.status === "denied") {
    geoLine = {
      tone: "danger",
      text: "Location is off for this site. Allow location access in your browser settings to clock in.",
    };
  } else if (geo.status === "unsupported") {
    geoLine = { tone: "danger", text: "This browser can't share a location, so it can't clock in." };
  } else if (geo.status === "error") {
    geoLine = { tone: "warning", text: `${geo.message} Try again outside or near a window.` };
  } else if (!where) {
    geoLine = { tone: "warning", text: "That work location is no longer active." };
  } else if (open || inRange) {
    geoLine = {
      tone: poorGps ? "warning" : inRange ? "success" : "warning",
      text: `${inRange ? "At" : "Away from"} ${where.site.name} · ${fmtDistance(where.distance)} away · GPS accuracy ${Math.round(geo.accuracy)} m`,
    };
  } else {
    geoLine = {
      tone: "danger",
      text: `${fmtDistance(where.distance)} from ${where.site.name}. You must be within ${where.site.radius_m} m.`,
    };
  }

  const canClockIn = geo.status === "ok" && inRange && !needsCode;
  const sinceLocal = open ? zoned(open.clock_in_at, tz) : null;
  const elapsed = open ? now - new Date(open.clock_in_at).getTime() : 0;

  let hint: string;
  if (open) hint = "Your location is checked again when you clock out.";
  else if (needsCode) hint = "Scan the QR code at the entrance to clock in.";
  else if (geo.status === "ok" && where && !inRange) hint = `Move closer to ${where.site.name} to clock in.`;
  else if (poorGps) hint = `Your GPS accuracy needs to be ${rules.max_accuracy_m} m or better. Step outside if it's poor.`;
  else hint = "Your location is checked only when you clock in or out.";

  return (
    <div className="container page attendance">
      <section className={`card clock-card${open ? " on" : ""}`} aria-labelledby="clock-h">
        <p className="eyebrow">{fmtLongDay(today(tz))}</p>
        <h1 id="clock-h" className="clock-status">
          <span className={`status-dot${open ? " live" : ""}`} aria-hidden="true" />
          {open ? `On shift since ${sinceLocal!.time}` : "Not clocked in"}
        </h1>
        <div className="clock-timer" role="timer" aria-label={open ? `Time on shift ${fmtClock(elapsed)}` : "Not on shift"}>
          {fmtClock(elapsed)}
        </div>
        <p className={`geo-line tone-text-${geoLine.tone}`}>
          <PinIcon />
          <span>{geoLine.text}</span>
        </p>

        {code && (
          <Banner tone="info" icon={<QrIcon />}>
            Code {code} from {codeSiteName ?? "the kiosk"} is ready. It expires within a minute.
          </Banner>
        )}

        {open ? (
          <button className="lg block danger" onClick={() => void act()} disabled={busy}>
            {busy ? "Clocking out…" : "Clock out"}
          </button>
        ) : needsCode ? (
          <Link to="/clock/scan" className="btn lg block">
            <QrIcon /> Scan code to clock in
          </Link>
        ) : (
          <button className="lg block" onClick={() => void act()} disabled={busy || !canClockIn}>
            {busy ? "Clocking in…" : "Clock in"}
          </button>
        )}
        <p className="muted small center">{hint}</p>
        {!open && !needsCode && (
          <Link to="/clock/scan" className="btn ghost sm scan-link">
            <QrIcon /> Clock in with the QR code instead
          </Link>
        )}
      </section>

      {result && (
        <div className="clock-result" aria-live="polite">
          <Banner tone={result.tone} icon={result.tone === "success" ? <CheckIcon /> : <AlertIcon />}>
            {result.text}
          </Banner>
        </div>
      )}

      <section className="card shift-list-card" aria-labelledby="recent-h">
        <div className="panel-head">
          <h2 id="recent-h">Recent shifts</h2>
          <Link to="/timesheet">View timesheet</Link>
        </div>
        {recent.length === 0 ? (
          <p className="muted small" style={{ padding: "4px 20px 20px" }}>
            Your finished shifts will show here.
          </p>
        ) : (
          <ul className="list-reset shift-list">
            {recent.map((s) => {
              const a = zoned(s.clock_in_at, tz);
              const b = zoned(s.clock_out_at!, tz);
              const mins = (new Date(s.clock_out_at!).getTime() - new Date(s.clock_in_at).getTime()) / 60000;
              return (
                <li key={s.id}>
                  <Link to={`/timesheet?week=${a.date}`} className="shift-row">
                    <span className="grow">
                      <strong>{fmtShortDay(a.date)}</strong>
                      <span className="muted small">
                        {a.time} – {b.time}
                        {s.work_sites?.name ? ` · ${s.work_sites.name}` : ""}
                      </span>
                    </span>
                    <span className="mono">{fmtMinutes(mins)}</span>
                    <ChevronRightIcon className="chev" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
