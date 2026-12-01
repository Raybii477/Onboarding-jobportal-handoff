-- ============================================================
-- 10. Redesign phase 2: attendance, QR clock-in, timesheets,
-- leave with sick notes, and the attendance rules admins set.
--
-- Clocking in is never a plain INSERT. Employees call clock_in()
-- and clock_out(), which check location, GPS accuracy and the
-- kiosk QR code on the server and write the shift themselves.
-- Rejected attempts are logged too: they are how "rejected twice
-- for poor GPS, then accepted" reaches an admin.
--
-- Who is who: "internal users" (employee, reviewer, admin) clock
-- in and request leave; staff (reviewer, admin) see everyone's
-- attendance and decide leave; only admins change the rules,
-- the work sites and recorded times.
-- ============================================================

create extension if not exists pgcrypto with schema extensions;

-- ------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------

-- Great-circle distance in metres (haversine). Plenty for a 100 m
-- radius; no PostGIS needed.
create or replace function public.distance_m(lat1 double precision, lng1 double precision,
                                             lat2 double precision, lng2 double precision)
returns double precision
language sql immutable
set search_path = public
as $$
  select 2 * 6371000 * asin(least(1, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  )));
$$;

-- Leave is counted in working days: Saturdays and Sundays are free.
create or replace function public.weekdays_between(p_from date, p_to date)
returns integer
language sql immutable
set search_path = public
as $$
  select count(*)::integer
  from generate_series(p_from, p_to, interval '1 day') d
  where extract(isodow from d) < 6;
$$;

-- ------------------------------------------------------------
-- Work sites: where people may clock in.
-- ------------------------------------------------------------

create table public.work_sites (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 80),
  latitude   double precision not null check (latitude between -90 and 90),
  longitude  double precision not null check (longitude between -180 and 180),
  radius_m   integer not null default 100 check (radius_m between 10 and 5000),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger work_sites_updated_at
  before update on public.work_sites
  for each row execute function public.set_updated_at();

alter table public.work_sites enable row level security;

create policy "work sites: internal users read"
  on public.work_sites for select
  using (public.is_internal_user());

create policy "work sites: admins insert"
  on public.work_sites for insert
  with check (public.is_admin());

create policy "work sites: admins update"
  on public.work_sites for update
  using (public.is_admin())
  with check (public.is_admin());

create policy "work sites: admins delete"
  on public.work_sites for delete
  using (public.is_admin());

-- ------------------------------------------------------------
-- Attendance rules: one row for the whole workspace.
-- ------------------------------------------------------------

create table public.attendance_settings (
  id                   boolean primary key default true check (id),
  max_accuracy_m       integer not null default 50 check (max_accuracy_m between 5 and 1000),
  require_qr           boolean not null default false,
  long_shift_hours     integer not null default 14 check (long_shift_hours between 4 and 24),
  late_after           time not null default '08:15',
  overtime_after_hours numeric(4, 2) not null default 9 check (overtime_after_hours between 1 and 24),
  timezone             text not null default 'Africa/Johannesburg',
  annual_days          integer not null default 15 check (annual_days between 0 and 365),
  sick_days            integer not null default 10 check (sick_days between 0 and 365),
  family_days          integer not null default 3 check (family_days between 0 and 365),
  updated_at           timestamptz not null default now(),
  updated_by           uuid references public.profiles (user_id) on delete set null
);

insert into public.attendance_settings default values;

create or replace function public.stamp_attendance_settings()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform now() at time zone new.timezone; -- an unknown zone raises here
  new.updated_at = now();
  new.updated_by = auth.uid();
  return new;
end;
$$;

create trigger attendance_settings_stamp
  before update on public.attendance_settings
  for each row execute function public.stamp_attendance_settings();

alter table public.attendance_settings enable row level security;

create policy "attendance settings: internal users read"
  on public.attendance_settings for select
  using (public.is_internal_user());

create policy "attendance settings: admins update"
  on public.attendance_settings for update
  using (public.is_admin())
  with check (public.is_admin());

-- Per-person notification choices (the "email me" switch).
create table public.staff_preferences (
  user_id              uuid primary key references public.profiles (user_id) on delete cascade,
  email_flagged_shifts boolean not null default false,
  updated_at           timestamptz not null default now()
);

