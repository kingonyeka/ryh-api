/**
 * Who is calling. Built from a verified access token; never from request headers alone.
 * - patient: a client of the practice
 * - staff:   physicians, editors, finance, support, admins (roles come from the permission matrix)
 * - service: another microservice calling with a short-lived service token
 */
export type PrincipalKind = 'patient' | 'staff' | 'service';

export interface Principal {
  sub: string;
  kind: PrincipalKind;
  roles: string[];
  permissions: string[];
  sessionId?: string;
}

/**
 * Permission names follow `<resource>:<action>`, matching the admin matrix (AD·16).
 * Keep this list in sync with docs/architecture/permissions.md.
 */
export const Permissions = {
  PatientsRead: 'patients:read',
  ClinicalRead: 'clinical:read',
  PatientsMessage: 'patients:message',
  ConsultationsReadAll: 'consultations:read_all',
  ConsultationsManage: 'consultations:manage',
  RecordingsPublish: 'recordings:publish',
  ReportsApprove: 'reports:approve',
  TransactionsRead: 'transactions:read',
  RefundsIssue: 'refunds:issue',
  CoursesEdit: 'courses:edit',
  AssignmentsReview: 'assignments:review',
  CoursesPublish: 'courses:publish',
  TeamManage: 'team:manage',
  SettingsManage: 'settings:manage',
  AuditRead: 'audit:read',
} as const;

export type Permission = (typeof Permissions)[keyof typeof Permissions];
