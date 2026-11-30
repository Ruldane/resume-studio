# Resume Studio — implementation handoff

This package contains an English specification for building the complete application. It is not application source code.

- `SPEC.md`: canonical product and engineering specification, design system, architecture, data model, skills, providers, MCP, HR workflow, cover letters, application questions, security, API, tests and milestone plan.
- `AGENTS.md`: persistent repository instructions for Codex and other coding agents.
- `CLAUDE.md`: Claude Code entry point importing the shared instructions.

## How to use

Extract these four files into the root of your project repository, then open the repository in Codex or Claude Code. Ask:

> Read SPEC.md and AGENTS.md in full. Implement Resume Studio according to the specification, starting with M0 and M1. Follow the original Editorial Intelligence Desk design. Build running code, not a mockup. Keep an implementation-status document with tests and acceptance criteria. Continue through the milestones, and do not mark untested integrations as complete.

For a later session:

> Read SPEC.md, AGENTS.md and docs/IMPLEMENTATION_STATUS.md. Inspect the current implementation and tests, then continue the next incomplete milestone. Preserve working features and report actual results.

The proposed stack and product name are defaults, not verified dependency integrations. The specification includes external reference links and the assumptions to validate during M0.
