import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError, badRequest } from '@ryh/http';
import { MAX_PHOTO_BYTES } from './photo.service';

const upload = multer({
  // Kept in memory only long enough to process; never written to the server's disk.
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 0, parts: 2 },
});

/**
 * Reads one file from the multipart field "photo" into req.file, and turns upload problems
 * into the API's usual error format (413 photo_too_large, 400 photo_missing).
 */
export function photoUpload(): RequestHandler {
  const single = upload.single('photo');
  return (req, res, next) => {
    single(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, 'photo_too_large', 'Use a photo smaller than 5 MB'));
        }
        return next(badRequest('Send one photo in the "photo" field', undefined, 'photo_missing'));
      }
      if (err) return next(err);
      if (!req.file) {
        return next(badRequest('Send one photo in the "photo" field', undefined, 'photo_missing'));
      }
      next();
    });
  };
}
