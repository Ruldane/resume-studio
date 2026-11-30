import { route } from '@/server/api';

export const DELETE = route(async ({ actor, services, params }) =>
  services.skills.unbind(actor, params.bindingId!),
);
