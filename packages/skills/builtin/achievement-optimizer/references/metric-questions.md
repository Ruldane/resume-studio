# Metric questions: ask, never estimate

Reference for `achievement-optimizer`. Resume Studio does not follow guidance (including the community skill
ResumeSkills `resume-quantifier`) that suggests approximating figures the candidate never measured, because a
number nobody measured, presented as an achievement, is an invented metric. Instead, ask a question the
candidate can answer from memory or records, and accept "I don't know".

## What a usable metric needs

| Element | Question to ask if missing |
|---|---|
| Value | "What was the number before and after?" |
| Unit | "Is that in minutes, requests per second, tickets per week, dollars?" |
| Timeframe | "Over what period was that measured?" |
| Attribution | "Which part of that change came from your work, and who else was involved?" |
| Source | "Where does the number come from (dashboard, report, review, your own measurement)?" |

If any element is missing, the metric stays out of the bullet. A qualitative outcome can still be used if it is supported.

## Question patterns by achievement type

### Speed or latency

- "Did the change make [process] faster? If you measured it, what were the before and after times?"
- "Was that measured at a typical load or at peak?"

### Cost

- "Did the change reduce a cost you can state, such as cloud spend or licence fees? Do you know the amount and period, and is it something you can share publicly?"

### Volume and scale

- "How many [users, records, requests, services] did the system handle while you worked on it, according to what source?"
- Ask about scale only when it affects relevance; do not pressure for big numbers.

### Quality and reliability

- "Did incidents, defects or failed runs change after your work? Do you have counts for a period before and after?"

### People and process

- "How many people used the tool or process you introduced, and is that the whole team or a subset?"
- "Did anyone formally adopt it (a team standard, a documented process)?"

### Revenue or business outcome

- "Was a business result attributed to this work by someone other than you (a report, a review, a launch note)? What exactly did it say?"

## Phrasing rules

- One fact per question. Do not ask "What metrics can you share about speed, cost and quality?"
- Offer the escape: every question accepts Skip, Unknown or Not applicable.
- Never suggest a number ("Was it around 30%?"). Suggesting a figure invites confirmation of a guess.
- Do not ask for confidential employer data; say the candidate can describe the outcome qualitatively instead.
- Ask at most three questions per run; prioritize bullets that support must-have requirements.
- Do not repeat a question the candidate skipped or answered "unknown" in this run.

## Qualitative outcomes that are acceptable without numbers

Use only when a claim supports them:

- Adoption: "adopted by the support team as its triage checklist"
- Replacement: "replaced the manual spreadsheet process"
- Enablement: "enabled the analytics team to query shipment events without engineering help"
- Risk removal: "removed the last service still reading plaintext credentials from config files"
- Timing relationship: "no longer overlapped the morning reporting window"

## Handling candidate answers

| Answer | Action |
|---|---|
| Precise, sourced value | Record as a candidate-attested claim proposal with value, unit, timeframe, attribution; use after confirmation |
| Approximate ("about 3 hours") | Keep the approximation word; do not sharpen it |
| Range ("between 20 and 30 minutes") | Use the range as given, or omit |
| Unknown | Write the qualitative variant; do not ask again this run |
| Confidential | Use a qualitative outcome; do not push |
