# Reconciliation rules (LinkedIn vs existing evidence)

Reference for `linkedin-context-extractor`.

## Supported archive files (allowlist)

| File | Use | Key headers |
|---|---|---|
| Profile.csv | Headline, summary, location | First Name, Last Name, Headline, Summary, Geo Location |
| Positions.csv | Work history | Company Name, Title, Description, Location, Started On, Finished On |
| Education.csv | Education | School Name, Start Date, End Date, Degree Name, Notes, Activities |
| Skills.csv | Self-listed skills | Name |
| Certifications.csv | Certifications | Name, Authority, Started On, Finished On, License Number, Url |
| Projects.csv | Projects | Title, Description, Url, Started On, Finished On |
| Languages.csv | Languages | Name, Proficiency |
| Publications.csv | Publications | Name, Published On, Description, Publisher, Url |
| Recommendations_Received.csv | Attributed context only | First Name, Last Name, Company, Job Title, Text, Creation Date, Status |

Header names vary between export versions. Map by normalized header (case-insensitive, trimmed); report any
header you cannot map. Never parse messages, connections, invitations, ad targeting, search queries,
contacts, inferences or login history files.

## Classification

| Situation | Reconciliation | Action |
|---|---|---|
| Same employer, title and dates (within same precision) | matches | Link to existing claim; no new claim needed |
| Same entity, LinkedIn adds description or project | enriches | Proposed claims attached to existing entity |
| Same employer, different title | conflicts (title) | Side-by-side; ask about promotion or naming |
| Same role, dates differ | conflicts (dates) | Side-by-side; ask which is correct |
| Different precision only (2019 vs 2019-03) | matches | Keep the more precise source as a candidate for confirmation, do not discard the other |
| Employer renamed (old vs new brand) | conflicts (employer) | Ask; never merge by name similarity alone |
| Role only on LinkedIn | new | Proposed; ask whether to include in CV |
| Role only on CV | none | Not reported as a conflict; absence on LinkedIn is not contradiction |

## Benign causes to mention (never to decide)

- Promotion within the same employer (LinkedIn often shows only the latest title).
- Contract or agency placement shown under the client name in one source and agency in the other.
- Offer date vs start date; last working day vs contract end.
- Company acquisitions and rebrands.
- Abbreviated titles ("Sr." vs "Senior") — normalize these as matches.

## Signals that are not evidence

- Endorsement counts and skill assessments badges (unless the candidate confirms the credential separately).
- Number of connections or followers.
- "Open to work" settings.
- Profile photo, pronouns, birthday — do not extract.

## Question style

One field per question, both values shown, neutral wording:
"LinkedIn lists your title at Pellmont Systems as 'QA Lead'; your CV says 'QA Analyst'. Which should we use,
or did you hold both (and when did it change)?"
