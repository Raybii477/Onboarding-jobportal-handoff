import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { fmtDistance, loadSites, nearestSite, usePosition } from "../../lib/attendance";
import type { WorkSite } from "../../lib/types";
import { Banner } from "../../components/ui";
import { AlertIcon, PinIcon, XIcon } from "../../components/icons";

/* The kiosk QR encodes a link: /clock?site=<id>&code=<6 digits>.
   Scanning it here, or with the phone's own camera app, lands on the
   clock page with the code filled in. BarcodeDetector covers Chrome on
   Android; elsewhere the camera app or the typed code does the job. */

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (opts: { formats: string[] }) => Detector;
  }
}

/** Accepts the kiosk link, or just the six digits. */
export function parseKioskCode(raw: string): { code: string; site: string | null } | null {
  const text = raw.trim();
  if (/^\d{6}$/.test(text)) return { code: text, site: null };
  try {
    const url = new URL(text);
    const code = url.searchParams.get("code") ?? "";
    if (url.pathname.replace(/\/$/, "") === "/clock" && /^\d{6}$/.test(code)) {
      return { code, site: url.searchParams.get("site") };
    }
  } catch {
    /* not a URL */
  }
  return null;
}

export default function ScanPage() {
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<"starting" | "on" | "blocked" | "unsupported">(
    window.BarcodeDetector ? "starting" : "unsupported",
  );
  const [manual, setManual] = useState(!window.BarcodeDetector);
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const [sites, setSites] = useState<WorkSite[]>([]);
  const geo = usePosition();

  useEffect(() => {
    loadSites().then(setSites, () => setSites([]));
  }, []);

  useEffect(() => {
    if (!window.BarcodeDetector) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: number | undefined;
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });

    const go = (hit: { code: string; site: string | null }) => {
      const q = new URLSearchParams({ code: hit.code });
      if (hit.site) q.set("site", hit.site);
      navigate(`/clock?${q}`, { replace: true });
    };

    const tick = async () => {
      if (stopped || !video.current) return;
      try {
        const found = await detector.detect(video.current);
        for (const f of found) {
          const hit = parseKioskCode(f.rawValue);
          if (hit) return go(hit);
          setWrong("That isn't an attendance code. Point the camera at the code on the entrance screen.");
        }
      } catch {
        /* frame not ready yet */
      }
      timer = window.setTimeout(tick, 250);
    };

    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        setCamera("on");
        void tick();
      })
      .catch(() => {
        setCamera("blocked");
        setManual(true);
      });

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [navigate]);

  const near = geo.status === "ok" ? nearestSite(sites, geo.latitude, geo.longitude) : null;

  function submitTyped(e: React.FormEvent) {
    e.preventDefault();
    const hit = parseKioskCode(typed);
    if (!hit) {
      setWrong("Enter the six digits shown under the QR code.");
      return;
    }
    navigate(`/clock?code=${hit.code}`, { replace: true });
  }

  return (
    <div className="scan">
      <div className="scan-top">
        <Link to="/clock" className="icon-btn" aria-label="Close">
          <XIcon />
        </Link>
        <h1>Scan to clock in</h1>
        <span style={{ width: 40 }} />
      </div>

      <div className="scan-stage">
        {camera !== "unsupported" && camera !== "blocked" && (
          <video ref={video} playsInline muted aria-label="Camera preview" />
        )}
        <div className="scan-frame" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        {camera === "starting" && <p className="scan-msg">Starting the camera…</p>}
        {camera === "unsupported" && (
          <p className="scan-msg">
            This browser can't scan codes. Open your phone's camera app and point it at the code, or type the six
            digits below.
          </p>
        )}
        {camera === "blocked" && (
          <p className="scan-msg">Camera access is off. Type the six digits shown under the code instead.</p>
        )}
      </div>

      <div className="scan-foot">
        {(camera === "on" || camera === "starting") && (
          <p>Point your camera at the code displayed at the entrance. It changes every 30 seconds.</p>
        )}
        {near && (
          <p className="scan-where">
            <PinIcon /> {near.site.name} · {fmtDistance(near.distance)} away
          </p>
        )}
        {wrong && (
          <Banner tone="warning" icon={<AlertIcon />}>
            {wrong}
          </Banner>
        )}
        {manual ? (
          <form className="code-form" onSubmit={submitTyped}>
            <label htmlFor="code">Code on the screen</label>
            <div className="row">
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="000000"
                value={typed}
                onChange={(e) => {
                  setWrong(null);
                  setTyped(e.target.value.replace(/\D/g, "").slice(0, 6));
                }}
                autoFocus
              />
              <button type="submit" disabled={typed.length !== 6}>
                Continue
              </button>
            </div>
          </form>
        ) : (
          <button className="secondary block" onClick={() => setManual(true)}>
            Enter code manually
          </button>
        )}
      </div>
    </div>
  );
}
