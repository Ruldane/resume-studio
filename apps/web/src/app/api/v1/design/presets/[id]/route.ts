import { route } from '@/server/api';

export const DELETE = route(async ({ actor, services, params }) =>
  services.design.deletePreset(actor, params.id!),
);