alter table public.staff_preferences enable row level security;

create policy "staff preferences: read own"
  on public.staff_preferences for select
  using (user_id = auth.uid());

create policy "staff preferences: insert own"
  on public.staff_preferences for insert
  with check (user_id = auth.uid() and public.is_staff());

create policy "staff preferences: update own"
  on public.staff_preferences for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_staff());

-- ------------------------------------------------------------
-- QR codes. The kiosk shows a 6-digit code that changes every 30
-- seconds: an HMAC of the site and the time window under a key no
-- client can read (RLS on, no policies, no grants).
-- ------------------------------------------------------------

create table public.attendance_secrets (
  id     boolean primary key default true check (id),
  qr_key bytea not null default extensions.gen_random_bytes(32)
);

insert into public.attendance_secrets default values;

alter table public.attendance_secrets enable row level security;
revoke all on public.attendance_secrets from anon, authenticated;

create or replace function public.qr_code_for(p_site uuid, p_window bigint)
returns text
language sql stable security definer
set search_path = public
as $$
  select lpad(
    ((('x' || lpad(substr(encode(extensions.hmac(
        convert_to(p_site::text || ':' || p_window::text, 'UTF8'),
        (select qr_key from public.attendance_secrets),
        'sha256'), 'hex'), 1, 12), 16, '0'))::bit(64)::bigint % 1000000))::text,
    6, '0');
$$;

-- What the kiosk screen shows. Staff only: the kiosk is a tablet
-- signed in as a reviewer or admin.
create or replace function public.kiosk_code(p_site uuid)
returns table (code text, expires_at timestamptz, site_name text)
language plpgsql security definer
set search_path = public
as $$
declare
  v_window bigint := floor(extract(epoch from clock_timestamp()) / 30);
begin
  if not public.is_staff() then
    raise exception 'only reviewers and admins can open the kiosk';
  end if;
  return query
    select public.qr_code_for(s.id, v_window),
           to_timestamp((v_window + 1) * 30),
           s.name
    from public.work_sites s
    where s.id = p_site and s.active;
end;
$$;

-- ------------------------------------------------------------
-- Shifts, their flags and every correction.
-- ------------------------------------------------------------

create type public.clock_method as enum ('gps', 'qr');

create table public.shifts (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (user_id) on delete cascade,
  site_id        uuid references public.work_sites (id) on delete set null,
  clock_in_at    timestamptz not null,
  clock_out_at   timestamptz,
  in_method      public.clock_method not null,
  in_latitude    double precision,
  in_longitude   double precision,
  in_accuracy_m  real,
  in_distance_m  real,
  out_method     public.clock_method,
  out_latitude   double precision,
  out_longitude  double precision,
  out_accuracy_m real,
  out_distance_m real,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (clock_out_at is null or clock_out_at > clock_in_at)
);

-- One open shift per person, enforced by the database.
create unique index shifts_one_open_per_user on public.shifts (user_id) where clock_out_at is null;
create index shifts_user_time_idx on public.shifts (user_id, clock_in_at desc);
create index shifts_time_idx on public.shifts (clock_in_at desc);

create trigger shifts_updated_at
  before update on public.shifts
  for each row execute function public.set_updated_at();

alter table public.shifts enable row level security;

-- Reads only: every write goes through the functions below.
create policy "shifts: read own"
  on public.shifts for select
  using (user_id = auth.uid());

create policy "shifts: staff read all"
  on public.shifts for select
  using (public.is_staff());

create table public.shift_flags (
  id          uuid primary key default gen_random_uuid(),
  shift_id    uuid not null references public.shifts (id) on delete cascade,
  kind        text not null check (kind in ('poor_gps', 'long_shift', 'left_site', 'no_location')),
  note        text not null,
  created_at  timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (user_id) on delete set null,
  resolution  text check (resolution in ('corrected', 'dismissed')),
  unique (shift_id, kind)
);

create index shift_flags_open_idx on public.shift_flags (created_at desc) where resolved_at is null;

alter table public.shift_flags enable row level security;

create policy "shift flags: staff read"
  on public.shift_flags for select
  using (public.is_staff());

