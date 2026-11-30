# Test report: M7 frontend QA (accessibility, visual, E2E)

Run date 2026-11-30, Windows 11, Node 24, Next.js 16.4.6 `next dev` on port 3100, local PostgreSQL with synthetic demo data, Playwright 1.65.1 (Chromium headless shell 1255), `@axe-core/playwright` 4.14.1. No model call was made by any test (see "Provider safety").

## Commands and results

| Command (from repo root unless noted) | Result |
|---|---|
| `npx vitest run` | 72 files passed, 1 skipped; **984 tests passed, 4 skipped** (34 s) |
| `cd apps/web && npx tsc --noEmit -p tsconfig.json` | exit 0, no errors |
| `npx biome check apps/web` | **0 errors**, 13 warnings (pre-existing `noArrayIndexKey` / CSS `!important` / specificity notes) |
| `cd apps/web && npx playwright test --project=e2e` | **35 passed** (1 login setup, 33 behavioural tests, 1 expected-failure that documents a known defect, see below), 3.2 min |
| `cd apps/web && npx playwright test --project=screenshots` | 9 passed (setup + 8 viewport/theme passes), **104 PNGs** in `docs/screenshots/` |

Setup: `npx playwright install chromium` once (the pinned Playwright needs headless shell build 1255). The suite reuses the running server (no `webServer`); `E2E_BASE_URL` overrides the default `http://localhost:3100`.

