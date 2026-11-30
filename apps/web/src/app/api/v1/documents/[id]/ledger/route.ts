import { route } from '@/server/api';

/** Omission ledger against the base document: { baseDocumentId, ledger } (both null without a base). */
export const GET = route(async ({ actor, services, params }) => services.review.ledger(actor, params.id!));
