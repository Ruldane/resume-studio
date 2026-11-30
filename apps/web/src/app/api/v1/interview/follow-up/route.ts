import { FollowUpInput } from '@resume-studio/services';
import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = FollowUpInput.extend({ applicationId: z.uuid() });

/** Generates a follow-up / thank-you / recruiter message draft. It is never sent: copy only. */
export const POST = route(async ({ req, actor, services }) => {
  const { applicationId, ...input } = Body.parse(await readJson(req));
  return services.career.followUp(actor, applicationId, input);
});
