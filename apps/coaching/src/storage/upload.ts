import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError, badRequest } from '@ryh/http';
import { MAX_UPLOAD_BYTES } from './private-files';

const upload = multer({
  // Kept in memory only long enough to check and store; never written to the server's disk.
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 2, parts: 3 },
});

/** One file from the multipart field "file", up to 10 MB, as req.file. */
export function fileUpload(): RequestHandler {
  const single = upload.single('file');
  return (req, res, next) => {
    single(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, 'file_too_large', 'Upload a file up to 10 MB'));
        }
        return next(badRequest('Send one file in the "file" field', undefined, 'file_missing'));
      }
      if (err) return next(err);
      if (!req.file) {
        return next(badRequest('Send one file in the "file" field', undefined, 'file_missing'));
      }
      next();
    });
  };
}
