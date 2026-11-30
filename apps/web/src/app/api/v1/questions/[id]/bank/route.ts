import { route } from '@/server/api';

/** Reusable answers of this candidate for the question, each checked against the current resume and evidence. */
export const GET = route(async ({ actor, services, params }) => ({
  items: await services.copilot.bank.suggest(actor, params.id!),
}));

/** Saves the approved answer to the answer bank of the candidate (explicit user action). */
export const POST = route(async ({ actor, services, params }) =>
  services.copilot.bank.promote(actor, params.id!),
);
