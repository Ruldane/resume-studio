# Bullet patterns: grounded vs ungrounded

Reference for `comprehensive-resume-writer` and `achievement-optimizer`. A good bullet is specific, attributable
and readable in one pass. Every pattern below assumes the facts come from usable claims.

## Anatomy

`[Action verb matching the real role] + [what: system, process, artifact] + [how: methods, tools, constraints] + [result: confirmed outcome, if any]`

The result is optional. A precise bullet without a number is better than a precise-looking number nobody measured.

## Patterns

### 1. Build

"Designed and implemented [system] in [stack] to [purpose], [confirmed outcome or notable property]."

- Grounded: "Designed and implemented a rate-limit service in Go and Redis for the Tidewater public API, replacing per-instance limits with a shared token bucket."
- Ungrounded: "Architected a hyper-scalable rate-limiting platform handling billions of requests." (no claim for scale; inflated verb)

### 2. Improve

"Reduced/Improved [measured thing] from [before] to [after] by [method]." Only with confirmed before/after values, unit and timeframe.

- Grounded (metric confirmed): "Reduced the nightly invoice job from about 3 hours to 40 minutes by batching database writes and adding an index on customer_id."
- Grounded (no metric): "Shortened the nightly invoice job by batching database writes and indexing customer_id; the job no longer overlapped the morning reporting window."
- Ungrounded: "Improved performance by 30%." (no source for the figure)

### 3. Own and operate

"Owned [service/process] including [on-call, releases, monitoring], [confirmed responsibility scope]."

- Grounded: "Owned the release process for the Brackenridge mobile app, including the staged rollout checklist and crash-rate monitoring."
- Ungrounded: "Owned mission-critical infrastructure for millions of users." (scope invented)

### 4. Collaborate and lead (only when supported)

"Coordinated [n confirmed] teams to [outcome]" or "Mentored [n] [role] on [topic]."

- Grounded: "Mentored two interns on writing integration tests for the billing service."
- Ungrounded: "Led a cross-functional team of 12." (no leadership claim; number invented)

### 5. Analyze and decide

"Analyzed [data/problem] to [decision], [confirmed consequence]."

- Grounded: "Analyzed six months of support tickets to identify the three most frequent onboarding failures; findings shaped the Q3 onboarding redesign."
- Ungrounded: "Leveraged data-driven insights to drive strategic transformation." (no content)

### 6. Personal or academic project

"Built [project label: personal/academic/open source] [what] using [stack], [testing/deployment], [real outcome such as users or adoption only if confirmed]."

- Grounded: "Built a personal expense-splitting web app (TypeScript, SvelteKit, SQLite) with end-to-end tests in Playwright; used by the author's household."
- Ungrounded: "Launched a fintech startup app adopted by thousands." (personal project presented as a business; adoption invented)

### 7. Open-source contribution

"Contributed [specific change] to [project] ([merged PR, reviewed by maintainers])."

- Grounded: "Contributed the CSV export command to the open-source Larkspur CLI (merged pull request)."
- Ungrounded: "Core maintainer of Larkspur." (repository presence is not maintainer status)

## Verb calibration

| Evidence says | Acceptable verbs | Not acceptable without more evidence |
|---|---|---|
| Built it alone | built, designed, implemented, wrote | led, managed |
| Part of a team | contributed to, implemented [part], co-developed | built (alone), owned |
| Reviewed others' work | reviewed, advised | designed |
| Coordinated people without authority | coordinated, facilitated | managed, directed |
| Had direct reports | managed, led, hired (if confirmed) | — |
| Used a tool | used, worked with | expert in, mastered |

## Words to avoid unless the evidence makes them literal

spearheaded, revolutionized, world-class, cutting-edge, synergy, rockstar, ninja, best-in-class, seamless,
robust (as filler), passionate, results-driven, dynamic, leveraged (as filler), utilized (prefer "used").

## Length and shape

- One idea per bullet; usually one or two lines on the page.
- Start with the verb; keep tense consistent (past for previous roles, present for current responsibilities).
- Put the most requirement-relevant bullet first in each entry.
- Avoid repeating the same verb in consecutive bullets.
- Numbers as numerals with units; keep the source's precision ("about 3 hours" stays approximate if the candidate said "about").
