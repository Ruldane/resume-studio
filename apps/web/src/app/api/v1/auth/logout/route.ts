import { SESSION_COOKIE } from '@resume-studio/services';
import { NextResponse } from 'next/server';
import { route } from '@/server/api';

export const POST = route(
  async ({ req, services }) => {
    await services.auth.logout(req.cookies.get(SESSION_COOKIE)?.value);
    const res = NextResponse.json({ ok: true });
    res.cookies.delete(SESSION_COOKIE);
    return res;
  },
  { auth: false },
);
