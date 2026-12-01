# Onboarding & Job Portal Platform

A single platform, two connected modules, one shared backend.

**Job portal** — job postings (public and internal), candidate applications, hiring pipeline.

**Onboarding & vetting** — department-scoped new-hire document collection and review. Marking an application **Hired** in the job portal automatically creates an onboarding case here.

**Attendance & leave** — employees clock in and out by location (and optionally a QR code at the entrance), see their timesheet and request leave with sick notes; HR sees who is on shift, reviews flagged shifts, decides leave and exports payroll hours.

## Stack

- Supabase (Postgres, Auth, Storage, Edge Functions)
- Resend (email notifications)
- Vercel (hosting)
- React + Vite (frontend)

No Azure subscription is used. Employee SSO runs through the existing Entra ID tenant as an OIDC provider inside Supabase Auth — this only needs the tenant, not a paid subscription. Candidates authenticate separately via Supabase email magic links.

## Repo layout

```
apps/web/                  React frontend (Vite + TypeScript)
  src/pages/attendance/    Employee clock, QR scan, timesheet, leave
  src/pages/admin/         Pipeline, jobs, attendance, reports, leave, QR kiosk
  src/lib/attendance.ts    Time zone, totals, overtime and payroll CSV logic
supabase/
  migrations/              SQL migrations: schema, RLS, storage policies, triggers, seed
  functions/
    hired-to-onboarding/   Edge Function: hired application -> onboarding case + checklist
    send-notification/     Edge Function: notifications table -> Resend emails
docs/
  handoff.md               Full build handoff spec (data model, workflows, build order)
```

## Setup

### 1. Supabase project

Create a new Supabase project, then from the repo root:

```bash
supabase link --project-ref <YOUR_PROJECT_REF>
supabase db push                      # applies supabase/migrations in order
```

The migrations create the full schema, enable RLS on every table, create the two **private** storage buckets (`resumes`, `onboarding-documents`) with their policies, install the workflow triggers, and seed a placeholder document checklist.

`20260731000007_document_files.sql` backfills itself: every file already recorded on a `document_submissions` row becomes that submission's first `document_files` row, so it is safe to apply to a project that already holds documents.

### 2. Auth providers

- **Candidates:** email magic-link auth works out of the box (enable the Email provider in Supabase Auth).
- **Employees:** register an app in the Entra ID tenant (redirect URI: `https://<PROJECT_REF>.supabase.co/auth/v1/callback`), then configure the **Azure** provider in Supabase Auth with the client ID/secret and your tenant ID. Restrict sign-in to the company tenant (single-tenant app registration) so only company accounts can use SSO.
- The `handle_new_user` trigger assigns `role = 'employee'` to any non-email provider sign-in and `role = 'candidate'` to email sign-ins. `reviewer`/`admin` roles are granted manually by an admin (update the row in `profiles`).

> ⚠️ **Open question:** confirm whether the tenant enforces Conditional Access / MFA policies that affect the OIDC app registration before rollout.

### 3. Edge Functions

```bash
supabase secrets set WEBHOOK_SECRET=<random-string> \
  RESEND_API_KEY=<resend-key> \
  SITE_URL=https://<your-vercel-domain> \
  FROM_EMAIL="HR Team <hr@yourdomain.com>"

supabase functions deploy hired-to-onboarding
supabase functions deploy send-notification
```

Then create two **Database Webhooks** (Supabase dashboard → Database → Webhooks), each sending the header `x-webhook-secret: <WEBHOOK_SECRET>`:

| Webhook | Table | Events | Target function |
|---|---|---|---|
| hired bridge | `public.applications` | UPDATE | `hired-to-onboarding` |
| email sender | `public.notifications` | INSERT | `send-notification` |

### 4. Frontend

```bash
cd apps/web
cp .env.example .env      # fill in VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
npm install
npm run dev
```

### 5. Vercel

Deploy `apps/web` as the project root (framework: Vite). Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as environment variables. `apps/web/vercel.json` contains the SPA rewrite.

