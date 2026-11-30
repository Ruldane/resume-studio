# Question types: handling guide

Reference for `application-answer-writer`. Types match `QuestionType` in `@resume-studio/domain`.

| Type | Evidence needed | Structure | Status gate |
|---|---|---|---|
| motivation | Confirmed motivation answers; cited company research | 2–4 sentences: what draws the candidate (confirmed), what in the role/company connects (cited), what they bring | needs_confirmation if no confirmed motivation |
| fit | Direct and transferable matches for top requirements | Lead with strongest direct evidence; one transferable point with honest framing | draft/ready |
| technical | Claims about implementation, architecture, testing, deployment, role | What was built, how, the candidate's part, outcome if confirmed, scope label | needs_confirmation if scope (production, ownership) unclear |
| behavioral | A STAR story from the answer bank or confirmed claims | Situation, Task, Action, Result; Result must be real | needs_confirmation if result missing |
| short_text | Field-specific fact (URL, name, title) | Exact value | ready only if value confirmed |
| long_text | Depends on content | Choose content type by wording; concise alternative required | as content type |
| yes_no | The underlying fact | Option ID only | needs_confirmation if fact unconfirmed or material eligibility |
| single_choice | The underlying fact | One option ID from options | as yes_no |
| multiple_choice | Facts for each option | Option IDs for options supported by confirmed evidence only | needs_confirmation for options with unknown evidence |
| numeric | Confirmed dates or values | Number plus `calculation` | needs_confirmation if dates are year-only or overlapping ambiguously |
| availability | Confirmed per-application availability / notice / relocation willingness | Exact confirmed value | needs_confirmation, value null, until confirmed |
| salary | Confirmed expectation: amount or range, currency, period, gross/net | Exact confirmed value in employer's requested format | needs_confirmation, value null, until confirmed |
| work_authorization | Candidate's explicit answer for this application | Option ID or exact text the candidate gave | needs_confirmation, value null, until confirmed; never inferred |
| demographic | Explicit user-entered answer or skip | The decline option if offered, or the user's answer | Optional; never inferred, recommended or reused |
| custom | Depends | Preserve wording; ask about constraints | needs_confirmation when unclear |

## Motivation without inventing it

Acceptable: "I want to move from agency projects to owning one product long term (confirmed). Your invoicing
team owns the billing platform end to end, which is the kind of ownership I am looking for."

Not acceptable without confirmation: "I have always dreamed of working at Tidewater Freight."

## Years of experience calculation

1. Take confirmed intervals for the relevant competency (professional only, unless the question asks otherwise).
2. Normalize to months, counting start and end months inclusively. Ongoing roles end at the snapshot month.
3. Merge overlapping intervals so concurrent roles are not double counted.
4. Sum and convert: report whole years rounded down unless the form accepts decimals.
5. Show the calculation:

```text
Python, professional (inclusive months):
  Orchard Lane Software 2022-03 → 2026-11 = 57 months
  Brightwell Analytics 2020-09 → 2022-04 = 20 months (overlap 2022-03 → 2022-04 = 2 months)
  Merged interval 2020-09 → 2026-11 = 57 + 20 − 2 = 75 months = 6 years 3 months → answer 6
Personal projects excluded (question asks for professional experience).
```

If a date is year-only (for example, "2019–2020"), report the conservative and generous bounds and ask:
"Between 1 and 2 years depending on exact months; can you confirm the start and end months?"

## Eligibility and legal-status questions

- Ask the exact employer question back to the candidate with the options; do not reword it into a different legal concept.
- Do not assume that a current location, school or past job implies the right to work.
- Do not provide legal advice; if the candidate is unsure, suggest they check with the relevant authority or the employer.
- Record the confirmation as scoped to this application.

## Salary

Ask for: amount or range, currency, period (annual, monthly, hourly), gross or net, and whether the candidate
prefers to state "negotiable" if the field allows text. Never derive a figure from market data or the posting
range unless the candidate explicitly chooses that figure.

## AI-usage declarations

Answer according to the candidate's own statement about how they used tools (including Resume Studio) in
preparing the application. If the candidate has not said, ask. Never claim no AI was used when it was.
