# Question bank

Reference for `candidate-interviewer`. Templates per gap kind. Replace bracketed parts with the specific
project, employer or claim. Each template is neutral and allows "I don't know".

## Contribution and ownership

- "On [project], which parts did you personally design or write, and which were done by others?"
- "Was [repository] started by you, forked from another project, or a team repository you contributed to?"
- "Roughly what share of the [component] code did you write: most of it, a significant part, or smaller fixes?"

Avoid: "You built all of this, right?"

## Deployment and production

- "Was [project] used by real users or customers, an internal team, or only by you for learning?"
- "Where did [service] run (for example a cloud provider, on-premise servers, your laptop)? Was it monitored?"
- "Is [project] still in use? If not, when did it stop?"

Avoid assuming production because a repository has a Dockerfile or CI file.

## Scale

- "Do you know approximately how many users, requests, records or files [system] handled? Only answer if you have a figure you're comfortable stating."
- "How many services or teams depended on [component]?"

## Outcomes and metrics

Ask for all parts of a metric in one question:

- "Do you know a before and after for [change], for example time, error count, cost or adoption? If yes: the values, the unit, when it was measured, and what your part was."
- "Was the result of [initiative] recorded anywhere (a report, dashboard, review)? It's fine if not."

Never offer a suggested number or range.

## Leadership and collaboration

- "Did you lead, coordinate or mentor anyone on [project]? If yes, in what capacity (formal manager, tech lead, informal mentor)?"
- "Who made the final technical decisions on [project]: you, a lead, or the team together?"

## Dates and chronology

- "When did you start and finish at [employer]? Month and year are enough; year only is fine if that's all you know."
- "Your CV shows [role A] and [role B] overlapping in [period]. Was one of them part-time, contract or a transition period?"
- Gaps: "Is there anything from [period] you'd like to include, such as study, caregiving, freelance work, or nothing at all? Leaving it as is is completely fine."

The gap question is optional and never implies that a gap needs justification.

## Transferable experience

- "The role asks for [requirement]. Have you done something similar under a different name, for example [adjacent activity]? If not, that's fine."
- "In your [previous field] work, did you [analogous task]? Describe one concrete example if so."

## Context

- "Was [project] part of your job, a course, a freelance engagement, or personal time?"
- "Was [certification/course] completed, in progress, or audited?"

## Answer handling

| Answer | Result |
|---|---|
| Clear and specific | Atomic proposed facts, `candidate_attested` |
| Vague but positive ("much faster") | Qualitative proposed fact plus at most one follow-up for the figure |
| Skip / Unknown / Not applicable | No fact; gap closed for this run |
| Contradicts vault | Proposed fact plus conflict for explicit resolution |
| Requests invention | Decline, keep unknown, offer qualitative framing |
