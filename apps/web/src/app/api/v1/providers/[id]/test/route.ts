import { route } from '@/server/api';

/** Real minimal calls (text, streaming, structured) with harmless synthetic text. */
export const POST = route(async ({ actor, services, params, req }) =>
  services.providers.test(actor, params.id!, { signal: req.signal }),
);
