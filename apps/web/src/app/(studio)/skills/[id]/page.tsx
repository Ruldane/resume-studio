import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { SkillWorkspace } from '@/ui/skills/skill-workspace';

export const metadata: Metadata = { title: 'Skill' };

export default async function SkillPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services, candidates } = await getStudioContext();
  const skill = await services.skills.get(actor, id).catch(() => null);
  if (!skill) notFound();

  const profiles = (
    await Promise.all(
      candidates.map(async (c) =>
        (
          await services.candidates.listProfiles(actor, c.id)
        ).map((p) => ({
          id: p.id,
          label: `${c.displayName} — ${p.title}`,
        })),
      ),
    )
  ).flat();
  const workflows = (await services.workflows.list(actor)).map((w) => ({ id: w.id, label: w.name }));
  const scopes = {
    candidate: candidates.map((c) => ({ id: c.id, label: c.displayName })),
    profile: profiles,
    workflow: workflows,
  };
  const name = skill.current?.name ?? skill.draft?.name ?? skill.slug;
  // Dates cross the server/client boundary as ISO strings.
  const data = JSON.parse(JSON.stringify(skill)) as typeof skill;

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Skills', href: '/skills' }, { label: name }]} />
      <SkillWorkspace skill={data} scopes={scopes} canWrite={actor.role !== 'viewer'} />
    </div>
  );
}
