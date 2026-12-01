# ADR-0013: Offer card, employer ledger, duplicate roles and the candidate switcher

Status: accepted (2026-12-01). Scope: NEXT_STEPS items 23 (deterministic part) and 26 (deterministic part); no model calls.

## Offer overview card (`services.applicationInsight.offerCard`, `addSkill`)

- Built only from the stored job snapshot, its requirements and the stored matching. The summary is labelled "From the
  posting text": the first responsibility lines and requirement counts, never generated text.
- Matrix statuses map the matching grades: `direct` = have, confirmed evidence; `unknown` with cited unconfirmed claims =
  have, unconfirmed (action: confirm in the evidence vault); `unknown` without evidence or a confirmed `missing` = missing
  (action: add this skill); `transferable`, `partial` and `conflicting` keep their own label. Nothing is "missing" because of
  silence; the card says "Nothing in your evidence mentions it yet".
- "Add this skill" goes through `services.profile.apply` (user-declared Profile entry, so the claim is confirmed exactly like
  any Profile edit, scope `profile:write` for tokens). The optional "how" is stored as a bullet of the chosen experience entry
  in the user's words; it requires an experience entry. Matching is then re-run (a token without `applications:write` keeps the
  Profile change and gets `rematched: false`). The requirement must belong to the application's own snapshot.
- The deviation from the planned wording ("created as a PROPOSED claim") is deliberate: the user's own Profile statement is
  confirmed by definition (ADR-0010), and the form states "Only add what is true".
- Posting links are shown only for http(s) URLs; anything else counts as pasted text.

## Employer story ledger (`services.applicationInsight.employerLedger`)

- Employers are grouped case-insensitively on the trimmed, whitespace-collapsed company name (same key as the Desk).
- "Sent" means approved, exported or packaged here (the app never sends anything). Documents count when `approved_version_id`
  is set; the approval date is the version's creation date. Answers count at their latest approved revision.
- Contradiction alerts (`ledger-checks.ts`) compare normalized numbers, dates and words, never meaning: role dates across
  resumes (same company, similar title), salary ranges that do not overlap in the same currency, notice period or start dates
  more than 7 or 14 days apart, stated years of experience differing by 2 or more, and motivation answers for the same employer
  with very low word overlap. Every alert carries both quotes and links. They are prompts to check, not accusations.
- Page `/companies/[name]?candidateId=`; linked from the Desk "Companies" rows and the application header. Print CSS hides the
  shell chrome.

## Duplicate roles across sources (`evidence-merge.ts`)

- Read side only: no claim is deleted, edited or re-statused. A Profile role and an imported role at the same normalized
  company with non-disjoint dates and a similar title (or identical date range) are folded; each imported role joins at most
  one Profile role. Inside a folded role, twin claims (same title, same dates, same bullet text, same skill) are shown once,
  with the sources of both. Different dates stay separate claims. Rejected and superseded claims never take part.
- Applied in the vault list (`listClaims`, `merged: false` to disable), the status counts, matching (`compute` grades against
  one entry) and the offer card sources. No migration: links are derived, not stored.

## Candidate switcher

- Pages that belong to one candidate render `ViewedCandidate`; the bar then shows that candidate and the active-candidate
  cookie follows (one attempt per viewed candidate, only for candidates the user can see). Choosing another candidate while a
  candidate-bound page is open leaves it (same page of the other candidate under `/candidates/[id]`, else the Desk).
