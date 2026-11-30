import AxeBuilder from '@axe-core/playwright';
import { type APIRequestContext, expect, type Page } from '@playwright/test';

export interface DemoIds {
  candidateId: string;
  otherCandidateId: string | null;
  applicationId: string;
  masterId: string;
  resumeId: string;
  letterId: string;
  skillId: string;
  workflowId: string;
}

let cached: DemoIds | null = null;

async function list<T>(request: APIRequestContext, path: string): Promise<T[]> {
  const r = await request.get(`/api/v1${path}`);
  expect(r.ok(), `GET ${path}`).toBeTruthy();
  return ((await r.json()) as { items: T[] }).items;
}

/** Resolve the synthetic demo entities through the public API (no hard-coded random ids). */
export async function demoIds(request: APIRequestContext): Promise<DemoIds> {
  if (cached) return cached;
  const cands = await list<{ id: string; displayName: string }>(request, '/candidates');
  const cand = cands.find((c) => c.displayName === 'Avery Lindqvist') ?? cands[0]!;
  const docs = await list<{
    id: string;
    kind: string;
    isMaster: boolean;
    candidateId: string;
    applicationId: string | null;
  }>(request, '/documents');
  const apps = await list<{ id: string; candidateId: string }>(request, '/applications');
  const app = apps.find((a) => a.candidateId === cand.id) ?? apps[0]!;
  const skills = await list<{ id: string }>(request, '/skills');
  const wfs = await list<{ id: string }>(request, '/workflows');
  cached = {
    candidateId: cand.id,
    otherCandidateId: cands.find((c) => c.id !== cand.id)?.id ?? null,
    applicationId: app.id,
    masterId: docs.find((d) => d.kind === 'resume' && d.isMaster && d.candidateId === cand.id)!.id,
    resumeId: docs.find((d) => d.kind === 'resume' && d.applicationId === app.id)!.id,
    letterId: docs.find((d) => d.kind === 'letter' && d.applicationId === app.id)!.id,
    skillId: skills[0]!.id,
    workflowId: wfs[0]!.id,
  };
  return cached;
}

export interface PageSpec {
  key: string;
  path: (ids: DemoIds) => string;
  /** Wait for something real to render before capturing. */
  ready: (page: Page) => Promise<void>;
  /** Optional action after load (e.g. select a tab) before capture. */
  prepare?: (page: Page) => Promise<void>;
}

const heading = async (page: Page) => {
  await page.locator('main h1, main h2').first().waitFor();
};

const inspectorReady = async (page: Page) => {
  await page.getByRole('region', { name: 'Outline editor' }).waitFor({ state: 'attached', timeout: 30_000 });
};

export const PAGES: PageSpec[] = [
  { key: 'desk', path: () => '/desk', ready: heading },
  { key: 'candidates', path: () => '/candidates', ready: heading },
  { key: 'candidate-evidence', path: (i) => `/candidates/${i.candidateId}/evidence`, ready: heading },
  { key: 'documents', path: () => '/documents', ready: heading },
  { key: 'document-workbench', path: (i) => `/documents/${i.resumeId}`, ready: inspectorReady },
  {
    key: 'review-tray',
    path: (i) => `/documents/${i.resumeId}`,
    ready: inspectorReady,
    prepare: async (p) => {
      const changes = p.getByRole('tab', { name: /^Changes/ });
      if (!(await changes.isVisible()))
        await p
          .getByRole('tab', { name: /^Review/ })
          .first()
          .click();
      await changes.click();
    },
  },
  { key: 'design-atelier', path: (i) => `/documents/${i.resumeId}/design`, ready: heading },
  { key: 'applications', path: () => '/applications', ready: heading },
  { key: 'application-brief', path: (i) => `/applications/${i.applicationId}`, ready: heading },
  {
    key: 'application-letter',
    path: (i) => `/applications/${i.applicationId}`,
    ready: heading,
    prepare: async (p) => {
      await p.getByRole('tab', { name: /^Letter/ }).click();
    },
  },
  {
    key: 'application-questions',
    path: (i) => `/applications/${i.applicationId}`,
    ready: heading,
    prepare: async (p) => {
      await p.getByRole('tab', { name: /^Questions/ }).click();
    },
  },
  {
    key: 'application-packet',
    path: (i) => `/applications/${i.applicationId}`,
    ready: heading,
    prepare: async (p) => {
      await p.getByRole('tab', { name: /^Packet/ }).click();
    },
  },
  { key: 'skills', path: () => '/skills', ready: heading },
  { key: 'skill-detail', path: (i) => `/skills/${i.skillId}`, ready: heading },
  { key: 'workflows', path: () => '/workflows', ready: heading },
  { key: 'workflow-graph', path: (i) => `/workflows/${i.workflowId}`, ready: heading },
  { key: 'providers', path: () => '/settings/providers', ready: heading },
  { key: 'integrations', path: () => '/settings/integrations', ready: heading },
  { key: 'settings', path: () => '/settings', ready: heading },
  { key: 'copilot', path: (i) => `/candidates/${i.candidateId}/copilot`, ready: heading },
];