## How the modules connect

1. HR moves an application to **hired** in the pipeline.
2. The database webhook calls the `hired-to-onboarding` Edge Function, which creates an `onboarding_case`, seeds one `document_submissions` row per `document_types` entry, and queues an `onboarding_created` notification.
3. The `send-notification` function emails the new hire (via Resend) their document upload link.
4. The new hire uploads documents; reviewers approve or send back for resubmission (each decision emails the new hire).
5. When every **required** document is approved, a trigger auto-marks the case **complete** and notifies all admins.

## Documents and their files

A checklist item (`document_submissions`) is not one file. Each uploaded file is a `document_files` row, which gives two things:

- **Several files per checklist item** — both sides of an ID, a multi-part contract.
- **Version history** — when a reviewer sends a document back and the new hire uploads again, the previous attempt is *retired*, not overwritten. Retired files stay readable by the new hire and by staff, under "Previous versions".

The retiring is done by the `retire_previous_attempt` trigger, not the client: the client inserts the new files and then flips the submission back to `submitted`, and the trigger tells the two attempts apart by the reviewer's decision timestamp. A second trigger keeps the legacy `document_submissions.file_path` pointing at the newest active file, so nothing has to maintain that pointer by hand.

Reviewers work through **Review** in two tabs. **To review** is a split view: a queue of submitted documents (searchable by name or document), a preview with zoom and download, and a decision panel with checks, one-tap reasons for sending a document back, and keyboard shortcuts — `A` approves, `R` requests a revision. **All cases** lists applicants as folders with a name/email search, each expanding to its files and previous versions.

Storage keys keep the existing `onboarding-documents/{case_id}/{document_type_id}/{filename}` convention, so the bucket policies are unchanged; the original filename is stored on the row for display.

## Hiring pipeline

Cards drag between stages, or select several and use the bulk bar (**Move to…**, **Email candidates**, **Reject**). Moving to **Hired** or **Rejected** asks first, because both email the candidate and hired opens an onboarding case. Clicking a name opens the candidate panel: stage, CV preview, internal notes, and history.

- `application_events` records every stage change with who made it. Triggers write it; clients can't. Staff read all of it; an applicant reads their own application's stages, which is how **My applications** shows where a declined application stopped.
- `application_notes` are staff-only and never visible to the candidate.
- **Email candidates** calls `send_candidate_message()`, which checks the caller is staff and queues one message per application.

## Notifications

Every event that sends an email also appears in the app: a bell with an unread count for everyone signed in, and toasts for new hires on arrival. They arrive live over Supabase Realtime (the migration adds `notifications` to the `supabase_realtime` publication).

Some events are in-app only — staff hear about each new application and each uploaded document without an email per event. Those rows have `email = false`; the pg_net trigger skips them, and `send-notification` skips them too in case a dashboard webhook is used instead. Recipients can only change `read_at` on their own rows (a column-level grant, not just a policy).

Email templates live in `supabase/functions/send-notification` and escape every value they interpolate.

## Attendance and leave

Employees, reviewers and admins clock in and request leave. Reviewers and admins also see attendance, reports and leave requests. Only admins change the rules, the work locations and recorded times.

### Clocking in and out

Clocking is never a plain insert: nobody can insert or edit `shifts` directly. The app calls `clock_in()` and `clock_out()`, which check on the server:

- **Distance** to the nearest active work site (haversine, no PostGIS), against that site's own radius.
- **GPS accuracy** against the limit in the rules.
- **The QR code**, when the rules require it. A code also names the site, so distance is measured to that site.

A refusal comes back as data (`ok: false` with a reason and a readable message) rather than an error, so the attempt is still logged in `clock_attempts`. One open shift per person is a unique index.

Clock-out is never blocked. A refused clock-out would only leave a forgotten open shift, so leaving from elsewhere, or without sharing a location, is flagged instead.

### Flags and corrections

`shift_flags` holds what needs a human look:

