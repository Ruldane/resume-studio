import { SESSION_COOKIE } from '@resume-studio/services';
import { NextResponse } from 'next/server';
import { readJson, route } from '@/server/api';
import { sessionCookieOptions } from '@/server/session';

export const POST = route(
  async ({ req, services }) => {
    const body = (await readJson(req)) as { email: string; password: string };
    await services.auth.setupOwner(body as never);
    const s = await services.auth.login({ email: body.email, password: body.password });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, s.token, sessionCookieOptions(s.maxAgeSeconds));
    return res;
  },
  { auth: false },
);
