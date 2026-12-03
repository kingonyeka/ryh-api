/** Who is calling: a client (patient), a staff member, or another service. */
export type ActorType = 'client' | 'staff' | 'service';

/**
 * The verified caller, attached to req.auth by authenticate().
 * Permissions are strings like 'orders:refund' or 'consultations:read'.
 */
export interface Principal {
  id: string;
  type: ActorType;
  /** Identity session this token belongs to; lets us revoke one device. */
  sessionId?: string;
  permissions: ReadonlySet<string>;
  /** Unique token ID (jti), useful in audit logs. */
  tokenId: string;
  /** The member's email (client tokens), e.g. for payment receipts. Not for authorisation. */
  email?: string;
  /** The member's full name (client tokens), e.g. on a PDF. Not for authorisation. */
  name?: string;
}

/** Custom claims we put in every access token, next to the standard ones. */
export interface AccessTokenClaims {
  typ: ActorType;
  sid?: string;
  perms: string[];
  email?: string;
  name?: string;
}

export const ACCESS_TOKEN_ALGORITHM = 'ES256';
