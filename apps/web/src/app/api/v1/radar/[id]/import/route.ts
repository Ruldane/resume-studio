import { readJson, route } from '@/server/api';

/**
 * Body: { mode: 'paste' | 'urls', text }. `paste`: postings separated by a line containing only `---`;
 * `urls`: one URL per line. Always 200 with per-item results; never fails the whole batch for one posting.
 */
export const POST = route(async ({ req, actor, services, params }) =>
  services.radar.bulkImport(actor, params.id!, (await readJson(req)) as never),
);
