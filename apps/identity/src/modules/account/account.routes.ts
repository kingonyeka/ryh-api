import { Router } from 'express';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import { changePasswordSchema, updateProfileSchema } from './account.schemas';
import type { AccountService } from './account.service';
import type { PasswordChangeService } from './password-change.service';
import { photoUpload } from './photo-upload';
import type { PhotoService } from './photo.service';

export interface AccountRouterDeps {
  account: AccountService;
  photos: PhotoService;
  passwords: PasswordChangeService;
  verifier: TokenVerifier;
}

/** Profile & settings: Profile and Security tabs. Every route needs a signed-in member. */
export function accountRouter({ account, photos, passwords, verifier }: AccountRouterDeps): Router {
  const router = Router();
  router.use('/v1/account', authenticate(verifier));

  /** GET /v1/account/me — the signed-in member, with address, emergency contact and photo. */
  router.get('/v1/account/me', async (req, res) => {
    res.json(await account.me(getPrincipal(req).id));
  });

  /** PATCH /v1/account/profile — "Save changes" (name, time zone, address, emergency contact). */
  router.patch('/v1/account/profile', async (req, res) => {
    const input = parse(updateProfileSchema, req.body);
    res.json(await account.updateProfile(getPrincipal(req).id, input));
  });

  /** PUT /v1/account/photo — "Save photo" (multipart/form-data, field "photo", up to 5 MB). */
  router.put('/v1/account/photo', photoUpload(), async (req, res) => {
    res.json(await photos.replace(getPrincipal(req).id, req.file!.buffer));
  });

  /** DELETE /v1/account/photo — "Remove photo". */
  router.delete('/v1/account/photo', async (req, res) => {
    res.json(await photos.remove(getPrincipal(req).id));
  });

  /** POST /v1/account/photo/undo — "Undo" on the "Profile photo updated" toast. */
  router.post('/v1/account/photo/undo', async (req, res) => {
    res.json(await photos.undo(getPrincipal(req).id));
  });

  /** POST /v1/account/password — Security → "Update password". Other devices are signed out. */
  router.post('/v1/account/password', async (req, res) => {
    const input = parse(changePasswordSchema, req.body);
    const { id, sessionId } = getPrincipal(req);
    res.json(await passwords.change(id, sessionId, input));
  });

  return router;
}
