import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { DEFAULT_SETTINGS, loadSettings, loadSites } from "../lib/attendance";
import { errorMessage, when } from "../lib/format";
import type { AttendanceSettings, WorkSite } from "../lib/types";
import { Banner, ErrorState } from "./ui";
import { AlertIcon, CheckIcon, CrosshairIcon, PinIcon, PlusIcon, QrIcon } from "./icons";

const NO_LIMIT = 1000;

function Switch({
  id,
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div className="rule-row">
      <span className="grow">
        <label htmlFor={id}>{label}</label>
        {hint && <span className="muted small">{hint}</span>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </div>
  );
}

/** Attendance rules (admins) and the flagged-shift email (all staff). */
export function AttendanceSettingsSection() {
  const { isAdmin, session } = useAuth();
  const uid = session?.user.id;
  const [rules, setRules] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [saved, setSaved] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  const [emailMe, setEmailMe] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const r = await loadSettings();
      setRules(r);
      setSaved(r);
      if (uid) {
        const { data } = await supabase.from("staff_preferences").select("email_flagged_shifts").eq("user_id", uid).maybeSingle();
        setEmailMe(!!data?.email_flagged_shifts);
      }
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, [uid]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof AttendanceSettings>(k: K, v: AttendanceSettings[K]) => setRules((r) => ({ ...r, [k]: v }));
  const dirty = JSON.stringify(rules) !== JSON.stringify(saved);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    const { error } = await supabase
      .from("attendance_settings")
      .update({
        max_accuracy_m: rules.max_accuracy_m,
        require_qr: rules.require_qr,
        long_shift_hours: rules.long_shift_hours,
        late_after: rules.late_after.slice(0, 5),
        overtime_after_hours: rules.overtime_after_hours,
        annual_days: rules.annual_days,
        sick_days: rules.sick_days,
        family_days: rules.family_days,
      })
      .eq("id", true);
    setBusy(false);
    if (error) setStatus({ tone: "danger", text: errorMessage(error) });
    else {
      setStatus({ tone: "success", text: "Saved. The new rules apply from the next clock-in." });
      await load();
    }
  }

  async function toggleEmail(v: boolean) {
    if (!uid) return;
    setEmailMe(v);
    const { error } = await supabase
      .from("staff_preferences")
      .upsert({ user_id: uid, email_flagged_shifts: v, updated_at: new Date().toISOString() });
    if (error) {
      setEmailMe(!v);
      setStatus({ tone: "danger", text: errorMessage(error) });
    }
  }

  if (loadError)
    return (
      <section className="card settings-section">
        <ErrorState title="Couldn't load attendance rules" message={loadError} onRetry={() => void load()} />
      </section>
    );

  const gpsOn = rules.max_accuracy_m < NO_LIMIT;

  return (
    <>
      {isAdmin && <WorkSites />}
      <section className="card settings-section" aria-labelledby="rules-h">
        <div>
          <h2 id="rules-h">Attendance rules</h2>
          <p className="muted">
            Checked on the server every time someone clocks in or out.
            {saved.updated_at && ` Last changed ${when(saved.updated_at)}.`}
          </p>
        </div>
        <form className="rules" onSubmit={save}>
          <fieldset disabled={!isAdmin} className="stack-sm">
            <div className="rule-row">
              <span className="grow">
                <label htmlFor="acc-on">Reject poor GPS accuracy</label>
                <span className="muted small">Block clock-ins when accuracy is worse than the limit</span>
              </span>
              {gpsOn && (
                <span className="unit-input">
                  <input
                    type="number"
                    aria-label="Accuracy limit in metres"
                    min={5}
                    max={999}
                    value={rules.max_accuracy_m}
                    onChange={(e) => set("max_accuracy_m", Number(e.target.value))}
                  />
                  <span>m</span>
                </span>
              )}
              <input
                id="acc-on"
                type="checkbox"
                role="switch"
                className="switch"
                checked={gpsOn}
                onChange={(e) => set("max_accuracy_m", e.target.checked ? 50 : NO_LIMIT)}
              />
            </div>
            <Switch
              id="qr"
              label="Require QR code at the entrance"
              hint="A second check that is harder to fake than GPS alone"
              checked={rules.require_qr}
              onChange={(v) => set("require_qr", v)}
            />
            <div className="rule-row">
              <span className="grow">
                <label htmlFor="long">Flag long shifts</label>
                <span className="muted small">Alert admins when a shift stays open too long</span>
              </span>
              <span className="unit-input">
                <input
                  id="long"
                  type="number"
                  min={4}
                  max={24}
                  value={rules.long_shift_hours}
                  onChange={(e) => set("long_shift_hours", Number(e.target.value))}
                />
                <span>h</span>
              </span>
            </div>
            <div className="rule-row">
              <span className="grow">
                <label htmlFor="late">Late after</label>
                <span className="muted small">A first clock-in after this time counts as a late arrival</span>
              </span>
              <input
                id="late"
                type="time"
                value={rules.late_after.slice(0, 5)}
                onChange={(e) => set("late_after", e.target.value)}
              />
            </div>
            <div className="rule-row">
              <span className="grow">
                <label htmlFor="ot">Overtime after</label>
                <span className="muted small">Hours a day; time beyond this is reported as overtime</span>
              </span>
              <span className="unit-input">
                <input
                  id="ot"
                  type="number"
                  min={1}
                  max={24}
                  step={0.5}
                  value={rules.overtime_after_hours}
                  onChange={(e) => set("overtime_after_hours", Number(e.target.value))}
                />
                <span>h</span>
              </span>
            </div>
            <div className="rule-row">
              <span className="grow">
                <span className="label-like">Leave per year</span>
                <span className="muted small">Working days each employee can take, per calendar year</span>
              </span>
              <span className="leave-days">
                {(
                  [
                    ["annual_days", "Annual"],
                    ["sick_days", "Sick"],
                    ["family_days", "Family"],
                  ] as const
                ).map(([k, l]) => (
                  <label key={k} className="unit-input stacked">
                    <span>{l}</span>
                    <input type="number" min={0} max={365} value={rules[k]} onChange={(e) => set(k, Number(e.target.value))} />
                  </label>
                ))}
              </span>
            </div>
          </fieldset>
          {isAdmin ? (
            <div className="row" style={{ justifyContent: "flex-end" }}>
              {dirty && (
                <button type="button" className="ghost" onClick={() => setRules(saved)}>
                  Discard
                </button>
              )}
              <button type="submit" disabled={!dirty || busy}>
                {busy ? "Saving…" : "Save rules"}
              </button>
            </div>
          ) : (
            <p className="muted small">Only admins can change these rules.</p>
          )}
        </form>
        <Switch
          id="email-flags"
          label="Email me about flagged shifts"
          hint="A daily summary at 07:00 when shifts need review"
          checked={emailMe}
          onChange={(v) => void toggleEmail(v)}
        />
        {status && (
          <Banner tone={status.tone} icon={status.tone === "success" ? <CheckIcon /> : <AlertIcon />}>
            {status.text}
          </Banner>
        )}
      </section>
    </>
  );
}

