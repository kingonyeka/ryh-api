/**
 * Every staff permission on the platform, grouped by the admin section it unlocks. Staff get
 * permissions through roles (managed in identity); each service checks them on its
 * /v1/admin/* routes with requirePermission('…').
 *
 * Adding a permission for a new admin screen: add it here, use it in the service. The super
 * admin role holds every permission automatically, including new ones.
 */
export const PERMISSIONS = {
  // identity: the team and roles
  'staff:read': { area: 'Team', label: 'View staff, roles and permissions' },
  'staff:manage': { area: 'Team', label: 'Invite, edit and deactivate staff; reset their 2FA' },
  'roles:manage': { area: 'Team', label: 'Create, edit and delete roles' },

  // identity: members
  'members:read': { area: 'Members', label: 'View members and their profiles' },
  'members:manage': { area: 'Members', label: 'Disable and re-enable member accounts' },

  // consultation
  'consultations:read': { area: 'Consultations', label: 'View consultations and intake forms' },
  'consultations:manage': { area: 'Consultations', label: 'Book, reschedule and cancel' },
  'clinicians:manage': { area: 'Consultations', label: 'Manage clinicians and their schedules' },
  'visits:conduct': {
    area: 'Consultations',
    label: 'Run video visits: join, admit from the waiting room, end',
  },
  'consultation_plans:manage': {
    area: 'Consultations',
    label: 'Write and update consultation plans',
  },

  // commerce
  'products:manage': { area: 'Shop & payments', label: 'Manage products, plans and prices' },
  'orders:read': { area: 'Shop & payments', label: 'View orders, payments and subscriptions' },
  'orders:refund': { area: 'Shop & payments', label: 'Refund payments, cancel subscriptions' },

  // coaching
  'programs:manage': {
    area: '12-week program',
    label: 'Manage weeks, lessons, assignments, quizzes and cohorts',
  },
  'enrolments:read': { area: '12-week program', label: 'View enrolments and progress' },
  'enrolments:manage': { area: '12-week program', label: 'Enrol, pause and remove members' },
  'coaching:teach': {
    area: '12-week program',
    label: 'Run live classes and review assignments',
  },

  // video
  'videos:manage': { area: 'Videos', label: 'Upload, edit and publish videos' },
  'video_access:manage': { area: 'Videos', label: 'Grant or remove access to premium videos' },

  // comms
  'notifications:read': { area: 'Notifications', label: 'View sent emails, texts and failures' },
  'notifications:send': { area: 'Notifications', label: 'Send announcements to members' },

  // platform
  'content:manage': { area: 'Site', label: 'Edit site content' },
  'settings:manage': { area: 'Site', label: 'Change settings and feature flags' },
  'audit:read': { area: 'Site', label: 'View the audit log' },
} as const satisfies Record<string, { area: string; label: string }>;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** A role that holds this grants every permission, now and in future (the super admin role). */
export const ALL_PERMISSIONS_WILDCARD = '*';

export const isPermission = (value: string): value is Permission => value in PERMISSIONS;

/** A role's stored permissions → the permissions it actually grants ('*' → all of them). */
export function expandPermissions(stored: readonly string[]): Permission[] {
  if (stored.includes(ALL_PERMISSIONS_WILDCARD)) return [...ALL_PERMISSIONS];
  return [...new Set(stored.filter(isPermission))].sort();
}
