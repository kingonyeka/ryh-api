import { z } from 'zod';

/**
 * Payload schemas for Phase 0 events. Payloads carry IDs and non-sensitive facts only;
 * consumers that need health data fetch it from the owning service with their own
 * permissions (architecture doc, section 5).
 */
export const UserRegisteredV1 = z.object({
  userId: z.string().min(1),
  kind: z.enum(['patient', 'staff']),
  source: z.enum(['booking', 'checkout', 'invite', 'admin']),
});

export const UserSignedInV1 = z.object({
  userId: z.string().min(1),
  sessionId: z.string().min(1),
  method: z.enum(['magic_link_sms', 'password', 'staff_email_code']),
});

export const RoleChangedV1 = z.object({
  userId: z.string().min(1),
  roles: z.array(z.string()),
  changedBy: z.string().min(1),
});

export const NotificationSentV1 = z.object({
  notificationId: z.string().min(1),
  channel: z.enum(['email', 'sms', 'push', 'in_app']),
  template: z.string().min(1),
  recipientId: z.string().min(1),
});

export const FileScannedV1 = z.object({
  fileId: z.string().min(1),
  result: z.enum(['clean', 'infected', 'error']),
});

export const VideoUploadedV1 = z.object({
  videoId: z.string().min(1),
  vimeoVideoId: z.string().min(1),
  kind: z.enum(['content', 'ad']),
  accessTier: z.enum(['free', 'premium']),
});

export const VideoReadyV1 = z.object({
  videoId: z.string().min(1),
  vimeoVideoId: z.string().min(1),
  kind: z.enum(['content', 'ad']),
  accessTier: z.enum(['free', 'premium']),
});

export const VideoAccessGrantedV1 = z.object({
  entitlementId: z.string().min(1),
  userId: z.string().min(1),
  videoId: z.string().min(1),
  purchaseId: z.string().min(1),
});

export type UserRegisteredV1 = z.infer<typeof UserRegisteredV1>;
export type UserSignedInV1 = z.infer<typeof UserSignedInV1>;
export type RoleChangedV1 = z.infer<typeof RoleChangedV1>;
export type NotificationSentV1 = z.infer<typeof NotificationSentV1>;
export type FileScannedV1 = z.infer<typeof FileScannedV1>;
export type VideoUploadedV1 = z.infer<typeof VideoUploadedV1>;
export type VideoReadyV1 = z.infer<typeof VideoReadyV1>;
export type VideoAccessGrantedV1 = z.infer<typeof VideoAccessGrantedV1>;