type Draft = { id?: string; name: string; latitude: string; longitude: string; radius_m: string };
const EMPTY: Draft = { name: "", latitude: "", longitude: "", radius_m: "100" };

function WorkSites() {
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState<string | null>(null);

  const load = useCallback(() => {
    loadSites().then(setSites, (e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  function here() {
    if (!("geolocation" in navigator)) return setError("This browser can't share a location.");
    setLocating("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setDraft((d) => ({
          ...(d ?? EMPTY),
          latitude: p.coords.latitude.toFixed(6),
          longitude: p.coords.longitude.toFixed(6),
        }));
        setLocating(`Used your location, accurate to ${Math.round(p.coords.accuracy)} m.`);
      },
      (e) => setLocating(e.code === e.PERMISSION_DENIED ? "Location access is off for this site." : e.message),
      { enableHighAccuracy: true, timeout: 20_000 },
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    const row = {
      name: draft.name.trim(),
      latitude: Number(draft.latitude),
      longitude: Number(draft.longitude),
      radius_m: Number(draft.radius_m),
    };
    if (!Number.isFinite(row.latitude) || !Number.isFinite(row.longitude) || draft.latitude === "" || draft.longitude === "")
      return setError("Enter the site's latitude and longitude, or use your current location while you're there.");
    const { error: err } = draft.id
      ? await supabase.from("work_sites").update(row).eq("id", draft.id)
      : await supabase.from("work_sites").insert(row);
    if (err) return setError(errorMessage(err));
    setDraft(null);
    setLocating(null);
    load();
  }

  async function setActive(s: WorkSite, active: boolean) {
    const { error: err } = await supabase.from("work_sites").update({ active }).eq("id", s.id);
    if (err) setError(errorMessage(err));
    load();
  }

  return (
    <section className="card settings-section" id="sites" aria-labelledby="sites-h">
      <div className="row between">
        <div>
          <h2 id="sites-h">Work locations</h2>
          <p className="muted">People can clock in within each location's radius.</p>
        </div>
        {!draft && (
          <button className="secondary sm" onClick={() => setDraft(EMPTY)}>
            <PlusIcon /> Add location
          </button>
        )}
      </div>

      {sites.length > 0 && (
        <ul className="list-reset site-list">
          {sites.map((s) => (
            <li key={s.id} className={s.active ? undefined : "inactive"}>
              <PinIcon />
              <span className="grow">
                <strong>{s.name}</strong>
                <span className="muted small">
                  Within {s.radius_m} m · {s.latitude.toFixed(5)}, {s.longitude.toFixed(5)}
                  {!s.active && " · paused"}
                </span>
              </span>
              <Link className="btn ghost sm" to={`/kiosk/${s.id}`}>
                <QrIcon /> Kiosk
              </Link>
              <button
                className="ghost sm"
                onClick={() =>
                  setDraft({
                    id: s.id,
                    name: s.name,
                    latitude: String(s.latitude),
                    longitude: String(s.longitude),
                    radius_m: String(s.radius_m),
                  })
                }
              >
                Edit
              </button>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                aria-label={`${s.name} accepts clock-ins`}
                checked={s.active}
                onChange={(e) => void setActive(s, e.target.checked)}
              />
            </li>
          ))}
        </ul>
      )}
      {sites.length === 0 && !draft && (
        <Banner tone="warning" icon={<AlertIcon />}>
          No work location yet, so nobody can clock in. Add your office, ideally while standing in it.
        </Banner>
      )}

      {draft && (
        <form className="site-form stack-sm" onSubmit={save}>
          <div className="row-wrap">
            <div className="field grow">
              <label htmlFor="site-name">Name</label>
              <input
                id="site-name"
                required
                maxLength={80}
                placeholder="Head Office"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="site-radius">Radius (m)</label>
              <input
                id="site-radius"
                type="number"
                min={10}
                max={5000}
                required
                value={draft.radius_m}
                onChange={(e) => setDraft({ ...draft, radius_m: e.target.value })}
              />
            </div>
          </div>
          <div className="row-wrap">
            <div className="field grow">
              <label htmlFor="site-lat">Latitude</label>
              <input
                id="site-lat"
                inputMode="decimal"
                placeholder="-26.107600"
                value={draft.latitude}
                onChange={(e) => setDraft({ ...draft, latitude: e.target.value })}
              />
            </div>
            <div className="field grow">
              <label htmlFor="site-lng">Longitude</label>
              <input
                id="site-lng"
                inputMode="decimal"
                placeholder="28.056700"
                value={draft.longitude}
                onChange={(e) => setDraft({ ...draft, longitude: e.target.value })}
              />
            </div>
          </div>
          <div className="row-wrap">
            <button type="button" className="secondary sm" onClick={here}>
              <CrosshairIcon /> Use my current location
            </button>
            {locating && <span className="muted small">{locating}</span>}
          </div>
          {error && (
            <Banner tone="danger" icon={<AlertIcon />}>
              {error}
            </Banner>
          )}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDraft(null);
                setError(null);
                setLocating(null);
              }}
            >
              Cancel
            </button>
            <button type="submit">{draft.id ? "Save location" : "Add location"}</button>
          </div>
        </form>
      )}
      {!draft && error && (
        <Banner tone="danger" icon={<AlertIcon />}>
          {error}
        </Banner>
      )}
    </section>
  );
}
