import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./lib/auth";
import { ThemeProvider } from "./lib/theme";
import { NotificationsProvider } from "./lib/notifications";
import Layout from "./components/Layout";
import Protected from "./components/Protected";
import JobsPage from "./pages/JobsPage";
import JobDetailPage from "./pages/JobDetailPage";
import SignInPage from "./pages/SignInPage";
import MyApplicationsPage from "./pages/MyApplicationsPage";
import OnboardingPage from "./pages/OnboardingPage";
import SettingsPage from "./pages/SettingsPage";
import NotFoundPage from "./pages/NotFoundPage";
import { SkeletonRows } from "./components/ui";

// Staff and attendance screens load on first use; the public job board stays small.
const ReviewPage = lazy(() => import("./pages/ReviewPage"));
const PipelinePage = lazy(() => import("./pages/admin/PipelinePage"));
const PostingsPage = lazy(() => import("./pages/admin/PostingsPage"));
const AttendancePage = lazy(() => import("./pages/admin/AttendancePage"));
const LeaveRequestsPage = lazy(() => import("./pages/admin/LeaveRequestsPage"));
const ReportsPage = lazy(() => import("./pages/admin/ReportsPage"));
const KioskPage = lazy(() => import("./pages/admin/KioskPage"));
const ClockPage = lazy(() => import("./pages/attendance/ClockPage"));
const ScanPage = lazy(() => import("./pages/attendance/ScanPage"));
const TimesheetPage = lazy(() => import("./pages/attendance/TimesheetPage"));
const LeavePage = lazy(() => import("./pages/attendance/LeavePage"));

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <NotificationsProvider>
          <BrowserRouter>
            <Suspense
              fallback={
                <div className="container page">
                  <SkeletonRows rows={3} />
                </div>
              }
            >
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<JobsPage />} />
                <Route path="jobs/:id" element={<JobDetailPage />} />
                <Route path="signin" element={<SignInPage />} />
                <Route
                  path="applications"
                  element={
                    <Protected>
                      <MyApplicationsPage />
                    </Protected>
                  }
                />
                <Route
                  path="onboarding"
                  element={
                    <Protected>
                      <OnboardingPage />
                    </Protected>
                  }
                />
                <Route
                  path="settings"
                  element={
                    <Protected>
                      <SettingsPage />
                    </Protected>
                  }
                />
                <Route
                  path="pipeline"
                  element={
                    <Protected staff>
                      <PipelinePage />
                    </Protected>
                  }
                />
                <Route
                  path="review"
                  element={
                    <Protected staff>
                      <ReviewPage />
                    </Protected>
                  }
                />
                <Route
                  path="postings"
                  element={
                    <Protected admin>
                      <PostingsPage />
                    </Protected>
                  }
                />
                <Route path="clock" element={<Protected><ClockPage /></Protected>} />
                <Route path="timesheet" element={<Protected><TimesheetPage /></Protected>} />
                <Route path="leave" element={<Protected><LeavePage /></Protected>} />
                <Route path="attendance" element={<Protected staff><AttendancePage /></Protected>} />
                <Route path="leave-requests" element={<Protected staff><LeaveRequestsPage /></Protected>} />
                <Route path="reports" element={<Protected staff><ReportsPage /></Protected>} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
              {/* Full screen, outside the shells */}
              <Route path="clock/scan" element={<Protected><ScanPage /></Protected>} />
              <Route path="kiosk" element={<Protected staff><KioskPage /></Protected>} />
              <Route path="kiosk/:siteId" element={<Protected staff><KioskPage /></Protected>} />
            </Routes>
            </Suspense>
          </BrowserRouter>
        </NotificationsProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
