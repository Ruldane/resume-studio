/**
 * MCP tools for the model budget (read only), candidate data export and permanent candidate deletion. Export and
 * deletion need the explicit `privacy` scope. Deletion is two steps exactly like the app: a dry run that returns what
 * would be removed and a single-use confirmation token (15 minutes), then the call with the token and the candidate's
 * exact display name. Demo candidates cannot be deleted. Nothing here changes the budget (owner only, in the app).
 */
import { randomUUID } from 'node:crypto';
import { DomainError } from '@resume-studio/domain';
import { z } from 'zod';
import { def } from './tool-def';
import { FileWindow, fileResult } from './tool-support';

const EXPORT_TTL_MS = 10 * 60_000;
const MAX_CACHED_EXPORTS = 4;
/** Exports are generated once and read in chunks; the cache is per process, per token and short-lived. */
const exportCache = new Map<string, { actorId: string; at: number; filename: string; bytes: Uint8Array }>();

function sweep() {
  const now = Date.now();
  for (const [k, v] of exportCache) if (now - v.at > EXPORT_TTL_MS) exportCache.delete(k);
  while (exportCache.size > MAX_CACHED_EXPORTS) exportCache.delete(exportCache.keys().next().value as string);
}

export const PRIVACY_TOOLS = [
  def({
    name: 'get_budget_and_usage',
    title: 'Read the model budget and usage',
    description:
      'Daily and monthly caps for model calls and tokens, and the usage of the current window. Read only; caps are changed by the owner in the app.',
    scope: 'workspace:read',
    readOnly: true,
    input: {},
    async run({ actor, services }) {
      return services.budget.get(actor);
    },
  }),
  def({
    name: 'export_candidate_data',
    title: 'Export all data of one candidate',
    description:
      'Exports ONE candidate data (profile, evidence, applications, documents, answers, interviews; no credentials, tokens or other candidates). format "zip" also includes stored files; "json" is the data bundle only. The result is read in chunks: call read_candidate_export with the returned exportId and nextOffset. Contains personal data: handle it accordingly.',
    scope: 'privacy',
    readOnly: false,
    input: { candidateId: z.uuid(), format: z.enum(['zip', 'json']).default('zip') },
    async run({ actor, services }, a) {
      sweep();
      let filename: string;
      let bytes: Uint8Array;
      if (a.format === 'zip') {
        const r = await services.privacy.exportArchive(actor, a.candidateId);
        filename = r.filename;
        bytes = r.bytes;
      } else {
        const r = await services.privacy.exportBundle(actor, a.candidateId);
        filename = r.filename;
        bytes = new TextEncoder().encode(JSON.stringify(r.bundle, null, 2));
      }
      const exportId = randomUUID();
      exportCache.set(exportId, { actorId: actor.id, at: Date.now(), filename, bytes });
      sweep();
      return fileResult(bytes, { exportId, filename, format: a.format, expiresInMinutes: 10 }, { offset: 0 });
    },
  }),
  def({
    name: 'read_candidate_export',
    title: 'Read a candidate export in chunks',
    description:
      'Continues reading an export created by export_candidate_data (valid for 10 minutes, only for the token that created it).',
    scope: 'privacy',
    readOnly: true,
    input: { exportId: z.uuid(), ...FileWindow },
    async run({ actor }, a) {
      sweep();
      const hit = exportCache.get(a.exportId);
      if (!hit || hit.actorId !== actor.id)
        throw new DomainError('not_found', 'Export not found or expired. Export again.');
      return fileResult(hit.bytes, { exportId: a.exportId, filename: hit.filename }, a);
    },
  }),
  def({
    name: 'request_candidate_deletion',
    title: 'Step 1 of deleting a candidate: dry run',
    description:
      'Nothing is deleted. Returns what WOULD be permanently removed (row counts, stored files) and a single-use confirmation token valid for 15 minutes. Show it to the user. Step 2 is delete_candidate.',
    scope: 'privacy',
    readOnly: false,
    input: { candidateId: z.uuid() },
    async run({ actor, services }, a) {
      return services.privacy.requestDeletion(actor, a.candidateId);
    },
  }),
  def({
    name: 'delete_candidate',
    title: 'Step 2: permanently delete a candidate',
    description:
      'IRREVERSIBLE. Permanently deletes the candidate and everything owned by them (and their stored files). Requires the confirmationToken from request_candidate_deletion and `confirmName`: the candidate EXACT display name, which only the user can confirm. Never delete a candidate unless the user explicitly asked for it.',
    scope: 'privacy',
    readOnly: false,
    input: {
      candidateId: z.uuid(),
      confirmationToken: z.string().min(20).max(200),
      confirmName: z.string().min(1).max(200),
    },
    async run({ actor, services }, a) {
      const { candidateId, ...input } = a;
      return services.privacy.deleteCandidate(actor, candidateId, input);
    },
  }),
];
