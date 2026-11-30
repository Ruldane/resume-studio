# Design system: Editorial Intelligence Desk

What is actually implemented in `apps/web` (tokens in `apps/web/src/app/globals.css`, primitives under `apps/web/src/ui/**`). SPEC section 3 is the intent; this file is the as-built record. Product chrome is deliberately distinct from the exported resume design (templates live in the renderer package).

## Art direction in one paragraph

Calm ivory paper, near-black ink, oxidized teal, warm copper, hairline rules. Panels are sheets of paper on a desk, not floating cards. The signature motif is the **source thread**: a fine teal line with nodes joining requirement, evidence and draft line. Status is always icon plus text (inked "stamps"), never colour alone. No gradients on surfaces, no glass, no pills, no purple.

## Tokens

CSS custom properties on `:root`; the dark theme redefines them under `[data-theme="dark"]`. Tailwind v4 maps them through `@theme inline`, so `bg-surface`, `text-muted`, `border-line`, `text-accent` and so on are available.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--canvas` | `#f4f1e9` | `#131d1d` | page background (with a faint paper grain, never on documents) |
| `--surface` | `#fffefa` | `#1c2928` | sheets, inputs, tabs |
| `--paper` | `#ffffff` | `#ffffff` | rendered document pages (stay white in dark mode) |
| `--ink` | `#192b2a` | `#edf2eb` | text, primary button |
| `--muted` | `#52615d` | `#b1c0ba` | secondary text (AA on canvas and surface) |
| `--line` / `--line-strong` | `#d7dbd2` / `#b9c0b5` | `#394c49` / `#4f6662` | hairlines, input borders |
| `--accent` / `--accent-soft` / `--accent-ink` | `#086b61` / `#ddefe9` / `#fff` | `#80d7c5` / `#253e38` / `#0f1c1b` | links, focus, thread, accent button |
| `--copper` / `--copper-soft` | `#9a4a2a` / `#f5e5d9` | `#f0ae86` / `#493328` | demo stamp, "needs you" signals, linked-claim flash |
| `--success`, `--warning`, `--danger`, `--danger-soft` | `#276749`, `#855014`, `#a52e37`, `#f8e3e4` | `#8dd7a9`, `#f0c274`, `#ff9da5`, `#4a2a2e` | state colours (always with icon and text) |
| `--focus` | `#086b61` | `#80d7c5` | focus ring |
| `--radius-sm` / `--radius-md` | 4px / 10px | same | square-shouldered controls; md is rare |
| `--shadow-paper`, `--shadow-lift` | soft teal-black | deeper | document pages, menus |

Theme: `ThemeScript` sets `data-theme` before paint from `localStorage["rs-theme"]` (`system` | `light` | `dark`, default `system` via `prefers-color-scheme`). `ThemeToggle` cycles the three states. `color-scheme` is set so native controls follow.

## Typography

Self-hosted through `@fontsource` (no runtime CDN): **Manrope Variable** (UI, `--font-ui`), **Source Serif 4 Variable** with italic (headings and display, `--font-display`), **IBM Plex Mono** 400/500 (IDs, counts, metadata, `--font-mono`). System fallbacks are in each stack.

- Scale 11 / 12 / 14 / 16 / 20 / 28 / 40 / 52 px (`text-2xs` to `text-3xl`). UI line height 1.45; headings 1.15 (`h1-h3` use the display face, weight 600, letter-spacing -0.01em).
- Page titles: 34-52px serif; an italic teal clause is used once per hero ("Build your case.").
- `.eyebrow`: 11px mono, uppercase, 0.08em tracking, muted. Used above every page title and section.
- `.numeral`: mono, tabular figures, for counts and revisions.

## Primitives (classes in `@layer components`)

