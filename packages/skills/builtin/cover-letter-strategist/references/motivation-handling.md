# Motivation handling

Reference for `cover-letter-strategist` and `cover-letter-writer`. Load whenever the letter needs a
"why this role / why this company" element.

## Principle

Motivation is a fact about the candidate, exactly like a job title or a date. It needs a source: a confirmed
candidate answer (`CandidateAnswer` with scope covering this application) or an explicit statement in the
current conversation that the candidate confirms. Generated enthusiasm is fabrication.

## Acceptable bases

| Basis | Example | How it may appear |
|---|---|---|
| Confirmed motivation | "I want to move from agency work to an in-house product team." (candidate answer, confirmed) | Stated in the candidate's voice, close to their wording |
| Cited employer-stated fact | Careers page: "We are rebuilding our routing engine in Rust." (src-co-4, fetched 2026-11-20) | "Your plan to rebuild the routing engine in Rust..." linked to a confirmed relevant claim |
| Role content | Posting: owns invoicing services | "The role's ownership of invoicing services..." |
| Inference | "The company probably values speed" | Never stated as fact; not used |

Combine a cited fact with a confirmed candidate interest whenever possible. A cited fact alone shows research,
not motivation; do not dress it up as personal enthusiasm.

## Questions to ask (pick at most two)

Ask concise, answerable questions. Offer Skip / Not sure.

1. "What specifically interests you about this role or team?"
2. "Is there anything about [employer] you want the letter to mention: their product, a public engineering post, their market, a location, a mission statement you actually care about?"
3. "Is there a practical reason for this move you are comfortable stating (for example, wanting larger-scale systems, moving to [city], returning to [domain])?"
4. "Have you used their product or worked with them before? If not, the letter will not suggest you have."

Do not ask about protected characteristics or family circumstances. If the candidate volunteers them, use them
only if they explicitly ask, and prefer neutral wording.

## Wording patterns

Suggested phrasing is a proposal. Mark it `suggested` until the candidate confirms it.

Grounded:
- "I am looking to move from client projects to owning a product over the long term, and this role's ownership of the invoicing platform is exactly that."
- "Your engineering team's write-up on moving routing to event-driven services caught my attention because I built a similar outbox-based design at Orchard Lane."

Not acceptable without confirmation:
- "I have always admired [employer]." (unconfirmed, and generic even if confirmed)
- "As a long-time user of your app..." (product familiarity)
- "I am passionate about logistics." (passion claim)
- "After speaking with your team..." (relationship)

## When no motivation is available

- Set `whyThisRole.basis = none` and `status = needs_input`.
- The writer may still produce a draft with the why-this-role paragraph replaced by a role-content paragraph
  ("The role's focus on X matches...") and must flag the draft as needing motivation before finalization.
- Never fill the gap with generic praise of the company.