-- An employee's timesheet shows "Under review" on their own flagged days.
create policy "shift flags: employee reads own"
  on public.shift_flags for select
  using (exists (
    select 1 from public.shifts s where s.id = shift_id and s.user_id = auth.uid()
  ));

create table public.shift_corrections (
  id           uuid primary key default gen_random_uuid(),
  shift_id     uuid not null references public.shifts (id) on delete cascade,
  changed_by   uuid references public.profiles (user_id) on delete set null,
  old_in       timestamptz not null,
  old_out      timestamptz,
  new_in       timestamptz not null,
  new_out      timestamptz,
  reason       text not null check (length(btrim(reason)) between 1 and 500),
  created_at   timestamptz not null default clock_timestamp()
);

create index shift_corrections_shift_idx on public.shift_corrections (shift_id, created_at desc);

alter table public.shift_corrections enable row level security;

create policy "shift corrections: staff read"
  on public.shift_corrections for select
  using (public.is_staff());

-- People see the corrections made to their own time.
create policy "shift corrections: employee reads own"
  on public.shift_corrections for select
  using (exists (
    select 1 from public.shifts s where s.id = shift_id and s.user_id = auth.uid()
  ));

create table public.clock_attempts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (user_id) on delete cascade,
  action      text not null check (action in ('in', 'out')),
  accepted    boolean not null,
  reason      text,
  site_id     uuid references public.work_sites (id) on delete set null,
  accuracy_m  real,
  distance_m  real,
  created_at  timestamptz not null default clock_timestamp()
);

create index clock_attempts_user_idx on public.clock_attempts (user_id, created_at desc);

alter table public.clock_attempts enable row level security;

create policy "clock attempts: staff read"
  on public.clock_attempts for select
  using (public.is_staff());

-- ------------------------------------------------------------
-- Notifications for this module.
-- ------------------------------------------------------------

alter type public.notification_type add value if not exists 'leave_requested';
alter type public.notification_type add value if not exists 'leave_decided';
alter type public.notification_type add value if not exists 'shift_flagged';
alter type public.notification_type add value if not exists 'flagged_shifts_summary';

