# STAR stories and limit fitting

Reference for `application-answer-writer`.

## STAR, done properly

| Part | Content | Typical share of length |
|---|---|---|
| Situation | Context in one sentence: where, what system or team, what was at stake | 10–15% |
| Task | The candidate's specific responsibility, not the team's goal | 10–15% |
| Action | What the candidate did, in order, with technical or interpersonal specifics; use "I" for own actions and "we" for team actions accurately | 45–55% |
| Result | Confirmed outcome: metric with unit and timeframe if confirmed, otherwise a supported qualitative outcome; what the candidate learned only if asked | 15–25% |

Rules:

- The Result must be real. If the candidate has not confirmed an outcome, write S/T/A, set
  `needs_confirmation`, and ask: "What changed after this? If there is a number, what was it, over what period,
  and how was it measured?"
- Do not estimate or round a metric into existence. "Reduced incidents" is acceptable only if the candidate
  confirmed that incidents went down.
- Keep "I" and "we" honest. Team outcomes are presented as team outcomes.

### Example (fictional, grounded)

Question: "Tell us about a time you improved the reliability of a service. (max 1000 characters)"

> At Orchard Lane Software our invoicing service retried failed card payments in a single nightly batch, so a
> processor outage could delay hundreds of retries by a day. I was asked to make retries safe to run
> continuously. I moved retry scheduling onto an event queue with an outbox table, added idempotency keys so a
> payment could never be charged twice, and wrote integration tests that replayed a recorded outage. After
> release, retries ran within minutes instead of overnight, and in the following quarter we had no duplicate
> charges, which had happened twice the year before.

Every element maps to confirmed claims (queue, outbox, idempotency keys, tests, minutes vs overnight, duplicate
charge history).

## Counting

- Default `countMode` is Unicode codepoints (an emoji or accented letter counts as one). `utf16` counts surrogate
  pairs as two; `utf8_bytes` counts bytes. Use the employer's stated method when known.
- Words: whitespace-separated tokens after trimming. Hyphenated terms count as one word.
- Report `{ method, chars, words, limit, remaining }`. `remaining` may be negative only in an `invalid` proposal.
- Line breaks count as characters.

## Fitting a limit (bounded revision, never truncation)

When a draft exceeds the limit, rewrite in this order and re-count after each step:

1. Remove filler and hedges ("I believe", "in order to", "really", "various").
2. Compress Situation and Task into one sentence.
3. Replace lists of technologies with the two or three that matter for the question.
4. Drop secondary actions; keep the decisive one.
5. Keep the Result and all scope qualifiers ("personal project", "as part of a team of four"). Removing a qualifier changes the meaning and is not allowed.
6. If still over, provide the best compliant version and explain what was dropped in `rationale`.

Never cut at the character limit, never end mid-sentence, never use ellipses to signal a cut.

## Concise alternative

For long text, behavioral and technical questions, include one `alternatives` entry labeled `concise`,
roughly 50–60% of the main answer's length, with the same facts minus secondary detail. It lets the candidate
choose density without another request.

## Default lengths when no limit is known

| Type | Default |
|---|---|
| motivation, fit | 120–200 words |
| behavioral, technical | 200–300 words |
| short_text | the value only |
| long_text (other) | 150–250 words |

State the assumption and ask for the real limit.
