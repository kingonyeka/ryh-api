import type { User } from '../../db/schema';

/** Turns a storage key into a public photo URL (FileStorage.publicUrl). */
export type PhotoUrl = (key: string) => string;

/** The user as the frontend sees it. Never includes password data or internal fields. */
export interface PublicUser {
  id: string;
  fullName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  emailVerified: boolean;
  phoneVerified: boolean;
  /** Profile photo, or null (the frontend shows initials). */
  avatarUrl: string | null;
  timeZone: string;
  /** "Patient since Nov 2026". */
  createdAt: Date;
}

/** "Tolu Adebayo" → { firstName: 'Tolu', lastName: 'Adebayo' }, for accounts made before the split. */
export function splitFullName(fullName: string) {
  const [first = '', ...rest] = fullName.trim().split(/\s+/);
  return { firstName: first, lastName: rest.join(' ') };
}

export function toPublicUser(user: User, photoUrl?: PhotoUrl): PublicUser {
  const derived = splitFullName(user.fullName);
  return {
    id: user.id,
    fullName: user.fullName,
    firstName: user.firstName ?? derived.firstName,
    lastName: user.lastName ?? derived.lastName,
    email: user.email,
    phone: user.phone,
    emailVerified: user.emailVerifiedAt !== null,
    phoneVerified: user.phoneVerifiedAt !== null,
    avatarUrl: user.avatarKey && photoUrl ? photoUrl(user.avatarKey) : null,
    timeZone: user.timeZone,
    createdAt: user.createdAt,
  };
}
