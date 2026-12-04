import 'server-only';
import { getDb } from '@resume-studio/db';
import { createSdkMcpClient, createTremplinClient } from '@resume-studio/mcp';
import { createServices, envFromProcess, type Services } from '@resume-studio/services';

const g = globalThis as unknown as { __rsServices?: Promise<Services> };

/** Process-wide service container (survives dev hot reloads). */
export function getServices(): Promise<Services> {
  g.__rsServices ??= getDb().then((h) =>
    createServices(h.db, envFromProcess(), undefined, {
      mcp: { client: createSdkMcpClient() },
      tremplin: { client: createTremplinClient() },
    }),
  );
  return g.__rsServices;
}
