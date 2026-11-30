import { route } from '@/server/api';

export const POST = route(async ({ actor, services, params }) =>
  services.providers.setDefault(actor, params.id!),
);
