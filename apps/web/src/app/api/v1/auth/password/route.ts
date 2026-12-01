import { DomainError } from '@resume-studio/domain';
import { SESSION_COOKIE } from '@resume-studio/services';
import { readJson, route } from '@/server/api';

/** Change the signed-in user's password. Other sessions of this user are signed out. */
export const POST = route(async ({ req, actor, services }) => {
  if (actor.kind !== 'user')
    throw new DomainError('forbidden', 'Only a signed-in person can change a password.');
  const body = (await readJson(req)) as { currentPassword: string; newPassword: string };
  const token = req.cookies.get(SESSION_COOKIE)?.value ?? '';
  return services.auth.changePassword(actor.id, token, body);
});
