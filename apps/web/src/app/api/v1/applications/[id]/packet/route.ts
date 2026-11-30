import { readJson, route } from '@/server/api';

/** Checklist of what the packet would contain, with per-item state and findings, plus earlier packets. */
export const GET = route(async ({ req, actor, services, params }) => {
  const letter = new URL(req.url).searchParams.get('letter');
  const [preflight, packets] = await Promise.all([
    services.copilot.packet.preflight(actor, params.id!, {
      includeLetter: letter === null ? undefined : letter !== '0',
    }),
    services.copilot.packet.list(actor, params.id!),
  ]);
  return { preflight, packets };
});

/**
 * Builds the employer ZIP from the exact approved versions. Body: { includeLetter? }. Responds with the ZIP
 * (application/zip) and `x-packet-id`; `policy_blocked` with the checklist when anything is unapproved, stale or
 * inconsistent. Nothing is ever submitted to an employer.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { includeLetter?: boolean; combinedPdf?: boolean };
  const { packet, bytes } = await services.copilot.packet.build(actor, params.id!, {
    includeLetter: body.includeLetter,
    combinedPdf: body.combinedPdf === true,
  });
  return new Response(Buffer.from(bytes), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${packet.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'private, no-store',
      'x-packet-id': packet.id,
      'x-packet-version': String(packet.version),
    },
  });
});