**Use `localhost`, not `127.0.0.1`, against `next dev`.** Dev mode blocks `/_next` dev resources and the HMR socket for other origins (403 on `__nextjs_original-stack-frames`, WebSocket handshake failure), and React then never hydrates: every client-rendered page stays on its server skeleton. A production build is not affected. Adding `allowedDevOrigins: ['127.0.0.1']` to `next.config.ts` would remove the trap (that file is outside this task's ownership).

### E2E specs (`apps/web/e2e`)

| Spec | Tests | Covers |
|---|---|---|
| `entry.spec.ts` | 5 | demo login to desk; signed-out redirect; candidates list to atlas to evidence vault; conflict visible and inspectable, confirm a proposed fact; `?claim=<id>` selects, scrolls to and flashes that fact |
| `documents.spec.ts` | 9 (1 expected failure) | documents list to workbench; edit a bullet with autosave status, server persistence, undo and redo; real paper preview in the iframe and Checks tab; review tray A14 (apply one operation of a two-operation proposal, reject another proposal, stale proposals flagged and not applicable); revision-conflict banner after a save from "another tab"; keyboard-only edit, Ctrl+Z, then review a proposal with Tab, Space, Enter; visible focus on 25 consecutive Tab stops; approve a revision, draft export (Markdown download) and verified final PDF download |
| `application.spec.ts` | 8 | six workspace tabs and arrow-key tab navigation; pasted sponsorship question typed as work authorization, needs confirmation, limit detected (A18); screenshot import: consent and file required, refusal message shown, extracted text editable and stored only after confirmation (route-intercepted), real endpoint refuses without consent; packet preflight blocked and Build ZIP disabled; letter and interview tabs render without sending |
| `platform.spec.ts` | 7 | desk; skip link as first Tab stop; skills library and detail; workflow graph keyboard navigation (arrow keys, Enter opens Selected step, gates locked); providers page shows no key material and the add dialog returns focus; MCP token created, shown once, revoked; copilot page scoped to the candidate without sending |
| `a11y.spec.ts` | 2 | axe (WCAG 2.0/2.1/2.2 A and AA tags) on 20 pages x light and dark, serious and critical violations must be 0 |
| `responsive.spec.ts` | 3 | no horizontal page overflow on any main page at 390, 768 and 1280 px |
| `screenshots.spec.ts` | 8 (own project) | evidence screenshots, see below |

All mutating document tests run on one reusable fork named "E2E scratch resume" (created on first run, reused afterwards); the seeded demo resume, letter and questions are never modified. The questions test adds one uniquely worded question and deletes it again. The token test revokes its own token.

### Provider safety

No test clicks Tailor, Draft, Generate or chat Send. The only provider-adjacent flow is screenshot import, which is fully intercepted with `page.route` (the real endpoint is exercised only without consent, which it refuses before any provider resolution). A real Anthropic provider is configured in the dev database and was never contacted.

### Accessibility

Final run: **0 serious or critical axe violations on all 20 pages in light and dark** (desk, candidates, evidence, documents, workbench, review tray, design atelier, applications and five application tabs, skills, skill detail, workflows, graph, providers, integrations, settings, copilot). Violations found and fixed first:

| Violation | Where | Fix |
|---|---|---|
| `label-content-name-mismatch` (serious) | command palette button ("Open command palette" vs visible "Search or jump Ctrl K") | removed the overriding label, added `aria-keyshortcuts` |
| `label-content-name-mismatch` | account menu ("Account: Demo user" vs visible "DU") | name now `DU · Account: Demo user` |
| `label-content-name-mismatch` x12 | workflow graph nodes (name did not start with the visible kind plus label text; truncated label) | accessible name now starts with the visible text, full name appended when truncated; a space separates the two SVG text runs |
| `scrollable-region-focusable` | design atelier page preview; skill instructions block | made keyboard-focusable and labelled (`section` with `tabIndex=0`) |

Manual and scripted keyboard checks: skip link first, visible focus on every Tab stop in the workbench, tabs by arrow keys, graph by arrow keys, tray review by Tab/Space/Enter, dialog focus return on the providers dialog. Not done: screen-reader pass with a real AT, 200 % zoom pass (the layout is single-column and overflow-free at 390 px, which is the same reflow width, but it was not run at 200 % zoom explicitly).

## Screenshots

`docs/screenshots/<page>-<w>x<h>-<theme>.png`, 13 pages x 4 viewports (1440x900, 1280x800, 768x1024, 390x844) x light and dark = **104 files**, viewport-sized, synthetic demo data, theme through `prefers-color-scheme`. Pages: `desk`, `candidate-evidence`, `document-workbench` (Checks tab), `review-tray` (Changes tab with the seeded workflow proposal), `design-atelier`, `application-letter`, `application-questions`, `application-packet`, `skills`, `workflow-graph`, `providers`, `integrations`, `copilot`. The dev-only Next.js indicator is hidden in captures. Regenerate with `cd apps/web && npx playwright test --project=screenshots`.

Reviewed by eye: all 390x844 images (light and dark) and the 1440x900 set (light fully, dark for desk, workbench, atelier, questions), before and after the fixes below. The desk "Recent documents" list shows the "E2E scratch resume" fork created by the test suite (approved), which is real workspace data, not a mock.

## Defects found and fixed

| Page and viewport | Defect | Fix |
|---|---|---|
| desk, 390 | `+271px` horizontal overflow (implicit grid column sized to widest child) | base-layer rule: bare `.grid` gets `minmax(0, 1fr)` columns (fixes the whole class of bug) |
| workbench review tab, 390 | inspector tab strip pushed the page `+312px` wide | same rule |
| workflow graph, 390 and 768 | `+1718px` / `+1436px`: SVG width stretched the page | same rule (graph scrolls inside its own labelled region) |
| top bar, 768 | `+10px` overflow, candidate switcher could not shrink | `min-w-0 shrink` on the switcher trigger |
| workflow graph, dark, all widths | step text unreadable: white node fill with light text | nodes use `--surface`; same for a `bg-paper/40` list item in the application brief |
| design atelier, all widths | "TWO COLUMNS: PARSING CAUTION" stamp clipped by the template card | stamp may wrap |
| evidence, 1440 | group heading "Needs review" wrapped into two lines | heading is `nowrap`, hint text yields |
| desk, all | stale copy ("arrive in the next milestone"), no way to start an application from the desk | desk now has New application, case files, evidence inbox count; copy rewritten |
| mobile bottom bar | Candidates was in the bar, Documents hidden; SPEC says Desk, Jobs, Docs, More | Desk, Applications, Documents, More |
| application page, all | React error "two children with the same key" in the job-text highlighter (Next dev shows "1 Issue") | keys include the segment index |
| packet screenshot | captured while "Checking the packet..." was loading | capture waits for the checklist |

New UI: **Import from screenshot** in the Questions tab (explicit consent checkbox, file picker with a 4 MB client check, two-step flow with editable extracted text before anything is stored, clear refusal messages from the API); evidence page `?claim=<id>` now selects, scrolls to and highlights the fact (opens its group if collapsed).

## Known defects and remaining UI issues

1. **Stale proposals cannot be rejected (service defect, test `a proposal that is behind can be rejected (known defect)` is `test.fail`).** `documents.resolveProposal` raises `stale_revision` before honouring an empty accept list, and the transaction rollback also prevents the proposal from ever being marked `stale`. The tray banner says "Reject it" but the button fails silently (the proposal stays). Fix belongs in `packages/services` (allow reject regardless of revision). When fixed, Playwright will report that test as unexpectedly passing; remove `test.fail`. Until then one long-lived "E2E moved-on" pending proposal stays on the scratch resume.
2. The integrations page shows the MCP endpoint as `http://127.0.0.1:3000/api/mcp` regardless of the actual port (derived from env, server-side code outside this task).
3. Inspector tab strip in the workbench scrolls horizontally at 360-460 px (History and Approve & export are off-screen until scrolled); same for the design atelier and application tab strips at 390 px. Intentional, but discoverability is modest.
4. Workflow graph canvas keeps a tall empty area below the first row of steps.
5. Real-provider paths (Tailor, letter draft, copilot chat, screenshot extraction against a vision model) are not covered by E2E by design; only their provider-free states and refusals are.
6. Not verified: real screen readers, 200 % browser zoom, Firefox/WebKit, production build (`next build`) behaviour; all runs were Chromium against `next dev`.
7. Running `biome check --write` on `apps/web/src` reformatted 17 files, some possibly in areas another agent is editing (formatting only; `tsc` and tests are green afterwards).
