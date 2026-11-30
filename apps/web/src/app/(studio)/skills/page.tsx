import type { SkillListItem } from '@resume-studio/services';
import { Download, Search } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { MandatoryStamp, StatusStamp } from '@/ui/skills/common';
import { shortHash } from '@/ui/skills/format';
import { NewSkillButton, PackToggle, SkillToggle } from '@/ui/skills/library-controls';
import { SkillBuilderButton } from '@/ui/skills/skill-builder';

export const metadata: Metadata = { title: 'Skills' };

const ORIGIN_LABEL = { builtin: 'Built-in', imported: 'Imported', user: 'Local' } as const;

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; origin?: string }>;
}) {
  const sp = await searchParams;
  const { actor, services } = await getStudioContext();
  const q = sp.q?.slice(0, 80) ?? '';
  const status = ['enabled', 'disabled', 'quarantined', 'archived'].includes(sp.status ?? '')
    ? sp.status
    : undefined;
  const origin = ['builtin', 'imported', 'user'].includes(sp.origin ?? '') ? sp.origin : undefined;
  const [items, packs] = await Promise.all([
    services.skills.list(actor, { q, status: status as never, origin: origin as never }),
    services.skills.listPacks(actor),
  ]);
  const canWrite = actor.role !== 'viewer';
  const filtered = Boolean(q || status || origin);

  const groups = packs
    .map((pack) => ({ pack, skills: items.filter((s) => s.pack?.id === pack.id) }))
    .filter((g) => g.skills.length > 0 || !filtered);
  const local = items.filter((s) => !s.pack);

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Skills' }]} />
      <header className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-6">
        <div>
          <p className="eyebrow">Skill library</p>
          <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Skills</h1>
          <p className="mt-2 max-w-[62ch] text-muted">
            Portable SKILL.md packages that guide runs. Imports are never enabled automatically: each skill is
            audited, risky ones are quarantined, and every run records the exact version it used.
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-start gap-2">
            <NewSkillButton />
            <SkillBuilderButton />
            <Link href="/skills/import" className="btn btn-primary">
              <Download size={16} aria-hidden /> Import skills
            </Link>
          </div>
        )}
      </header>

      <p className="mt-4 max-w-[80ch] text-sm text-muted" id="script-limit">
        Limitation: script execution is disabled. Skill scripts are stored and shown for review but never run,
        because no isolated sandbox (non-root container, no network, no host mounts) is available in this
        release. For the same reason there is no local stdio MCP bridge; external tools are reached only
        through the permission-checked HTTP client.
      </p>

      <search>
        <form method="get" className="mt-5 flex flex-wrap items-end gap-3">
          <div className="min-w-[200px] flex-1">
            <label className="label" htmlFor="sk-q">
              Search skills
            </label>
            <input
              id="sk-q"
              name="q"
              defaultValue={q}
              className="field"
              placeholder="Name or purpose"
              maxLength={80}
            />
          </div>
          <div>
            <label className="label" htmlFor="sk-status">
              Status
            </label>
            <select id="sk-status" name="status" defaultValue={status ?? ''} className="field">
              <option value="">Any</option>
              <option value="enabled">Enabled</option>
              <option value="disabled">Disabled</option>
              <option value="quarantined">Quarantined</option>
              <option value="archived">Archived</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="sk-origin">
              Origin
            </label>
            <select id="sk-origin" name="origin" defaultValue={origin ?? ''} className="field">
              <option value="">Any</option>
              <option value="builtin">Built-in</option>
              <option value="imported">Imported</option>
              <option value="user">Local</option>
            </select>
          </div>
          <button type="submit" className="btn btn-outline">
            <Search size={16} aria-hidden /> Filter
          </button>
          {filtered && (
            <Link href="/skills" className="btn btn-ghost">
              Clear
            </Link>
          )}
        </form>
      </search>

      {items.length === 0 ? (
        <EmptyState
          eyebrow="Nothing matches"
          title={filtered ? 'No skills match these filters' : 'No skills yet'}
        >
          {filtered ? 'Try clearing the filters.' : 'Import a pack or write your own skill to get started.'}
        </EmptyState>
      ) : (
        <div className="mt-6 space-y-8">
          {groups.map(({ pack, skills }) => (
            <section key={pack.id} aria-labelledby={`pack-${pack.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b hairline pb-3">
                <div className="min-w-0">
                  <p className="eyebrow">
                    {ORIGIN_LABEL[pack.origin]} pack · {pack.counts.total} skill
                    {pack.counts.total === 1 ? '' : 's'}
                    {pack.counts.quarantined > 0 && ` · ${pack.counts.quarantined} quarantined`}
                  </p>
                  <h2 id={`pack-${pack.id}`} className="font-display text-[24px] font-semibold leading-snug">
                    {pack.name}
                  </h2>
                  <p className="mt-1 break-words text-sm text-muted">
                    {pack.license ? `License ${pack.license}` : 'No license recorded'}
                    {pack.sourceUrl && (
                      <>
                        {' · '}
                        <span className="font-mono text-xs">{pack.sourceUrl.replace('https://', '')}</span>
                      </>
                    )}
                    {pack.sourceRef && pack.origin === 'imported' && (
                      <>
                        {' @ '}
                        <span className="font-mono text-xs">{shortHash(pack.sourceRef)}</span>
                      </>
                    )}
                  </p>
                </div>
                <Link
                  href={`/skills/packs/${pack.id}`}
                  className="text-sm underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  Audit and pinned source
                </Link>
                {canWrite && (
                  <PackToggle
                    packId={pack.id}
                    name={pack.name}
                    enabled={pack.enabled}
                    disableAllowed={pack.counts.enabled > 0}
                  />
                )}
              </div>
              <ul className="mt-2 divide-y divide-line">
                {skills.map((s) => (
                  <SkillRow key={s.id} s={s} canWrite={canWrite} />
                ))}
              </ul>
            </section>
          ))}
          {local.length > 0 && (
            <section aria-labelledby="pack-local">
              <div className="border-b hairline pb-3">
                <p className="eyebrow">Local skills · {local.length}</p>
                <h2 id="pack-local" className="font-display text-[24px] font-semibold leading-snug">
                  Written by you
                </h2>
              </div>
              <ul className="mt-2 divide-y divide-line">
                {local.map((s) => (
                  <SkillRow key={s.id} s={s} canWrite={canWrite} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function SkillRow({ s, canWrite }: { s: SkillListItem; canWrite: boolean }) {
  const counts = s.version?.findingCounts;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="min-w-0 flex-1 basis-[260px]">
        <p className="flex flex-wrap items-center gap-2">
          <Link
            href={`/skills/${s.id}`}
            className="font-display text-[18px] font-semibold leading-snug underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {s.version?.name ?? s.slug}
          </Link>
          <StatusStamp status={s.status} />
          {s.mandatory && <MandatoryStamp />}
          {s.hasDraft && <span className="stamp stamp-copper">Draft pending</span>}
        </p>
        <p className="mt-0.5 line-clamp-2 text-sm text-muted">
          {s.version?.description ?? 'Draft, not yet published.'}
        </p>
        <p className="mt-1 font-mono text-[11px] text-muted">
          {s.namespace}/{s.slug}
          {s.version && ` · v${s.version.version} · ${shortHash(s.version.contentHash)}`}
          {s.version?.license && ` · ${s.version.license}`}
          {counts &&
            counts.block > 0 &&
            ` · ${counts.block} blocking finding${counts.block === 1 ? '' : 's'}`}
          {counts &&
            counts.block === 0 &&
            counts.warn > 0 &&
            ` · ${counts.warn} warning${counts.warn === 1 ? '' : 's'}`}
          {s.bindingCount > 0 && ` · ${s.bindingCount} binding${s.bindingCount === 1 ? '' : 's'}`}
        </p>
      </div>
      {canWrite && s.version && (
        <SkillToggle skillId={s.id} name={s.version.name} status={s.status} locked={s.mandatory} />
      )}
    </li>
  );
}