| Flag | When |
|---|---|
| `poor_gps` | A clock-in accepted after two or more poor-GPS refusals in the previous 30 minutes |
| `long_shift` | A shift still open past the long-shift limit |
| `left_site` | Clocked out further from the site than its radius (plus the reported accuracy) |
| `no_location` | Clocked out without a location |

`long_shift` is set by `refresh_shift_flags()`, which runs hourly via pg_cron when the extension is available and whenever the attendance page loads. Each new flag sends staff an in-app notice.

Admins fix times with `correct_shift()`. The old and new times and the reason are kept in `shift_corrections`, the employee sees the change on their timesheet, and the shift's open flags close as corrected. Reviewers and admins can dismiss a flag instead.

### QR kiosk

A tablet at the entrance, signed in as a reviewer or admin, opens `/kiosk/:site`. The 6-digit code is an HMAC of the site and the current 30-second window, under a key in `attendance_secrets` that no client can read. The current and previous window are both accepted, so a code scanned as it rolls over still works.

The QR is a link to `/clock?site=…&code=…`, so a phone's own camera app opens the clock page with the code filled in. In-app scanning uses `BarcodeDetector` where the browser has it, and the six digits can always be typed.

### Leave

- **Days:** a trigger counts `leave_requests` in weekdays. Weekends are free; public holidays are not excluded yet.
- **Balance:** per calendar year, from the entitlements in Settings, less approved days and days still pending.
- **Checks in the database:** a request can't overlap the person's own pending or approved leave, or exceed their balance. Sick leave over two days needs a certificate.
- **Certificates:** stored in the private `leave-certificates` bucket under `{user_id}/…`. The owner and staff can read them.
- **Decisions:** reviewers and admins decide with `decide_leave()`. Declining needs a reason, and nobody decides their own request. The employee is emailed either way.
- **Cancelling:** employees can cancel their own pending requests.

### Reports and payroll CSV

All time is in the workspace time zone (`attendance_settings.timezone`, SAST by default), never the browser's.

- **Days:** a shift belongs to the day it started.
- **Overtime** is counted per day, past `overtime_after_hours`.
- **Late** means the day's first clock-in is after `late_after`.
- **Open shifts** past the long-shift limit count as 0 hours until an admin corrects them.
- **CSV:** pay periods run 1–15 and 16–end of month. Every cell is quoted, and text a spreadsheet would run as a formula is defused.

### Rules and work locations

- **Rules** live in `attendance_settings`, one row. Admins edit them under **Settings → Attendance rules**: accuracy limit, QR required, long-shift hours, late after, overtime after, and leave days per year.
- **Work locations** are under **Settings → Work locations**. "Use my current location" fills in the coordinates; use it while standing at the site.
- **Daily email:** the 07:00 SAST flagged-shift summary is opt-in per reviewer or admin (`staff_preferences`).

### Setup

After applying `20261201000010_attendance_leave.sql`, add at least one work location: until then nobody can clock in.

The pg_cron schedules are created only if the extension is available on the project. Without it, long shifts are still flagged whenever the attendance page loads, but the daily summary email doesn't send.

## Themes

Light, dark, or system, chosen per device under **Settings → Appearance** (stored in `localStorage`; the choice is applied before first paint, so dark mode never flashes white). All colours are tokens in `apps/web/src/index.css`; components never hard-code a colour, so both themes cover every screen.

## Job descriptions

Postings are plain text. A line starting `## ` becomes a heading and `- ` a bullet, so HR can structure a posting without a rich-text editor; the **Jobs** form offers a template. Text is always rendered as text, never as HTML.

## Open questions (from the handoff — confirm before go-live)

- Entra ID Conditional Access / MFA constraints on the OIDC app registration.
- The exact required document list for the department (the seeded checklist in `20260706000005_seed_document_types.sql` is a placeholder; admins can also edit `document_types` later).
- Whether internal employees need a distinct employee-portal view. Current implementation reuses one job board: RLS simply shows employees the internal postings in addition to public ones.
