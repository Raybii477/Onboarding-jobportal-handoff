import { useCallback, useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { addDays, fmtRange, loadSettings, today, weekdaysBetween, DEFAULT_TZ } from "../../lib/attendance";
import { errorMessage, formatFileSize, plural, safeFileName } from "../../lib/format";
import { LEAVE_LABEL, type LeaveBalance, type LeaveRequest, type LeaveStatus, type LeaveType } from "../../lib/types";
import { Badge, Banner, EmptyState, ErrorState, SkeletonRows } from "../../components/ui";
import { AlertIcon, CalendarIcon, CheckIcon, ClockIcon, MinusIcon, PaperclipIcon, UploadIcon, XIcon } from "../../components/icons";

const TYPES: LeaveType[] = ["annual", "sick", "family"];
const MAX_FILE = 10 * 1024 * 1024;

export function LeaveStatusBadge({ status }: { status: LeaveStatus }) {
  switch (status) {
    case "approved":
      return (
        <Badge tone="success" icon={<CheckIcon />}>
          Approved
        </Badge>
      );
    case "declined":
      return (
        <Badge tone="danger" icon={<XIcon />}>
          Declined
        </Badge>
      );
    case "cancelled":
      return (
        <Badge tone="neutral" icon={<MinusIcon />}>
          Cancelled
        </Badge>
      );
    default:
      return (
        <Badge tone="warning" icon={<ClockIcon />}>
          Pending
        </Badge>
      );
  }
}

export default function LeavePage() {
  const { session, isInternal } = useAuth();
  const uid = session?.user.id;
  const [tz, setTz] = useState(DEFAULT_TZ);
  const [balances, setBalances] = useState<LeaveBalance[]>([]);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const start = addDays(today(tz), 1);
  const [type, setType] = useState<LeaveType>("annual");
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(start);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!uid) return;
    setLoadError(null);
    try {
      const [rules, b, r] = await Promise.all([
        loadSettings(),
        supabase.rpc("leave_balances"),
        supabase.from("leave_requests").select("*").eq("user_id", uid).order("start_date", { ascending: false }),
      ]);
      if (b.error) throw b.error;
      if (r.error) throw r.error;
      setTz(rules.timezone);
      setBalances((b.data ?? []) as LeaveBalance[]);
      setRequests((r.data ?? []) as LeaveRequest[]);
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void load();
  }, [load]);

  const days = weekdaysBetween(from, to);
  const balance = balances.find((b) => b.type === type);
  const left = balance ? balance.remaining - balance.pending : null;
  const certRequired = type === "sick" && days > 2;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!uid) return;
    setFormError(null);
    setDone(null);
    if (to < from) return setFormError("The last day can't be before the first day.");
    if (days === 0) return setFormError("Pick at least one weekday. Weekends are not counted as leave.");
    if (certRequired && !file) return setFormError("Sick leave of more than two days needs a medical certificate.");
    if (file && file.size > MAX_FILE) return setFormError("The certificate must be 10 MB or smaller.");
    setBusy(true);
    try {
      let path: string | null = null;
      if (file && type === "sick") {
        path = `${uid}/${Date.now()}-${safeFileName(file.name)}`;
        const up = await supabase.storage.from("leave-certificates").upload(path, file, { contentType: file.type });
        if (up.error) throw up.error;
      }
      const { error } = await supabase.from("leave_requests").insert({
        user_id: uid,
        type,
        start_date: from,
        end_date: to,
        note: note.trim() || null,
        certificate_path: path,
        certificate_name: path ? file!.name : null,
      });
      if (error) throw error;
      setDone(`${LEAVE_LABEL[type]} for ${fmtRange(from, to)} sent for approval.`);
      setNote("");
      setFile(null);
      await load();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    const { error } = await supabase.rpc("cancel_leave", { p_request: id });
    if (error) setFormError(errorMessage(error));
    await load();
  }

  if (!isInternal)
    return (
      <div className="container page">
        <EmptyState icon={<CalendarIcon />} title="Leave is for employees">
          Sign in with your work account to request leave.
        </EmptyState>
      </div>
    );

  return (
    <div className="container page leave-page">
      <div className="page-head">
        <div>
          <h1>Leave</h1>
          <p>Request time off and see what's left this year.</p>
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={3} />
      ) : loadError ? (
        <ErrorState title="Couldn't load your leave" message={loadError} onRetry={() => void load()} />
      ) : (
        <>
          <div className="kpis balances">
            {balances.map((b) => (
              <div className="card kpi" key={b.type}>
                <span className="label">{LEAVE_LABEL[b.type]}</span>
                <span className={`value${b.type === "annual" ? " accent" : ""}`}>
                  {b.remaining}
                  <small> {b.remaining === 1 ? "day" : "days"} left</small>
                </span>
                <span className="muted small">
                  {b.used} used of {b.entitled}
                  {b.pending ? ` · ${b.pending} waiting` : ""}
                </span>
              </div>
            ))}
          </div>

          <div className="leave-grid">
            <form className="card card-pad stack" onSubmit={submit} aria-labelledby="req-h">
              <h2 id="req-h">Request leave</h2>
              <div className="segmented" role="radiogroup" aria-label="Type of leave">
                {TYPES.map((t) => (
                  <button
                    type="button"
                    key={t}
                    role="radio"
                    aria-checked={type === t}
                    className="seg"
                    onClick={() => setType(t)}
                  >
                    {t === "annual" ? "Annual" : t === "sick" ? "Sick" : "Family"}
                  </button>
                ))}
              </div>
              <div className="row-wrap date-pair">
                <div className="field">
                  <label htmlFor="from">From</label>
                  <input
                    id="from"
                    type="date"
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value);
                      if (e.target.value > to) setTo(e.target.value);
                    }}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="to">To</label>
                  <input id="to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} required />
                </div>
              </div>
              <p className="muted small" aria-live="polite">
                {plural(days, "working day")}
                {left !== null ? ` · ${plural(Math.max(0, left), "day")} of ${LEAVE_LABEL[type].toLowerCase()} left` : ""}
                {left !== null && days > left ? ". That's more than you have left." : ""}
              </p>

              {type === "sick" && (
                <div className="field">
                  <span className="label-like">
                    Sick certificate {certRequired ? <strong>(required for more than two days)</strong> : "(optional)"}
                  </span>
                  {file ? (
                    <div className="picked-file">
                      <PaperclipIcon />
                      <span className="grow truncate">{file.name}</span>
                      <span className="muted small">{formatFileSize(file.size)}</span>
                      <button type="button" className="icon-btn" aria-label="Remove certificate" onClick={() => setFile(null)}>
                        <XIcon />
                      </button>
                    </div>
                  ) : (
                    <label className="dropzone compact">
                      <UploadIcon className="dz-icon" />
                      <span>
                        <strong>Upload certificate</strong> PDF or photo, up to 10 MB
                      </span>
                      <input
                        type="file"
                        accept="application/pdf,image/*"
                        capture="environment"
                        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                  )}
                </div>
              )}

              <div className="field">
                <label htmlFor="note">Note (optional)</label>
                <textarea id="note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>

              {formError && (
                <Banner tone="danger" icon={<AlertIcon />}>
                  {formError}
                </Banner>
              )}
              {done && (
                <Banner tone="success" icon={<CheckIcon />}>
                  {done}
                </Banner>
              )}
              <button type="submit" disabled={busy}>
                {busy ? "Sending…" : "Submit request"}
              </button>
            </form>

            <section className="card" aria-labelledby="mine-h">
              <div className="panel-head">
                <h2 id="mine-h">My requests</h2>
              </div>
              {requests.length === 0 ? (
                <p className="muted small" style={{ padding: "4px 20px 20px" }}>
                  Requests you send show here with their decision.
                </p>
              ) : (
                <ul className="list-reset leave-list">
                  {requests.map((r) => (
                    <li key={r.id}>
                      <span className="grow">
                        <strong>{LEAVE_LABEL[r.type]}</strong>
                        <span className="muted small">
                          {fmtRange(r.start_date, r.end_date)} · {plural(r.days, "day")}
                          {r.certificate_name ? " · certificate attached" : ""}
                        </span>
                        {r.decision_note && <span className="small decision-note">“{r.decision_note}”</span>}
                      </span>
                      <span className="stack-sm end">
                        <LeaveStatusBadge status={r.status} />
                        {r.status === "pending" && (
                          <button className="link small" onClick={() => void cancel(r.id)}>
                            Cancel
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
