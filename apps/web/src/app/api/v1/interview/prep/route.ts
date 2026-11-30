import { InterviewPrepInput } from '@resume-studio/services';
import { z } from 'zod';
import { readJson, route } from '@/server/api';

const Body = InterviewPrepInput.extend({ applicationId: z.uuid() });

/**
 * Generates interview preparation as a draft note. Talking points are grounded in confirmed claims only.
 * `unavailable` (503) with a notice when no AI provider is configured.
 */
export const POST = route(async ({ req, actor, services }) => {
  const { applicationId, ...input } = Body.parse(await readJson(req));
  return services.career.interviewPrep(actor, applicationId, input);
});
