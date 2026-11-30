import { readJson, route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) => ({
  items: await services.copilot.questions.list(actor, params.id!),
}));

/**
 * Body: { text } pastes a list (order and wording preserved, duplicates skipped) and returns
 * { created, skippedDuplicates, items }; { mode: 'single', text, type?, required?, limits?, options? } adds one.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { mode?: string } & Record<string, unknown>;
  return body.mode === 'single'
    ? services.copilot.questions.add(actor, params.id!, body as never)
    : services.copilot.questions.paste(actor, params.id!, body as never);
});