create or replace function public.flag_shift(p_shift uuid, p_kind text, p_note text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_name text;
begin
  insert into public.shift_flags (shift_id, kind, note)
  values (p_shift, p_kind, p_note)
  on conflict (shift_id, kind) do nothing;

  if found then
    select coalesce(nullif(p.full_name, ''), p.email) into v_name
    from public.shifts s join public.profiles p on p.user_id = s.user_id
    where s.id = p_shift;

    perform public.notify_staff(
      'shift_flagged',
      jsonb_build_object('shift_id', p_shift, 'kind', p_kind, 'note', p_note, 'employee_name', v_name)
    );
  end if;
end;
$$;

-- ------------------------------------------------------------
-- clock_in / clock_out. They return a result instead of raising,
-- so a rejected attempt is still recorded.
-- ------------------------------------------------------------

create or replace function public.clock_in(
  p_latitude   double precision,
  p_longitude  double precision,
  p_accuracy_m double precision,
  p_code       text default null,
  p_site       uuid default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_rules    public.attendance_settings;
  v_window   bigint := floor(extract(epoch from clock_timestamp()) / 30);
  v_site     public.work_sites;
  v_distance double precision;
  v_method   public.clock_method := 'gps';
  v_shift    public.shifts;
  v_rejects  integer;
  v_worst    real;
begin
  if not public.is_internal_user() then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed',
      'message', 'Clocking in is for employees. Sign in with your work account.');
  end if;

  if exists (select 1 from public.shifts where user_id = v_uid and clock_out_at is null) then
    return jsonb_build_object('ok', false, 'reason', 'already_in', 'message', 'You are already clocked in.');
  end if;

  select * into v_rules from public.attendance_settings;

  -- A code, when given, names the site. With require_qr it is mandatory.
  if p_code is not null and btrim(p_code) <> '' then
    select s.* into v_site
    from public.work_sites s
    where s.active
      and (p_site is null or s.id = p_site)
      and btrim(p_code) in (public.qr_code_for(s.id, v_window), public.qr_code_for(s.id, v_window - 1))
    limit 1;

    if v_site.id is null then
      insert into public.clock_attempts (user_id, action, accepted, reason, site_id, accuracy_m)
      values (v_uid, 'in', false, 'bad_code', p_site, p_accuracy_m);
      return jsonb_build_object('ok', false, 'reason', 'bad_code',
        'message', 'That code has expired or is wrong. Scan the code on the screen again.');
    end if;
    v_method := 'qr';
  elsif v_rules.require_qr then
    return jsonb_build_object('ok', false, 'reason', 'code_required',
      'message', 'Scan the QR code at the entrance to clock in.');
  end if;

  if p_latitude is null or p_longitude is null or p_accuracy_m is null then
    insert into public.clock_attempts (user_id, action, accepted, reason, site_id)
    values (v_uid, 'in', false, 'no_location', v_site.id);
    return jsonb_build_object('ok', false, 'reason', 'no_location',
      'message', 'Allow location access to clock in. Your location is only checked when you clock in or out.');
  end if;

  -- Without a code, measure against the nearest active site.
  if v_site.id is null then
    select s.* into v_site
    from public.work_sites s
    where s.active
    order by public.distance_m(p_latitude, p_longitude, s.latitude, s.longitude)
    limit 1;

    if v_site.id is null then
      return jsonb_build_object('ok', false, 'reason', 'no_sites',
        'message', 'No work location is set up yet. Ask an admin to add one under Settings.');
    end if;
  end if;

  v_distance := public.distance_m(p_latitude, p_longitude, v_site.latitude, v_site.longitude);

  if p_accuracy_m > v_rules.max_accuracy_m then
    insert into public.clock_attempts (user_id, action, accepted, reason, site_id, accuracy_m, distance_m)
    values (v_uid, 'in', false, 'poor_gps', v_site.id, p_accuracy_m, v_distance);
    return jsonb_build_object('ok', false, 'reason', 'poor_gps',
      'accuracy_m', round(p_accuracy_m), 'limit_m', v_rules.max_accuracy_m,
      'message', format('Your location is only accurate to %s m. It needs to be within %s m. Step outside or wait a moment, then try again.',
                        round(p_accuracy_m), v_rules.max_accuracy_m));
  end if;

  if v_distance > v_site.radius_m then
    insert into public.clock_attempts (user_id, action, accepted, reason, site_id, accuracy_m, distance_m)
    values (v_uid, 'in', false, 'out_of_range', v_site.id, p_accuracy_m, v_distance);
    return jsonb_build_object('ok', false, 'reason', 'out_of_range',
      'distance_m', round(v_distance), 'radius_m', v_site.radius_m, 'site_name', v_site.name,
      'message', format('You are %s m from %s. You must be within %s m.',
                        round(v_distance), v_site.name, v_site.radius_m));
  end if;

  insert into public.shifts (user_id, site_id, clock_in_at, in_method,
                             in_latitude, in_longitude, in_accuracy_m, in_distance_m)
  values (v_uid, v_site.id, clock_timestamp(), v_method,
          p_latitude, p_longitude, p_accuracy_m, v_distance)
  returning * into v_shift;

  insert into public.clock_attempts (user_id, action, accepted, site_id, accuracy_m, distance_m)
  values (v_uid, 'in', true, v_site.id, p_accuracy_m, v_distance);

  -- Accepted only after repeated poor-GPS refusals: worth a look.
  select count(*), max(accuracy_m) into v_rejects, v_worst
  from public.clock_attempts
  where user_id = v_uid and action = 'in' and not accepted and reason = 'poor_gps'
    and created_at > clock_timestamp() - interval '30 minutes';

  if v_rejects >= 2 then
    perform public.flag_shift(v_shift.id, 'poor_gps',
      format('Clock-in was refused %s times for poor GPS (worst %s m), then accepted.', v_rejects, round(v_worst)));
  end if;

  return jsonb_build_object('ok', true, 'shift_id', v_shift.id, 'site_name', v_site.name,
                            'distance_m', round(v_distance), 'clock_in_at', v_shift.clock_in_at);
end;
$$;

create or replace function public.clock_out(
  p_latitude   double precision,
  p_longitude  double precision,
  p_accuracy_m double precision,
  p_code       text default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_shift    public.shifts;
  v_site     public.work_sites;
  v_distance double precision;
  v_window   bigint := floor(extract(epoch from clock_timestamp()) / 30);
  v_method   public.clock_method := 'gps';
begin
  select * into v_shift from public.shifts
  where user_id = v_uid and clock_out_at is null
  for update;

  if v_shift.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_in', 'message', 'You are not clocked in.');
  end if;

  select * into v_site from public.work_sites where id = v_shift.site_id;

  if p_code is not null and btrim(p_code) <> '' and v_site.id is not null
     and btrim(p_code) in (public.qr_code_for(v_site.id, v_window), public.qr_code_for(v_site.id, v_window - 1)) then
    v_method := 'qr';
  end if;

  if p_latitude is not null and p_longitude is not null and v_site.id is not null then
    v_distance := public.distance_m(p_latitude, p_longitude, v_site.latitude, v_site.longitude);
  end if;

  -- Clocking out is never blocked: a refused clock-out only creates a
  -- forgotten open shift. Leaving from elsewhere is flagged instead.
  update public.shifts
  set clock_out_at = clock_timestamp(),
      out_method = v_method,
      out_latitude = p_latitude,
      out_longitude = p_longitude,
      out_accuracy_m = p_accuracy_m,
      out_distance_m = v_distance
  where id = v_shift.id
  returning * into v_shift;

  insert into public.clock_attempts (user_id, action, accepted, site_id, accuracy_m, distance_m, reason)
  values (v_uid, 'out', true, v_site.id, p_accuracy_m, v_distance,
          case when p_latitude is null then 'no_location' end);

  if p_latitude is null or p_longitude is null then
    perform public.flag_shift(v_shift.id, 'no_location', 'Clocked out without sharing a location.');
  elsif v_distance is not null and v_distance > v_site.radius_m + greatest(coalesce(p_accuracy_m, 0), 0) then
    perform public.flag_shift(v_shift.id, 'left_site',
      format('Clocked out %s from %s.',
             case when v_distance >= 1000 then round((v_distance / 1000)::numeric, 1) || ' km'
                  else round(v_distance) || ' m' end,
             v_site.name));
  end if;

  return jsonb_build_object('ok', true, 'shift_id', v_shift.id,
                            'clock_in_at', v_shift.clock_in_at, 'clock_out_at', v_shift.clock_out_at);
end;
$$;

-- Open shifts past the limit become "long_shift" flags. Runs hourly
-- when pg_cron is available, and whenever the attendance page loads.
create or replace function public.refresh_shift_flags()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_hours integer;
  v_tz    text;
  v_count integer := 0;
  r       record;
begin
  if auth.uid() is not null and not public.is_staff() then
    raise exception 'only reviewers and admins can refresh shift flags';
  end if;

  select long_shift_hours, timezone into v_hours, v_tz from public.attendance_settings;

  for r in
    select s.id, s.clock_in_at
    from public.shifts s
    where s.clock_out_at is null
      and s.clock_in_at < now() - make_interval(hours => v_hours)
      and not exists (select 1 from public.shift_flags f where f.shift_id = s.id and f.kind = 'long_shift')
  loop
    perform public.flag_shift(r.id, 'long_shift',
      format('Clocked in %s at %s and never clocked out. Confirm the end time.',
             to_char(r.clock_in_at at time zone v_tz, 'FMDay DD Mon'),
             to_char(r.clock_in_at at time zone v_tz, 'HH24:MI')));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Admins fix a shift's times. The old and new values and the reason
-- are kept, and the shift's open flags are closed as corrected.
create or replace function public.correct_shift(
  p_shift        uuid,
  p_clock_in_at  timestamptz,
  p_clock_out_at timestamptz,
  p_reason       text
)
returns public.shifts
language plpgsql security definer
set search_path = public
as $$
declare
  v_old public.shifts;
  v_new public.shifts;
begin
  if not public.is_admin() then
    raise exception 'only admins can correct recorded times';
  end if;
  if coalesce(length(btrim(p_reason)), 0) = 0 then
    raise exception 'say why the time is being corrected';
  end if;
  if p_clock_in_at is null then
    raise exception 'a shift needs a start time';
  end if;
  if p_clock_out_at is not null and p_clock_out_at <= p_clock_in_at then
    raise exception 'the end time must be after the start time';
  end if;
  if p_clock_in_at > now() or p_clock_out_at > now() then
    raise exception 'times cannot be in the future';
  end if;

  select * into v_old from public.shifts where id = p_shift for update;
  if v_old.id is null then
    raise exception 'shift not found';
  end if;

  update public.shifts
  set clock_in_at = p_clock_in_at, clock_out_at = p_clock_out_at
  where id = p_shift
  returning * into v_new;

  insert into public.shift_corrections (shift_id, changed_by, old_in, old_out, new_in, new_out, reason)
  values (p_shift, auth.uid(), v_old.clock_in_at, v_old.clock_out_at, p_clock_in_at, p_clock_out_at, btrim(p_reason));

  update public.shift_flags
  set resolved_at = now(), resolved_by = auth.uid(), resolution = 'corrected'
  where shift_id = p_shift and resolved_at is null;

  return v_new;
end;
$$;

create or replace function public.dismiss_shift_flag(p_flag uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'only reviewers and admins can dismiss flags';
  end if;
  update public.shift_flags
  set resolved_at = now(), resolved_by = auth.uid(), resolution = 'dismissed'
  where id = p_flag and resolved_at is null;
end;
$$;

-- ------------------------------------------------------------
-- Leave
-- ------------------------------------------------------------

create type public.leave_type as enum ('annual', 'sick', 'family');
create type public.leave_status as enum ('pending', 'approved', 'declined', 'cancelled');

create table public.leave_requests (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references public.profiles (user_id) on delete cascade,
  type             public.leave_type not null,
  start_date       date not null,
  end_date         date not null,
  days             integer not null default 0,
  note             text check (note is null or length(note) <= 1000),
  certificate_path text,
  certificate_name text,
  status           public.leave_status not null default 'pending',
  decided_by       uuid references public.profiles (user_id) on delete set null,
  decided_at       timestamptz,
  decision_note    text check (decision_note is null or length(decision_note) <= 1000),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (end_date >= start_date),
  check (end_date - start_date <= 92),
  check (certificate_path is null or certificate_path like user_id::text || '/%')
);

create index leave_requests_user_idx on public.leave_requests (user_id, start_date desc);
create index leave_requests_dates_idx on public.leave_requests (start_date, end_date);
create index leave_requests_pending_idx on public.leave_requests (created_at) where status = 'pending';

create trigger leave_requests_updated_at
  before update on public.leave_requests
  for each row execute function public.set_updated_at();

alter table public.leave_requests enable row level security;

create policy "leave: read own"
  on public.leave_requests for select
  using (user_id = auth.uid());

create policy "leave: staff read all"
  on public.leave_requests for select
  using (public.is_staff());

create policy "leave: internal users request for themselves"
  on public.leave_requests for insert
  with check (user_id = auth.uid() and public.is_internal_user() and status = 'pending');

-- Entitlement per type and year, and what is used or waiting.
create or replace function public.leave_balances(p_user uuid default null, p_year integer default null)
returns table (type public.leave_type, entitled integer, used integer, pending integer, remaining integer)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_user uuid := coalesce(p_user, auth.uid());
  v_year integer;
  v_rules public.attendance_settings;
begin
  if v_user is distinct from auth.uid() and not public.is_staff() then
    raise exception 'you can only see your own leave balance';
  end if;
  select * into v_rules from public.attendance_settings;
  v_year := coalesce(p_year, extract(year from now() at time zone v_rules.timezone)::integer);

  return query
  with ent(t, n) as (
    values ('annual'::public.leave_type, v_rules.annual_days),
           ('sick'::public.leave_type, v_rules.sick_days),
           ('family'::public.leave_type, v_rules.family_days)
  ),
  taken as (
    select r.type t,
           coalesce(sum(r.days) filter (where r.status = 'approved'), 0)::integer u,
           coalesce(sum(r.days) filter (where r.status = 'pending'), 0)::integer p
    from public.leave_requests r
    where r.user_id = v_user and extract(year from r.start_date) = v_year
    group by r.type
  )
  select ent.t, ent.n, coalesce(taken.u, 0), coalesce(taken.p, 0), ent.n - coalesce(taken.u, 0)
  from ent left join taken on taken.t = ent.t
  order by ent.t;
end;
$$;

-- A request is checked and counted by the database, not the form.
create or replace function public.prepare_leave_request()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_left integer;
  v_label text := case new.type when 'annual' then 'annual leave'
                                when 'sick' then 'sick leave'
                                else 'family responsibility leave' end;
begin
  if auth.uid() is not null and new.user_id is distinct from auth.uid() then
    raise exception 'You can only request leave for yourself.';
  end if;
  new.status := 'pending';
  new.decided_by := null;
  new.decided_at := null;
  new.decision_note := null;
  new.days := public.weekdays_between(new.start_date, new.end_date);

  if new.days = 0 then
    raise exception 'Pick at least one weekday. Weekends are not counted as leave.';
  end if;
  if new.type = 'sick' and new.days > 2 and new.certificate_path is null then
    raise exception 'Sick leave of more than two days needs a medical certificate.';
  end if;
  if exists (
    select 1 from public.leave_requests r
    where r.user_id = new.user_id and r.status in ('pending', 'approved')
      and daterange(r.start_date, r.end_date, '[]') && daterange(new.start_date, new.end_date, '[]')
  ) then
    raise exception 'You already have leave booked on some of these days.';
  end if;

  select b.remaining - b.pending into v_left
  from public.leave_balances(new.user_id, extract(year from new.start_date)::integer) b
  where b.type = new.type;

  if new.days > v_left then
    raise exception 'This is % working days, and you have % days of % left.', new.days, greatest(v_left, 0), v_label;
  end if;
  return new;
end;
$$;

create trigger leave_requests_prepare
  before insert on public.leave_requests
  for each row execute function public.prepare_leave_request();

create or replace function public.notify_leave_requested()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  -- Every reviewer and admin except the person asking (staff take leave too).
  insert into public.notifications (user_id, type, payload, email)
  select p.user_id, 'leave_requested', jsonb_build_object(
      'leave_id', new.id,
      'leave_type', new.type,
      'start_date', new.start_date,
      'end_date', new.end_date,
      'days', new.days,
      'has_certificate', new.certificate_path is not null,
      'employee_name', (select coalesce(nullif(full_name, ''), email) from public.profiles where user_id = new.user_id)
    ), false
  from public.profiles p
  where p.role in ('reviewer', 'admin') and p.user_id <> new.user_id;
  return new;
end;
$$;

create trigger leave_requests_notify
  after insert on public.leave_requests
  for each row execute function public.notify_leave_requested();

create or replace function public.decide_leave(p_request uuid, p_approve boolean, p_note text default null)
returns public.leave_requests
language plpgsql security definer
set search_path = public
as $$
declare
  v_req public.leave_requests;
begin
  if not public.is_staff() then
    raise exception 'only reviewers and admins can decide leave';
  end if;

  select * into v_req from public.leave_requests where id = p_request for update;
  if v_req.id is null then
    raise exception 'leave request not found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'this request was already %', v_req.status;
  end if;
  if v_req.user_id = auth.uid() then
    raise exception 'someone else has to decide your own leave';
  end if;
  if not p_approve and coalesce(length(btrim(p_note)), 0) = 0 then
    raise exception 'say why the request is declined';
  end if;

  update public.leave_requests
  set status = case when p_approve then 'approved'::public.leave_status else 'declined'::public.leave_status end,
      decided_by = auth.uid(),
      decided_at = now(),
      decision_note = nullif(btrim(p_note), '')
  where id = p_request
  returning * into v_req;

  insert into public.notifications (user_id, type, payload)
  values (
    v_req.user_id,
    'leave_decided',
    jsonb_build_object(
      'leave_id', v_req.id,
      'leave_type', v_req.type,
      'start_date', v_req.start_date,
      'end_date', v_req.end_date,
      'days', v_req.days,
      'decision', v_req.status,
      'decision_note', v_req.decision_note
    )
  );
  return v_req;
end;
$$;

create or replace function public.cancel_leave(p_request uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  update public.leave_requests
  set status = 'cancelled'
  where id = p_request and user_id = auth.uid() and status = 'pending';
  if not found then
    raise exception 'only your own pending requests can be cancelled';
  end if;
end;
$$;

-- Sick certificates: a private bucket, one folder per person.
insert into storage.buckets (id, name, public)
values ('leave-certificates', 'leave-certificates', false)
on conflict (id) do nothing;

create policy "leave certificates: owner uploads to own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'leave-certificates'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.is_internal_user()
  );

create policy "leave certificates: owner reads own"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'leave-certificates'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "leave certificates: staff read all"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'leave-certificates' and public.is_staff());

-- ------------------------------------------------------------
-- Daily summary of open flags for admins who asked for it.
-- ------------------------------------------------------------

create or replace function public.send_flagged_shift_summary()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_open  integer;
  v_lines jsonb;
  v_sent  integer;
begin
  perform public.refresh_shift_flags();

  select count(*),
         coalesce(jsonb_agg(jsonb_build_object(
           'employee_name', coalesce(nullif(p.full_name, ''), p.email),
           'note', f.note) order by f.created_at), '[]'::jsonb)
  into v_open, v_lines
  from public.shift_flags f
  join public.shifts s on s.id = f.shift_id
  join public.profiles p on p.user_id = s.user_id
  where f.resolved_at is null;

  if v_open = 0 then
    return 0;
  end if;

  insert into public.notifications (user_id, type, payload)
  select sp.user_id, 'flagged_shifts_summary',
         jsonb_build_object('count', v_open, 'items', v_lines)
  from public.staff_preferences sp
  join public.profiles p on p.user_id = sp.user_id
  where sp.email_flagged_shifts and p.role in ('reviewer', 'admin');

  get diagnostics v_sent = row_count;
  return v_sent;
end;
$$;

-- Schedule with pg_cron when the project has it: hourly long-shift
-- check, and the summary at 07:00 SAST (05:00 UTC).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('attendance-long-shifts', '7 * * * *', 'select public.refresh_shift_flags()');
    perform cron.schedule('attendance-daily-summary', '0 5 * * *', 'select public.send_flagged_shift_summary()');
  end if;
end;
$$;

-- New tables reach the app live.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.shifts;
    alter publication supabase_realtime add table public.leave_requests;
  end if;
end;
$$;

-- ------------------------------------------------------------
-- EXECUTE grants, following migration 06: trigger and internal
-- functions are not callable through the API at all.
-- ------------------------------------------------------------

revoke execute on function public.qr_code_for(uuid, bigint) from public, anon, authenticated;
revoke execute on function public.flag_shift(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.send_flagged_shift_summary() from public, anon, authenticated;
revoke execute on function public.prepare_leave_request() from public, anon, authenticated;
revoke execute on function public.notify_leave_requested() from public, anon, authenticated;
revoke execute on function public.stamp_attendance_settings() from public, anon, authenticated;

revoke execute on function public.clock_in(double precision, double precision, double precision, text, uuid) from public, anon;
revoke execute on function public.clock_out(double precision, double precision, double precision, text) from public, anon;
revoke execute on function public.kiosk_code(uuid) from public, anon;
revoke execute on function public.refresh_shift_flags() from public, anon;
revoke execute on function public.correct_shift(uuid, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.dismiss_shift_flag(uuid) from public, anon;
revoke execute on function public.leave_balances(uuid, integer) from public, anon;
revoke execute on function public.decide_leave(uuid, boolean, text) from public, anon;
revoke execute on function public.cancel_leave(uuid) from public, anon;

grant execute on function public.clock_in(double precision, double precision, double precision, text, uuid) to authenticated;
grant execute on function public.clock_out(double precision, double precision, double precision, text) to authenticated;
grant execute on function public.kiosk_code(uuid) to authenticated;
grant execute on function public.refresh_shift_flags() to authenticated;
grant execute on function public.correct_shift(uuid, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.dismiss_shift_flag(uuid) to authenticated;
grant execute on function public.leave_balances(uuid, integer) to authenticated;
grant execute on function public.decide_leave(uuid, boolean, text) to authenticated;
grant execute on function public.cancel_leave(uuid) to authenticated;
