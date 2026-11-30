import { sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { getServices } from '@/server/services';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const s = await getServices();
    await s.db.execute(sql`select 1`);
    return NextResponse.json({ status: 'ok', db: 'ok', time: new Date().toISOString() });
  } catch {
    return NextResponse.json({ status: 'degraded', db: 'unavailable' }, { status: 503 });
  }
}
