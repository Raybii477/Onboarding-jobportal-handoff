export type UserRole = "candidate" | "employee" | "reviewer" | "admin";
export type PostingVisibility = "public" | "internal" | "both";
export type PostingStatus = "draft" | "open" | "closed";
export type ApplicationStage =
  | "applied"
  | "screening"
  | "interview"
  | "offer"
  | "hired"
  | "rejected";
export type CaseStatus = "in_progress" | "complete";
export type SubmissionStatus =
  | "pending"
  | "submitted"
  | "approved"
  | "rejected"
  | "resubmit_requested";
export type NotificationType =
  | "application_received"
  | "stage_changed"
  | "onboarding_created"
  | "document_decision"
  | "case_complete"
  | "new_application"
  | "document_submitted"
  | "staff_message"
  | "leave_requested"
  | "leave_decided"
  | "shift_flagged"
  | "flagged_shifts_summary";

export interface Profile {
  user_id: string;
  role: UserRole;
  department: string | null;
  full_name: string;
  email: string;
}

type PersonRef = Pick<Profile, "full_name" | "email">;

export interface JobPosting {
  id: string;
  title: string;
  description: string;
  department: string | null;
  visibility: PostingVisibility;
  status: PostingStatus;
  created_by: string;
  created_at: string;
}

export interface Application {
  id: string;
  applicant_id: string;
  posting_id: string;
  resume_file_path: string | null;
  stage: ApplicationStage;
  referred_by: string | null;
  created_at: string;
  updated_at?: string;
  job_postings?: Pick<JobPosting, "title" | "department"> | null;
  profiles?: PersonRef | null;
}

export interface ApplicationEvent {
  id: string;
  application_id: string;
  kind: "applied" | "stage_changed";
  from_stage: ApplicationStage | null;
  to_stage: ApplicationStage | null;
  actor_id: string | null;
  created_at: string;
  actor?: PersonRef | null;
  applications?: {
    profiles?: PersonRef | null;
    job_postings?: Pick<JobPosting, "title"> | null;
  } | null;
}

export interface ApplicationNote {
  id: string;
  application_id: string;
  author_id: string;
  body: string;
  created_at: string;
  profiles?: PersonRef | null;
}

export interface OnboardingCase {
  id: string;
  new_hire_profile_id: string;
  source_application_id: string | null;
  status: CaseStatus;
  created_at: string;
  profiles?: PersonRef | null;
}

export interface DocumentType {
  id: string;
  name: string;
  description: string;
  required: boolean;
  sort_order: number;
}

/** One uploaded file. Several may be active on the same submission;
 *  earlier attempts are kept with `superseded_at` set. */
export interface DocumentFile {
  id: string;
  submission_id: string;
  file_path: string;
  file_name: string;
  file_size: number | null;
  content_type: string | null;
  uploaded_by: string | null;
  uploaded_at: string;
  superseded_at: string | null;
}

export interface DocumentSubmission {
  id: string;
  case_id: string;
  document_type_id: string;
  /** Pointer to the most recent file; the full set lives in document_files. */
  file_path: string | null;
  status: SubmissionStatus;
  reviewer_id: string | null;
  reviewer_notes: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  document_types?: DocumentType;
  document_files?: DocumentFile[];
}

export interface AppNotification {
  id: string;
  user_id: string;
  type: NotificationType;
  payload: Record<string, string | null>;
  created_at: string;
  read_at: string | null;
}

export function activeFiles(s: DocumentSubmission): DocumentFile[] {
  return (s.document_files ?? [])
    .filter((f) => !f.superseded_at)
    .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
}

export function supersededFiles(s: DocumentSubmission): DocumentFile[] {
  return (s.document_files ?? [])
    .filter((f) => f.superseded_at)
    .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
}

/** Every stage, in pipeline order. */
export const STAGES: ApplicationStage[] = [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
];

/** The forward path a candidate sees; "rejected" leaves it. */
export const PROGRESS_STAGES: ApplicationStage[] = [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
];

export const STAGE_LABEL: Record<ApplicationStage, string> = {
  applied: "Applied",
  screening: "Screening",
  interview: "Interview",
  offer: "Offer",
  hired: "Hired",
  rejected: "Rejected",
};

/** Stage colours: mid-lightness hues that also read on the dark theme. */
export const STAGE_COLOR: Record<ApplicationStage, string> = {
  applied: "#64748B",
  screening: "#6366F1",
  interview: "#8B5CF6",
  offer: "#D97706",
  hired: "#10B981",
  rejected: "#EF4444",
};

// ---------------------------------------------------------------
// Attendance and leave (migration 10)
// ---------------------------------------------------------------

export interface WorkSite {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radius_m: number;
  active: boolean;
}

export interface AttendanceSettings {
  max_accuracy_m: number;
  require_qr: boolean;
  long_shift_hours: number;
  late_after: string; // "08:15:00"
  overtime_after_hours: number;
  timezone: string;
  annual_days: number;
  sick_days: number;
  family_days: number;
  updated_at: string;
}

export type ClockMethod = "gps" | "qr";

export interface Shift {
  id: string;
  user_id: string;
  site_id: string | null;
  clock_in_at: string;
  clock_out_at: string | null;
  in_method: ClockMethod;
  in_accuracy_m: number | null;
  in_distance_m: number | null;
  out_accuracy_m: number | null;
  out_distance_m: number | null;
  work_sites?: { name: string } | null;
  profiles?: { full_name: string | null; email: string } | null;
}

export type ShiftFlagKind = "poor_gps" | "long_shift" | "left_site" | "no_location";

export interface ShiftFlag {
  id: string;
  shift_id: string;
  kind: ShiftFlagKind;
  note: string;
  created_at: string;
  resolved_at: string | null;
  resolution: "corrected" | "dismissed" | null;
  shifts?: Shift | null;
}

export interface ShiftCorrection {
  id: string;
  shift_id: string;
  old_in: string;
  old_out: string | null;
  new_in: string;
  new_out: string | null;
  reason: string;
  created_at: string;
}

export type LeaveType = "annual" | "sick" | "family";
export type LeaveStatus = "pending" | "approved" | "declined" | "cancelled";

export interface LeaveRequest {
  id: string;
  user_id: string;
  type: LeaveType;
  start_date: string;
  end_date: string;
  days: number;
  note: string | null;
  certificate_path: string | null;
  certificate_name: string | null;
  status: LeaveStatus;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  profiles?: { full_name: string | null; email: string } | null;
}

export interface LeaveBalance {
  type: LeaveType;
  entitled: number;
  used: number;
  pending: number;
  remaining: number;
}

export const LEAVE_LABEL: Record<LeaveType, string> = {
  annual: "Annual leave",
  sick: "Sick leave",
  family: "Family responsibility",
};
