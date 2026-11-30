import { readJson, route } from '@/server/api';

export const GET = route(async ({ req, actor, services }) => ({
  items: await services.jobs.listApplications(actor, {
    candidateId: req.nextUrl.searchParams.get('candidateId') ?? undefined,
  }),
}));

/** Body: { candidateId, profileId?, text | url | jobId, title?, company?, location?, notes? } */
export const POST = route(async ({ req, actor, services }) =>
  services.jobs.createApplication(actor, (await readJson(req)) as never),
);
