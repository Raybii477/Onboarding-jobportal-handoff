import { Suspense, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { displayName } from "../lib/format";
import { NotificationBell, Toasts } from "./Notifications";
import { Avatar, BrandMark, SkeletonRows } from "./ui";
import {
  BriefcaseIcon,
  CalendarIcon,
  ChartIcon,
  ClockIcon,
  TimesheetIcon,
  ClipboardIcon,
  DocIcon,
  KanbanIcon,
  LogoutIcon,
  MenuIcon,
  SettingsIcon,
  UserIcon,
  XIcon,
} from "./icons";

const ADMIN_ROUTES = ["/pipeline", "/review", "/postings", "/attendance", "/reports", "/leave-requests", "/settings"];
const ATTENDANCE_ROUTES = ["/clock", "/timesheet", "/leave"];

function AdminShell() {
  const { profile, isAdmin, signOut } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  const who = displayName(profile);

  // Close the phone menu whenever the route changes.
  useEffect(() => setNavOpen(false), [pathname]);

  return (
    <div className="admin">
      <aside className={`sidebar${navOpen ? " open" : ""}`}>
        <div>
          <div className="sidebar-top">
            <Link to="/pipeline" className="brand">
              <BrandMark />
              <span>
                <span className="brand-name">Careers &amp; Onboarding</span>
                <span className="brand-sub">Admin workspace</span>
              </span>
            </Link>
            <button
              className="icon-btn mobile-nav-toggle"
              aria-label={navOpen ? "Close menu" : "Open menu"}
              aria-expanded={navOpen}
              onClick={() => setNavOpen((o) => !o)}
            >
              {navOpen ? <XIcon /> : <MenuIcon />}
            </button>
          </div>
          <nav aria-label="Admin">
            <NavLink to="/pipeline">
              <KanbanIcon /> Pipeline
            </NavLink>
            <NavLink to="/review">
              <ClipboardIcon /> Onboarding
            </NavLink>
            {isAdmin && (
              <NavLink to="/postings">
                <BriefcaseIcon /> Jobs
              </NavLink>
            )}
            <NavLink to="/attendance">
              <ClockIcon /> Attendance
            </NavLink>
            <NavLink to="/reports">
              <ChartIcon /> Reports
            </NavLink>
            <NavLink to="/leave-requests">
              <CalendarIcon /> Leave
            </NavLink>
            <NavLink to="/settings">
              <SettingsIcon /> Settings
            </NavLink>
          </nav>
        </div>
        <div className="sidebar-foot">
          <div className="row">
            <Avatar name={who} />
            <span className="who grow">
              <strong className="truncate">{who}</strong>
              <span>{profile?.role}</span>
            </span>
          </div>
          <Link to="/clock" className="sidebar-link">
            My clock and leave
          </Link>
          <Link to="/" className="sidebar-link">
            View job board
          </Link>
          <button className="link" onClick={() => void signOut()}>
            <LogoutIcon /> Log out
          </button>
        </div>
      </aside>
      <div className="admin-body">
        <div className="admin-topbar">
          <NotificationBell />
        </div>
        <main className="admin-main" id="main">
          <Suspense fallback={<SkeletonRows rows={3} />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function PublicShell() {
  const { session, profile, isStaff, isInternal, signOut } = useAuth();
  const who = displayName(profile);
  const { pathname } = useLocation();
  const attendance = isInternal && ATTENDANCE_ROUTES.some((r) => pathname.startsWith(r));

  return (
    <div className="site">
      <header className="site-header">
        <Link to="/" className="brand">
          <BrandMark />
          <span className="brand-name">Careers &amp; Onboarding</span>
        </Link>
        {attendance ? (
          <nav className="site-nav" aria-label="Attendance">
            <NavLink to="/clock">Clock</NavLink>
            <NavLink to="/timesheet">Timesheet</NavLink>
            <NavLink to="/leave">Leave</NavLink>
            <NavLink to="/" end>
              Job board
            </NavLink>
            {isStaff && <NavLink to="/attendance">Admin workspace</NavLink>}
          </nav>
        ) : (
          <nav className="site-nav" aria-label="Main">
            <NavLink to="/" end>
              Find jobs
            </NavLink>
            {session && <NavLink to="/applications">My applications</NavLink>}
            {session && <NavLink to="/onboarding">My onboarding</NavLink>}
            {isInternal && <NavLink to="/clock">Attendance</NavLink>}
            {isStaff && <NavLink to="/pipeline">Admin workspace</NavLink>}
          </nav>
        )}
        <div className="site-user">
          {session ? (
            <>
              <NotificationBell />
              <Avatar name={who} />
              <span className="who">{who}</span>
              <button className="secondary sm signout" onClick={() => void signOut()}>
                Sign out
              </button>
            </>
          ) : (
            <>
              <Link to="/signin?as=employee" className="btn ghost signout">
                Employee sign in
              </Link>
              <Link to="/signin" className="btn dark">
                Sign in
              </Link>
            </>
          )}
        </div>
      </header>

      <main className="site-main" id="main">
        <Suspense fallback={<SkeletonRows rows={3} />}>
            <Outlet />
          </Suspense>
      </main>

      <footer className="site-footer">
        <span>© {new Date().getFullYear()} Careers &amp; Onboarding</span>
        <span>Recruitment and new-hire document vetting</span>
      </footer>

      {attendance ? (
        <nav className="tabbar" aria-label="Attendance">
          <NavLink to="/clock">
            <ClockIcon />
            Clock
          </NavLink>
          <NavLink to="/timesheet">
            <TimesheetIcon />
            Timesheet
          </NavLink>
          <NavLink to="/leave">
            <CalendarIcon />
            Leave
          </NavLink>
          <NavLink to="/settings">
            <UserIcon />
            Account
          </NavLink>
        </nav>
      ) : (
      <nav className="tabbar" aria-label="Main">
        <NavLink to="/" end>
          <BriefcaseIcon />
          Jobs
        </NavLink>
        <NavLink to={session ? "/applications" : "/signin"}>
          <DocIcon />
          Applications
        </NavLink>
        {isInternal ? (
          <NavLink to="/clock">
            <ClockIcon />
            Clock
          </NavLink>
        ) : (
          <NavLink to={session ? "/onboarding" : "/signin"}>
            <ClipboardIcon />
            Onboarding
          </NavLink>
        )}
        <NavLink to={session ? "/settings" : "/signin"}>
          <UserIcon />
          Account
        </NavLink>
      </nav>
      )}
    </div>
  );
}

export default function Layout() {
  const { pathname } = useLocation();
  const { isStaff } = useAuth();
  const adminArea = isStaff && ADMIN_ROUTES.some((r) => pathname.startsWith(r));
  return (
    <>
      {adminArea ? <AdminShell /> : <PublicShell />}
      <Toasts />
    </>
  );
}
