import { throwIfPending } from '@resume-studio/services';
import { route } from '@/server/api';

/** Reads the document again (after a failure, or once a provider or the external agent is set up). */
export const POST = route(async ({ actor, services, params }) => {
  const r = await services.profileDocuments.extract(actor, params.id!, params.docId!);
  throwIfPending(r);
  return r;
});
