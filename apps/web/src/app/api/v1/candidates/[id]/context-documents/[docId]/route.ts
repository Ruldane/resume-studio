import { route } from '@/server/api';

export const GET = route(async ({ actor, services, params }) =>
  services.profileDocuments.get(actor, params.id!, params.docId!),
);

/** Removes the document and its unconfirmed facts; confirmed facts stay. */
export const DELETE = route(async ({ actor, services, params }) =>
  services.profileDocuments.remove(actor, params.id!, params.docId!),
);
