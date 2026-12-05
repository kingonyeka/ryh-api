import { ALL_EVENT_TYPES } from './events';
import {
  FileScannedV1,
  NotificationSentV1,
  UserRegisteredV1,
  UserSignedInV1,
  VideoAccessGrantedV1,
  VideoReadyV1,
  VideoUploadedV1,
} from './schemas';

describe('event catalogue', () => {
  it('has no duplicate event types across producers', () => {
    expect(new Set(ALL_EVENT_TYPES).size).toBe(ALL_EVENT_TYPES.length);
  });

  it('uses the <entity>.<past_tense_action> naming convention', () => {
    for (const type of ALL_EVENT_TYPES) expect(type).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
  });
});

describe('payload schemas', () => {
  it('accepts valid Phase 0 payloads', () => {
    expect(UserRegisteredV1.parse({ userId: 'usr_1', kind: 'patient', source: 'booking' })).toBeTruthy();
    expect(
      UserSignedInV1.parse({ userId: 'usr_1', sessionId: 'ses_1', method: 'magic_link_sms' }),
    ).toBeTruthy();
    expect(
      NotificationSentV1.parse({
        notificationId: 'ntf_1',
        channel: 'email',
        template: 'booking_confirmed',
        recipientId: 'usr_1',
      }),
    ).toBeTruthy();
    expect(FileScannedV1.parse({ fileId: 'fil_1', result: 'clean' })).toBeTruthy();
    expect(
      VideoUploadedV1.parse({
        videoId: 'vid_1',
        vimeoVideoId: '123456',
        kind: 'content',
        accessTier: 'premium',
      }),
    ).toBeTruthy();
    expect(
      VideoReadyV1.parse({
        videoId: 'vid_1',
        vimeoVideoId: '123456',
        kind: 'ad',
        accessTier: 'free',
      }),
    ).toBeTruthy();
    expect(
      VideoAccessGrantedV1.parse({
        entitlementId: 'ent_1',
        userId: 'usr_1',
        videoId: 'vid_1',
        purchaseId: 'pur_1',
      }),
    ).toBeTruthy();
  });

  it('rejects unknown enum values', () => {
    expect(() => UserSignedInV1.parse({ userId: 'u', sessionId: 's', method: 'sso' })).toThrow();
  });
});
