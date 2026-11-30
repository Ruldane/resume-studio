# Cover letter structure and tone

Reference for `cover-letter-writer`. Load when drafting, changing format or tone, or fitting a limit.

## Default shape (no employer limit)

| Paragraph | Purpose | Typical length |
|---|---|---|
| Opening | Role, employer, thesis in one or two sentences | 40–70 words |
| Argument 1 | Strongest direct evidence with context | 70–110 words |
| Argument 2 (and 3) | Second requirement or complementary strength | 60–100 words |
| Why this role | Confirmed motivation and/or cited fact | 40–80 words |
| Closing | Invitation to discuss; no pleading | 20–40 words |

Total 250–400 words, 3–5 paragraphs. Longer only when the user chooses it. If argument 3 is weaker than the
why-this-role paragraph, drop it.

## Formats

- **formal_letter**: optional sender block and date, recipient block only with known details, salutation, body, sign-off ("Kind regards," / "Sincerely,") and name.
- **email_body**: subject line, salutation, 150–300 words, sign-off with name and optional contact line. No date or address blocks.
- **portal_short**: plain paragraphs for a text field; usually no salutation or sign-off; often a hard character limit. One or two arguments.

## Salutations

- Known recipient (user-provided or named in the posting as the application contact): "Dear Dana Whitlow," (use the name as given; do not guess titles such as Mr./Ms.).
- Unknown: "Dear Hiring Team," or "Dear [Team] team," when the posting names the team.
- Never search for or guess a hiring manager's name.

## Tone variants

| Tone | Characteristics | Example opening |
|---|---|---|
| direct | Short sentences, thesis first, minimal courtesy | "I build and run Python billing services, and your Invoicing role is that job." |
| warm | First person, a little more context on what the candidate enjoys (only if confirmed) | "The part of my work I most enjoy is making billing reliable for the customers who depend on it, which is why the Invoicing role stood out to me." |
| formal | Complete sentences, no contractions, conventional courtesy | "I am applying for the Backend Engineer, Invoicing position. For four years I have developed and operated Python billing services at Orchard Lane Software." |
| concise | Fewest words that carry the argument; ideal for limits | "Four years owning Python billing services; I would like to bring that to your invoicing team." |

The warm example uses "most enjoy", which is a motivation statement: include it only when confirmed.

## Openings to avoid

- "I am writing to express my interest in..." as the entire opening sentence.
- "I am the perfect candidate for..." (unverifiable).
- "Ever since I was a child..." (narrative padding, usually unconfirmed).
- Quoting the company mission back without a confirmed personal link.

## Fitting a limit without silent truncation

Apply in order and report what changed:

1. Remove filler ("I believe that", "in order to", "very").
2. Merge the closing into the why-this-role paragraph.
3. Combine two arguments into one paragraph with one sentence each.
4. Drop the weakest argument and list it in `alternatives` as "Dropped: argument arg-3 (testing practice)".
5. Switch format to `portal_short`.

Never cut a sentence mid-way, never drop the thesis, never remove a scope qualifier ("personal project",
"as part of a team of four") to save characters: removing it changes the meaning.

## Grounded vs ungrounded sentences

| Grounded (claim-backed) | Ungrounded (do not write) |
|---|---|
| "I led the migration of 14 batch jobs to Airflow" (claim: led, 14, Airflow) | "I led a major transformation of our data platform" (scope inflated) |
| "In a personal project I built a RAG assistant over my own notes using FastAPI and pgvector" | "I have production RAG experience" (personal is not production) |
| "Your posting mentions on-call ownership; I joined our on-call rotation in 2024" | "I thrive under pressure" (no evidence, generic) |
| "Your engineering blog describes moving to event-driven services" (cited src) | "Your company is the leader in its field" (unsourced praise) |

## Closing lines

- "I would welcome the chance to discuss how I could contribute to the invoicing team."
- "Thank you for considering my application. I am happy to walk through the retry redesign in more detail."
- Availability ("I can start in January") only if a confirmed availability answer exists for this application.
