import { route } from '@/server/api';

/** Connects, discovers the tools and stores them (read tools pre-allowed, write tools never). */
export const POST = route(async ({ actor, services, params }) =>
  services.mcpConnections.test(actor, params.id!),
);
