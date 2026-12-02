import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import sharp from 'sharp';
import { AppError, badRequest } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { users, type IdentitySchema } from '../../db/schema';
import { randomToken } from '../../shared/crypto';
import type { FileStorage } from '../../storage/file-storage';
import type { AccountService } from './account.service';

/** From the screen: "JPG, PNG … up to 5 MB". */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
/** Saved size: sharp on retina screens, small enough to load fast everywhere. */
export const PHOTO_SIZE = 512;
/** Anything bigger is refused before decoding (protects the server from "image bombs"). */
const MAX_INPUT_PIXELS = 40_000_000;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

const notAnImage = () =>
  new AppError(
    415,
    'photo_unsupported',
    'Use a JPG, PNG or WebP photo. HEIC photos need converting first.',
  );

/**
 * Profile photos. Every upload is checked, auto-rotated, cropped to a 512×512 square, saved as
 * WebP and stripped of hidden data (camera details, GPS location) before it is stored.
 * The previous photo is kept until the next change, so "Undo" can bring it back.
 */
export class PhotoService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly storage: FileStorage,
    private readonly account: AccountService,
    private readonly logger: Logger,
  ) {}

  /** "Save photo". */
  async replace(userId: string, upload: Buffer) {
    const user = await this.account.activeUser(userId);
    const photo = await processPhoto(upload);
    const key = `avatars/${userId}/${randomToken(12)}.webp`;
    await this.storage.put(key, photo, 'image/webp');

    try {
      await this.db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ avatarKey: key, previousAvatarKey: user.avatarKey })
          .where(eq(users.id, userId));
        await this.account.announce(tx, userId, ['avatar']);
      });
    } catch (err) {
      await this.discard(key);
      throw err;
    }

    // The photo from two changes ago can no longer be undone to.
    if (user.previousAvatarKey) await this.discard(user.previousAvatarKey);
    return this.account.me(userId);
  }

  /** "Remove photo". Kept as the previous photo, so this can be undone too. */
  async remove(userId: string) {
    const user = await this.account.activeUser(userId);
    if (!user.avatarKey) return this.account.me(userId);

    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ avatarKey: null, previousAvatarKey: user.avatarKey })
        .where(eq(users.id, userId));
      await this.account.announce(tx, userId, ['avatar']);
    });
    if (user.previousAvatarKey) await this.discard(user.previousAvatarKey);
    return this.account.me(userId);
  }

  /** "Undo" on the "Profile photo updated" toast: swaps back to the previous photo. */
  async undo(userId: string) {
    const user = await this.account.activeUser(userId);
    if (!user.previousAvatarKey && !user.avatarKey) {
      throw badRequest('There is no earlier photo to go back to.', undefined, 'nothing_to_undo');
    }
    if (!user.previousAvatarKey && user.avatarKey) {
      // The first photo ever: undo means no photo again.
      return this.remove(userId);
    }

    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ avatarKey: user.previousAvatarKey, previousAvatarKey: user.avatarKey })
        .where(eq(users.id, userId));
      await this.account.announce(tx, userId, ['avatar']);
    });
    return this.account.me(userId);
  }

  /** A storage failure while cleaning up must not fail the request; the file is just left over. */
  private async discard(key: string) {
    try {
      await this.storage.delete(key);
    } catch (err) {
      this.logger.warn({ err, key }, 'could not delete an old profile photo');
    }
  }
}

/** Validates the upload is a real image (not just named .jpg) and makes the stored version. */
export async function processPhoto(upload: Buffer): Promise<Buffer> {
  try {
    const image = sharp(upload, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
    const { format } = await image.metadata();
    if (!format || !ALLOWED_FORMATS.has(format)) throw notAnImage();
    return await image
      .rotate()
      .resize(PHOTO_SIZE, PHOTO_SIZE, { fit: 'cover', position: 'attention' })
      .webp({ quality: 82 })
      .toBuffer();
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw notAnImage();
  }
}
