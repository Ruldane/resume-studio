import { DomainError, ProfileSectionName } from '@resume-studio/domain';
import { ifMatchRevisionFrom, readJson, route } from '@/server/api';

function sectionOf(raw: string | undefined) {
  const s = ProfileSectionName.safeParse(raw);
  if (!s.success) throw new DomainError('not_found', 'Unknown profile section.');
  return s.data;
}

/** Add an entry to a section. Body: the entry fields (+ optional `position`). Revision in `If-Match`. */
export const POST = route(async ({ req, actor, services, params }) => {
  const { position, revision: bodyRevision, ...entry } = (await readJson(req)) as Record<string, unknown>;
  return services.profile.addEntry(
    actor,
    params.id!,
    sectionOf(params.section),
    ifMatchRevisionFrom(req, bodyRevision),
    entry,
    typeof position === 'number' ? position : undefined,
  );
});

/** Reorder a section. Body: `{ ids: [...] }` with every entry id exactly once. Revision in `If-Match`. */
export const PUT = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as { ids?: string[]; revision?: unknown };
  return services.profile.reorder(
    actor,
    params.id!,
    sectionOf(params.section),
    body.ids ?? [],
    ifMatchRevisionFrom(req, body.revision),
  );
});
