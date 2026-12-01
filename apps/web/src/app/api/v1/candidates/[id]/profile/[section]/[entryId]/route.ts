import { DomainError, ProfileSectionName } from '@resume-studio/domain';
import { ifMatchRevisionFrom, readJson, route } from '@/server/api';

function sectionOf(raw: string | undefined) {
  const s = ProfileSectionName.safeParse(raw);
  if (!s.success) throw new DomainError('not_found', 'Unknown profile section.');
  return s.data;
}

/** Change fields of one entry; omitted fields are kept, `null` clears an optional field. Revision in `If-Match`. */
export const PATCH = route(async ({ req, actor, services, params }) => {
  const { revision: bodyRevision, ...patch } = (await readJson(req)) as Record<string, unknown>;
  return services.profile.updateEntry(
    actor,
    params.id!,
    sectionOf(params.section),
    params.entryId!,
    ifMatchRevisionFrom(req, bodyRevision),
    patch,
  );
});

/** Delete one entry; its evidence claims are retired. Revision in `If-Match`. */
export const DELETE = route(async ({ req, actor, services, params }) =>
  services.profile.deleteEntry(
    actor,
    params.id!,
    sectionOf(params.section),
    params.entryId!,
    ifMatchRevisionFrom(req),
  ),
);
