/**
 * MCP tools for workflows (workspace level): read them, check a definition, create one and save new versions, and
 * activate a version. They call the same service methods as the workflow editor, which validates every definition
 * (acyclic, mandatory gates kept, known operations, usable skills). Saving a version never changes what runs; activating
 * one does, so it is an approval (`approve`), also when requested through `save_workflow_version`.
 *
 * `list_workflows` stays in skill-tools.ts.
 */
import { WorkflowPolicy } from '@resume-studio/services';
import { z } from 'zod';
import { def } from './tool-def';

const Nodes = z
  .array(z.record(z.string(), z.unknown()))
  .max(80)
  .describe(
    'Steps of the workflow, as returned by get_workflow (id, kind, operation, dependsOn, skillVersionIds, ...). The service validates them.',
  );
const Policy = WorkflowPolicy.partial().optional();

export const WORKFLOW_TOOLS = [
  def({
    name: 'get_workflow',
    title: 'Read a workflow',
    description:
      'One workflow with its active version, every saved version (steps, policy) and the mandatory gates that cannot be removed.',
    scope: 'workspace:read',
    readOnly: true,
    input: { workflowId: z.uuid() },
    async run({ actor, services }, a) {
      return services.workflows.get(actor, a.workflowId);
    },
  }),
  def({
    name: 'validate_workflow',
    title: 'Validate a workflow definition',
    description:
      'Checks a set of steps with the same rules as saving (cycles, mandatory gates, operations, skills, providers) and returns errors and warnings. Saves nothing.',
    scope: 'workspace:read',
    readOnly: true,
    input: { nodes: Nodes, policy: Policy },
    async run({ actor, services }, a) {
      return services.workflows.validate(actor, { nodes: a.nodes, policy: a.policy });
    },
  }),
  def({
    name: 'get_workflow_operation_catalog',
    title: 'List the operations a workflow step can use',
    description: 'Deterministic, model and tool operations the engine can run, per step kind.',
    scope: 'workspace:read',
    readOnly: true,
    input: {},
    async run({ actor, services }) {
      return services.workflows.operationCatalog(actor);
    },
  }),
  def({
    name: 'list_workflow_skill_options',
    title: 'List the skill versions a workflow step can use',
    description:
      'Current published versions of skills that are enabled or disabled (not quarantined or archived); use their versionId in a step skillVersionIds.',
    scope: 'workspace:read',
    readOnly: true,
    input: {},
    async run({ actor, services }) {
      return { options: await services.workflows.skillOptions(actor) };
    },
  }),
  def({
    name: 'create_workflow',
    title: 'Create a workflow',
    description:
      'Creates a workflow with its first version from a validated set of steps (copy and change the steps of get_workflow). It becomes the active version of the new workflow; existing workflows and runs are not touched. Nothing is sent anywhere.',
    scope: 'workflows:write',
    readOnly: false,
    input: {
      name: z.string().trim().min(1).max(120),
      description: z.string().max(500).optional(),
      slug: z.string().trim().max(60).optional(),
      nodes: Nodes,
      policy: Policy,
    },
    async run({ actor, services }, a) {
      return services.workflows.create(actor, a);
    },
  }),
  def({
    name: 'save_workflow_version',
    title: 'Save a new workflow version',
    description:
      'Saves a new immutable version of a workflow from a validated set of steps. Earlier versions are never modified. It does not run until activated: `activate: true` (or activate_workflow_version) is an APPROVAL and needs the approve scope.',
    scope: 'workflows:write',
    readOnly: false,
    input: {
      workflowId: z.uuid(),
      nodes: Nodes,
      policy: Policy,
      activate: z.boolean().optional().describe('Also make it the active version (needs the approve scope).'),
    },
    async run({ actor, services }, a) {
      const { workflowId, ...input } = a;
      return services.workflows.saveVersion(actor, workflowId, input);
    },
  }),
  def({
    name: 'activate_workflow_version',
    title: 'Activate a workflow version',
    description:
      'APPROVAL: makes a saved version the one new runs use (it is validated again; a skill quarantined since refuses it). Runs already started keep the version they were pinned to.',
    scope: 'approve',
    readOnly: false,
    input: { workflowId: z.uuid(), versionId: z.uuid() },
    async run({ actor, services }, a) {
      return services.workflows.activate(actor, a.workflowId, a.versionId);
    },
  }),
];
