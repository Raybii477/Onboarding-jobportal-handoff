import { useCallback, useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { DEFAULT_TZ, fmtRange, leaveDays, loadSettings, today } from "../../lib/attendance";
import { displayName, errorMessage, plural, when } from "../../lib/format";
import { LEAVE_LABEL, type LeaveBalance, type LeaveRequest } from "../../lib/types";
import { Avatar, Banner, EmptyState, ErrorState, Modal, SkeletonRows } from "../../components/ui";
import { LeaveStatusBadge } from "../attendance/LeavePage";
import { AlertIcon, CalendarIcon, CheckIcon, ExternalIcon, PaperclipIcon } from "../../components/icons";

type Filter = "pending" | "all";

export default function LeaveRequestsPage() {
  const { session } = useAuth();
  const me = session?.user.id;
  const [tz, setTz] = useState(DEFAULT_TZ);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [balances, setBalances] = useState<Record<string, LeaveBalance[]>>({});
  const [filter, setFilter] = useState<Filter>("pending");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [declining, setDeclining] = useState<LeaveRequest | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const rules = await loadSettings();
      const { data, error: e } = await supabase
        .from("leave_requests")
        .select("*, profiles!leave_requests_user_id_fkey(full_name, email)")
        .neq("status", "cancelled")
        .order("created_at", { ascending: false })
        .limit(200);
      if (e) throw e;
      const list = (data ?? []) as LeaveRequest[];
      setTz(rules.timezone);
      setRequests(list);
      // What each person with a pending request has left.
      const ids = [...new Set(list.filter((r) => r.status === "pending").map((r) => r.user_id))];
      const pairs = await Promise.all(
        ids.map(async (id) => {
          const b = await supabase.rpc("leave_balances", { p_user: id });
          return [id, (b.data ?? []) as LeaveBalance[]] as const;
        }),
      );
      setBalances(Object.fromEntries(pairs));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function openCertificate(r: LeaveRequest) {
    if (!r.certificate_path) return;
    // Open the tab first: browsers block window.open after an await.
    const tab = window.open("", "_blank");
    const { data, error: e } = await supabase.storage
      .from("leave-certificates")
      .createSignedUrl(r.certificate_path, 300);
    if (e || !data) {
      tab?.close();
      setNotice({ tone: "danger", text: `Couldn't open the certificate: ${errorMessage(e)}` });
      return;
    }
    if (tab) tab.location.href = data.signedUrl;
  }

  async function decide(r: LeaveRequest, approve: boolean, note?: string) {
    setBusy(r.id);
    setNotice(null);
    const { error: e } = await supabase.rpc("decide_leave", {
      p_request: r.id,
      p_approve: approve,
      p_note: note ?? null,
    });
    setBusy(null);
    const who = displayName(r.profiles);
    if (e) {
      setNotice({ tone: "danger", text: errorMessage(e) });
    } else {
      setNotice({
        tone: "success",
        text: `${approve ? "Approved" : "Declined"} ${who}'s ${LEAVE_LABEL[r.type].toLowerCase()} for ${fmtRange(r.start_date, r.end_date)}. They've been emailed.`,
      });
    }
    setDeclining(null);
    await load();
  }

  const day = today(tz);
  const pending = requests.filter((r) => r.status === "pending");
  const awayToday = leaveDays(requests, day, day).size;
  const sickNotes = pending.filter((r) => r.type === "sick" && r.certificate_path).length;
  const shown = filter === "pending" ? pending : requests;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Leave &amp; sick notes</h1>
          <p>Review requests, and open any sick certificate that was uploaded.</p>
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <ErrorState title="Couldn't load leave requests" message={error} onRetry={() => void load()} />
      ) : (
        <>
          <div className="kpis">
            <div className="card kpi">
              <span className="label">Awaiting decision</span>
              <span className={`value${pending.length ? " tone-text-warning" : ""}`}>{pending.length}</span>
            </div>
            <div className="card kpi">
              <span className="label">Away today</span>
              <span className="value tone-text-violet">{awayToday}</span>
            </div>
            <div className="card kpi">
              <span className="label">Sick notes to check</span>
              <span className="value">{sickNotes}</span>
            </div>
          </div>

          {notice && (
            <Banner tone={notice.tone} icon={notice.tone === "success" ? <CheckIcon /> : <AlertIcon />}>
              {notice.text}
            </Banner>
          )}

          <section className="card" aria-labelledby="req-h">
            <div className="panel-head">
              <h2 id="req-h">Requests</h2>
              <div className="segmented" role="tablist" aria-label="Show">
                <button className="seg" role="tab" aria-selected={filter === "pending"} onClick={() => setFilter("pending")}>
                  Pending {pending.length > 0 && `(${pending.length})`}
                </button>
                <button className="seg" role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>
                  All
                </button>
              </div>
            </div>
            {shown.length === 0 ? (
              <EmptyState compact icon={<CalendarIcon />} title={filter === "pending" ? "All caught up" : "No requests yet"}>
                {filter === "pending" ? "New leave requests appear here, and in your notifications." : "Requests appear here once employees send them."}
              </EmptyState>
            ) : (
              <ul className="list-reset leave-admin-list">
                {shown.map((r) => {
                  const who = displayName(r.profiles);
                  const bal = balances[r.user_id]?.find((b) => b.type === r.type);
                  return (
                    <li key={r.id}>
                      <Avatar name={who} />
                      <div className="grow">
                        <div className="row-wrap" style={{ gap: 6 }}>
                          <strong>{who}</strong>
                          <span className="muted">
                            {LEAVE_LABEL[r.type]} · {fmtRange(r.start_date, r.end_date)} ({plural(r.days, "day")})
                          </span>
                        </div>
                        {r.note && <p className="small">“{r.note}”</p>}
                        <p className="muted small">
                          Requested {when(r.created_at)}
                          {r.status === "pending" && bal ? ` · ${bal.remaining} ${LEAVE_LABEL[r.type].toLowerCase()} days left before this` : ""}
                          {r.decision_note ? ` · “${r.decision_note}”` : ""}
                        </p>
                        {r.certificate_path ? (
                          <button className="link small cert-link" onClick={() => void openCertificate(r)}>
                            <PaperclipIcon /> Sick certificate{r.certificate_name ? `: ${r.certificate_name}` : ""} <ExternalIcon />
                          </button>
                        ) : r.type === "sick" ? (
                          <span className="muted small">No certificate attached</span>
                        ) : null}
                      </div>
                      <div className="leave-actions">
                        {r.status === "pending" ? (
                          r.user_id === me ? (
                            <span className="muted small">Your own request: another reviewer decides it.</span>
                          ) : (
                            <>
                              <button className="sm" disabled={busy === r.id} onClick={() => void decide(r, true)}>
                                <CheckIcon /> Approve
                              </button>
                              <button className="sm danger-outline" disabled={busy === r.id} onClick={() => setDeclining(r)}>
                                Decline
                              </button>
                            </>
                          )
                        ) : (
                          <LeaveStatusBadge status={r.status} />
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {declining && (
        <DeclineDialog
          request={declining}
          onClose={() => setDeclining(null)}
          onConfirm={(note) => void decide(declining, false, note)}
        />
      )}
    </div>
  );
}

function DeclineDialog({
  request,
  onClose,
  onConfirm,
}: {
  request: LeaveRequest;
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <Modal onClose={onClose} label="Decline leave">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(note.trim());
        }}
      >
        <h2>Decline {displayName(request.profiles)}'s request?</h2>
        <p className="muted">
          {LEAVE_LABEL[request.type]} · {fmtRange(request.start_date, request.end_date)}. They're emailed with your reason.
        </p>
        <div className="field">
          <label htmlFor="decline-why">Reason</label>
          <textarea
            id="decline-why"
            rows={3}
            maxLength={1000}
            required
            autoFocus
            placeholder="For example: two of the team are already away that week"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="danger" disabled={!note.trim()}>
            Decline request
          </button>
        </div>
      </form>
    </Modal>
  );
}
