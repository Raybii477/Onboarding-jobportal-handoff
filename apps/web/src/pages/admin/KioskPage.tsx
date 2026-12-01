import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { DEFAULT_TZ, loadSettings, loadSites, zoned } from "../../lib/attendance";
import { errorMessage } from "../../lib/format";
import type { WorkSite } from "../../lib/types";
import { BrandMark, EmptyState, ErrorState } from "../../components/ui";
import { ArrowLeftIcon, PinIcon, QrIcon } from "../../components/icons";

/* A tablet at the entrance, signed in as a reviewer or admin. The code
   is fetched from the server each 30-second window; the key never
   leaves the database. The QR is a link, so a phone's own camera app
   opens the clock page with the code already filled in. */

export default function KioskPage() {
  const { siteId } = useParams();
  return siteId ? <Kiosk siteId={siteId} /> : <SitePicker />;
}

function SitePicker() {
  const [sites, setSites] = useState<WorkSite[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadSites().then(
      (s) => setSites(s.filter((x) => x.active)),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  return (
    <div className="kiosk kiosk-picker">
      <div className="kiosk-inner">
        <Link to="/attendance" className="back-link">
          <ArrowLeftIcon /> Attendance
        </Link>
        <h1>Open a QR kiosk</h1>
        <p className="muted">Choose the entrance this screen stands at. Leave it open; the code refreshes itself.</p>
        {error ? (
          <ErrorState message={error} />
        ) : !sites ? null : sites.length === 0 ? (
          <EmptyState icon={<PinIcon />} title="No work locations yet" action={<Link to="/settings#sites" className="btn">Add one in Settings</Link>}>
            A kiosk belongs to a work location.
          </EmptyState>
        ) : (
          <ul className="list-reset stack-sm">
            {sites.map((s) => (
              <li key={s.id}>
                <Link to={`/kiosk/${s.id}`} className="card kiosk-site">
                  <QrIcon />
                  <span className="grow">
                    <strong>{s.name}</strong>
                    <span className="muted small"> · within {s.radius_m} m</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Kiosk({ siteId }: { siteId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [code, setCode] = useState<{ code: string; expires: number; site: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [tz, setTz] = useState(DEFAULT_TZ);
  const [offline, setOffline] = useState(false);

  const fetchCode = useCallback(async () => {
    const { data, error: e } = await supabase.rpc("kiosk_code", { p_site: siteId });
    if (e) {
      setOffline(true);
      // Keep showing the last code until it expires; then say so.
      setError(errorMessage(e));
      return;
    }
    const row = (data as { code: string; expires_at: string; site_name: string }[] | null)?.[0];
    if (!row) {
      setError("This work location doesn't exist or isn't active any more.");
      return;
    }
    setOffline(false);
    setError(null);
    setCode({ code: row.code, expires: new Date(row.expires_at).getTime(), site: row.site_name });
  }, [siteId]);

  useEffect(() => {
    loadSettings().then((r) => setTz(r.timezone), () => undefined);
    void fetchCode();
  }, [fetchCode]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  // Fetch the next code as the current one runs out (and retry every 5s when offline).
  useEffect(() => {
    if (!code) return;
    const wait = offline ? 5000 : Math.max(250, code.expires - Date.now() + 300);
    const t = setTimeout(() => void fetchCode(), wait);
    return () => clearTimeout(t);
  }, [code, offline, fetchCode]);

  useEffect(() => {
    if (!code || !canvas.current) return;
    const url = `${window.location.origin}/clock?site=${siteId}&code=${code.code}`;
    const el = canvas.current;
    // Loaded on demand: only the kiosk tablet needs the QR encoder.
    void import("qrcode").then(({ default: QRCode }) => QRCode.toCanvas(el, url, {
      width: 360,
      margin: 2,
      errorCorrectionLevel: "M",
      color: { dark: "#0F172A", light: "#FFFFFF" },
    }));
  }, [code, siteId]);

  // Keep the tablet awake while the kiosk is open.
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<typeof lock> } };
    nav.wakeLock?.request("screen").then((l) => (lock = l), () => undefined);
    return () => void lock?.release();
  }, []);

  const left = code ? Math.max(0, Math.ceil((code.expires - now) / 1000)) : 0;
  const expired = code ? now > code.expires + 2000 : false;

  if (error && !code)
    return (
      <div className="kiosk">
        <div className="kiosk-inner">
          <ErrorState title="The kiosk can't show a code" message={error} onRetry={() => void fetchCode()} />
          <Link to="/kiosk">Choose another location</Link>
        </div>
      </div>
    );

  return (
    <div className="kiosk">
      <div className="kiosk-brand">
        <BrandMark />
        <span>Attendance</span>
      </div>
      <div className="kiosk-card">
        <h1>Scan to clock in</h1>
        <p>Open the Attendance app and scan this code. It changes every 30 seconds.</p>
        <div className={`kiosk-qr${expired ? " stale" : ""}`}>
          <canvas ref={canvas} role="img" aria-label="Attendance QR code" />
        </div>
        <p className="kiosk-code" aria-label={code ? `Code ${code.code.split("").join(" ")}` : undefined}>
          {code ? `${code.code.slice(0, 3)} ${code.code.slice(3)}` : "··· ···"}
        </p>
        <div className="kiosk-meta">
          <span>
            <PinIcon /> {code?.site ?? "…"}
          </span>
          <span className="mono">{zoned(new Date(now), tz).time}</span>
          <span aria-live="off">{expired ? "Reconnecting…" : `New code in ${left}s`}</span>
        </div>
        <div className="kiosk-countdown" aria-hidden="true">
          <span style={{ width: `${(left / 30) * 100}%` }} />
        </div>
      </div>
      {offline && <p className="kiosk-offline">Connection lost. Trying again…</p>}
    </div>
  );
}