| Class | What it is |
|---|---|
| `.btn` + `.btn-primary` (ink), `.btn-accent`, `.btn-outline`, `.btn-ghost`, `.btn-danger`; sizes `.btn-sm`, `.btn-icon` | 36px high (30px small); 44px on coarse pointers. 14px/600, 4px radius, no pills. |
| `.field`, `.label` | ruled inputs: 1px line border, accent border plus soft 3px ring on focus, `aria-invalid` turns the border danger. |
| `.sheet` | the standard panel: surface fill, 1px line, 4px radius. |
| `.paper-tab` | document tabs (Resume / Letter / Questions / Packet); the active tab merges into the sheet below it. Also used for the inspector tabs. |
| `.stamp` + `-accent -copper -muted -danger -success -warning` | inked status label: mono 10.5px uppercase, 1px currentColor border, 2px radius, icon plus text. |
| `.thread`, `.thread-node` | the source-thread rail: 1px teal line, ringed node, filled when `data-active="true"`. |
| `.desk-paper` | white page surface with paper shadow that holds rendered pages. |
| `.kbd`, `.rule`, `.rule-double`, `.hairline`, `.scroll-quiet`, `.skeleton`, `.rise` | key caps, rules, thin scrollbars, loading shimmer, 320ms entrance. |

React primitives: `BrandMark` and `Wordmark` (`resume/studio`, slash in teal; mark = two offset page rectangles joined by a thread), `EmptyState`, `InlineError`, `Note` (info / warning / danger / success with icon and left rule) in `ui/feedback.tsx`; `Shell`, `CandidateSwitcher`, `CommandPalette`, `MobileNav`, `UserMenu` in `ui/shell`; the Evidence chips, `QuestionCard`, review tray (`ProposalCard` equivalent), `Outline`, `Preview`, atelier contact sheet and workflow graph live in their feature folders. Headless behaviour is Radix (dialog, dropdown, tabs, popover, tooltip, select, switch); visual styling is ours.

## Layout rules

- **Shell**: 56px sticky top bar (wordmark, candidate switcher, breadcrumb from `lg`, demo stamp, command palette, theme, account) over a 72px icon rail. Rail shows mono labels under 19px icons; the active item gets a teal tick. Settings is pinned to the bottom of the rail.
- **Below 640px**: rail is replaced by a bottom bar (Desk, Applications, Documents, More); More opens a sheet with the rest. Main content reserves 68px for it.
- **Content pages**: centred column, max 1180px, 16px gutter (32px from `sm`). Page header = eyebrow, serif title, one muted paragraph (max 58-70ch), hairline below.
- **Document workbench** (`/documents/:id`): outline editor 360-420px, paper preview flexible, inspector 360px (460px when the Changes tab is open). Below `xl` the inspector is a drawer toggled by a button; below `lg` the three become one-at-a-time panes (Write / Paper / Review) with a persistent save ribbon. The ribbon (status, revision, draft/approved) is always visible.
- **Application workbench**: case-file header (status, salary, mode, snapshot) then paper tabs Brief / Resume / Letter / Questions / Packet / Interview. Tab strips scroll horizontally on narrow screens instead of wrapping.
- **Grids**: a bare `.grid` is forced to a single `minmax(0, 1fr)` column in the base layer so a wide child can never push a phone layout past the viewport; `sm:`/`lg:grid-cols-*` utilities override it normally.
- **No horizontal page scroll** at 390, 768 or 1280px (asserted by `e2e/responsive.spec.ts`). Intentionally scrollable regions (workflow graph, paper preview, instruction text) are keyboard-focusable and labelled.

## Interaction and accessibility rules

- Visible focus everywhere: 2px solid `--focus` outline with 2px offset on `:focus-visible`; fields use border plus ring instead. A skip link is the first tab stop.
- Status uses text plus icon plus colour. Live regions: save ribbon (`role=status`), copy-ready notices (`aria-live=polite`), errors (`role=alert`).
- Touch targets grow to 44px on coarse pointers; icon buttons always carry an `aria-label`.
- Motion is 120-200ms transitions and a one-off 320ms entrance; `prefers-reduced-motion` reduces all of it to ~0.
- Interactive SVG (workflow graph) uses `role=button` nodes whose accessible name starts with the visible text, arrow-key movement, Enter to select, Delete for removable steps.
- Colour contrast is verified by axe (WCAG 2.2 AA tags) on every main page in light and dark; see `docs/TEST_REPORT.md`.
- Dialogs trap and return focus (Radix). Destructive or irreversible actions name their target in the label ("Revoke E2E token").

## What is deliberately not here

No dashboard score tiles, no stock illustrations, no gradients on surfaces, no glassmorphism, no chat bubbles with avatars. The AI is represented only by proposals (before/after with reason and sources), run ribbons and stamps.
