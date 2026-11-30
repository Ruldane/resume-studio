import type { Db } from '@resume-studio/db';
import { createSkillService } from './skills';
import { createWorkflowService } from './workflows';

/**
 * Registers the built-in skill pack and the default workflow for a workspace. Idempotent. Not called from
 * `seed.ts`; the caller (CLI / test) invokes it after `seedDemo`. Services also register lazily on first use.
 */
export async function seedSkills(db: Db, workspaceId: string) {
  const skills = createSkillService(db);
  const workflows = createWorkflowService(db, skills);
  const builtins = await skills.registerBuiltins(workspaceId);
  const workflow = await workflows.ensureDefaultWorkflow(workspaceId);
  return { builtins, workflow };
}
