import 'server-only';
import { SESSION_COOKIE } from '@resume-studio/services';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getServices } from './services';

export const getSessionActor = cache(async () => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const s = await getServices();
  return s.auth.resolveSession(token);
});

export async function requireActor() {
  const actor = await getSessionActor();
  if (!actor) redirect('/login');
  return actor;
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: (process.env.APP_BASE_URL ?? '').startsWith('https://'),
    path: '/',
    maxAge: maxAgeSeconds,
  };
}
