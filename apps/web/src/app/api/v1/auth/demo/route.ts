import { SESSION_COOKIE } from '@resume-studio/services';
import { NextResponse } from 'next/server';
import { route } from '@/server/api';
import { sessionCookieOptions } from '@/server/session';

export const POST = route(
  async ({ services }) => {
    const s = await services.auth.enterDemo();
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, s.token, sessionCookieOptions(s.maxAgeSeconds));
    return res;
  },
  { auth: false },
);
