# Entailment rules for draft assertions

Reference for `factual-verification`. An assertion is supported only if a reader who knew nothing but the claim
value and its support excerpts would accept it as a restatement, not an extension.

## General rules

1. **No added information.** Anything in the assertion that is not in the claim (a number, a qualifier, a scope, a result) is unsupported, even if plausible.
2. **Generalization is allowed, specialization is not.** "Worked with PostgreSQL" is entailed by "designed PostgreSQL schemas"; the reverse is not.
3. **Weaker verbs are allowed, stronger verbs are not.** "Contributed to" is entailed by "led"; "led" is not entailed by "contributed to".
4. **Context must match.** Personal, academic, team, freelance and employment contexts are not interchangeable.
5. **Negations and hedges must match.** "Prototype" in the claim cannot become "system" or "platform" in the draft.

## Dates

| Claim | Draft | Verdict |
|---|---|---|
| 2019-06 to 2023-08 (month) | Jun 2019 – Aug 2023 | supported |
| 2019 to 2023 (year) | Jun 2019 – Aug 2023 | unsupported (invented precision) |
| 2019-06 to 2023-08 | 2019 – 2023 | supported (less precise) |
| 2019-06 to present | 2019 – 2024 | contradicted if run date is later and role is current; ambiguous otherwise |
| 2019-06 to 2023-08 | "4+ years" | ambiguous: 4 years 2 months supports "4 years", "4+ years" acceptable only if host duration calc confirms |

Durations ("five years of Python") must be computed from confirmed dated claims, without double counting overlaps,
and with professional and personal use distinguished. If the claim set cannot produce the number, it is unsupported.

## Numbers and metrics

A metric is supported only if the claim includes all of:

- the value (and baseline if the assertion is relative),
- the unit,
- the timeframe or measurement window,
- attribution (the candidate's work caused or contributed to it, as stated).

| Claim | Draft | Verdict |
|---|---|---|
| "Reduced p95 latency from 800 ms to 350 ms after query tuning, measured over two weeks" | "cut p95 latency by more than half" | supported (56% derivable from stated values) |
| same | "cut latency by 60%" | unsupported (rounding up) |
| "Tuned slow queries" | "improved performance by 30%" | unsupported, invented metric, blocker |
| "Team of 5 shipped feature X" | "led a team of 5" | unsupported (lead role absent) |
| "Served internal users in finance" | "served thousands of users" | unsupported |

Words like "about", "nearly", "over", "up to" do not make an unsupported number acceptable.

## Titles and employers

- Title must equal the confirmed title (case and abbreviations may vary: "Sr." for "Senior").
- Descriptors in parentheses ("team lead for four engineers") require their own confirmed claim.
- Employer names must match confirmed claims; former names may be shown as "Nimbus Ledger (now Arcwell Finance)" only if both are confirmed.

## Scope verbs

| Verb in draft | Requires claim stating |
|---|---|
| led, headed, managed | lead or management responsibility |
| designed, architected | design responsibility |
| owned | ownership or primary responsibility |
| built, implemented, developed | candidate implemented it (alone or with others) |
| contributed, supported, assisted | participation |
| launched, shipped | release occurred and candidate participated |

## Technologies

- Supported when a claim says the candidate used it in context.
- `repository_observed` claims support "the project uses X"; they do not support "proficient in X" unless the candidate attests to their use.
- Skills lists are assertions too. Each entry needs at least one usable claim.

## Motivation, company facts and personal facts

- Motivation statements ("I am drawn to Ferrowind's open-source tooling") need a candidate-confirmed motivation or preference claim. A company fact alone does not supply motivation.
- Company facts need a cited company source with fetched date.
- Work authorization, sponsorship, salary, availability and notice period need explicit candidate confirmation in scope for this application. Never infer from location, name, education or nationality.

## Ambiguity

Use `ambiguous` when:

- the claim wording admits two readings that differ materially,
- the support excerpt is truncated,
- derived arithmetic depends on an unstated assumption.

Ambiguous items touching numbers, dates, titles or scope prevent `factualIntegrity: pass` until the user resolves them.