export async function gotoPage(page: Page, spec: PageSpec, ids: DemoIds) {
  await page.goto(spec.path(ids), { waitUntil: 'domcontentloaded' });
  await spec.ready(page);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  if (spec.prepare) await spec.prepare(page);
  await page.waitForTimeout(250);
}

export async function axeViolations(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

export function summarize(v: Awaited<ReturnType<typeof axeViolations>>) {
  return v.map(
    (x) =>
      `${x.id} [${x.impact}] ${x.nodes.length}x: ${x.nodes
        .slice(0, 2)
        .map((n) => `${n.target.join(' ')} :: ${n.any[0]?.message ?? n.all[0]?.message ?? ''}`)
        .join(' | ')}`,
  );
}

/* ───────────────────────── scratch document (keeps the seeded demo documents pristine) ───────────────────────── */

export const SCRATCH_TITLE = 'E2E scratch resume';

interface Bullet {
  id: string;
  text: string;
}

export function allBullets(content: unknown): Bullet[] {
  const out: Bullet[] = [];
  for (const s of (content as { sections?: { entries?: { bullets?: Bullet[] }[] }[] }).sections ?? [])
    for (const e of s.entries ?? []) for (const b of e.bullets ?? []) out.push(b);
  return out;
}

/** One reusable fork of the master resume, created on first use. All mutating document tests run on it. */
export async function scratchResume(request: APIRequestContext, ids: DemoIds): Promise<string> {
  const docs = await list<{ id: string; title: string; candidateId: string }>(
    request,
    `/documents?candidateId=${ids.candidateId}`,
  );
  const found = docs.find((d) => d.title === SCRATCH_TITLE);
  if (found) return found.id;
  const master = await (await request.get(`/api/v1/documents/${ids.masterId}`)).json();
  const res = await request.post('/api/v1/documents', {
    data: {
      candidateId: ids.candidateId,
      kind: 'resume',
      title: SCRATCH_TITLE,
      content: master.content,
      baseDocumentId: ids.masterId,
    },
  });
  expect(res.ok(), `create scratch resume: ${await res.text()}`).toBeTruthy();
  return ((await res.json()) as { id: string }).id;
}

export async function getDoc(request: APIRequestContext, id: string) {
  const r = await request.get(`/api/v1/documents/${id}`);
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as { id: string; content: unknown; draftRevision: number; status: string };
}

export async function replaceOp(blockId: string, oldText: string, text: string, rationale: string) {
  const { blockHash } = await import('@resume-studio/documents');
  return { op: 'replaceText', blockId, oldHash: blockHash({ text: oldText }), text, rationale };
}

export async function seedProposal(
  request: APIRequestContext,
  docId: string,
  summary: string,
  operations: unknown[],
  baseRevision?: number,
) {
  const d = await getDoc(request, docId);
  const res = await request.post(`/api/v1/documents/${docId}/proposals`, {
    data: { baseRevision: baseRevision ?? d.draftRevision, origin: 'user', summary, operations },
  });
  expect(res.ok(), `seed proposal: ${await res.text()}`).toBeTruthy();
  return (await res.json()) as { id: string; status: string };
}

export async function listProposals(request: APIRequestContext, docId: string) {
  const r = await request.get(`/api/v1/documents/${docId}/proposals`);
  return ((await r.json()) as { items: { id: string; summary: string; status: string }[] }).items;
}

/** Walk the focus order with Tab until `pred` matches the focused element (keyboard-only navigation). */
export async function tabUntil(page: Page, pred: (el: Element) => boolean, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate(`(${pred.toString()})(document.activeElement)`);
    if (hit) return;
  }
  throw new Error('Keyboard focus never reached the target element');
}
