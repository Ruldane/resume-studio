# ADR-0015: Interview log per application, counted in Results

Status: accepted (2026-12-04). Extends ADR-0012 (MCP parity).

## Context
Results counted interviews only from the application status ("interviewing"). The user wants to track each interview of an
application (type, format, date, people) and, after it, what happened: the questions, their strengths, what to improve, how
it felt and the outcome, flexible enough for any process, and to read across applications what comes back.

## Decision
- **One row per interview** in `application_interviews`, owned by the candidate (composite FK to the application, cascade on
  delete, part of the privacy export and deletion). Columns hold what lists sort and count on (kind, format, status, outcome,
  round, scheduled time, duration, ratings); `details` (jsonb) holds the text and lists. `InterviewFields` in the domain package
  validates both. Types: recruiter screen, hiring manager, technical, live coding, take-home, system design, behavioral, case
  study, presentation, team fit, founder, executive, reference check, final, other, with a free label.
- **Patches change only what they name.** The schema has no defaults; a create fills gaps from `INTERVIEW_DEFAULTS` (zod 4
  applies defaults inside `.partial()`, which reset untouched fields in a career lens edit before).
- **Status follows.** Logging an interview moves an application not yet at the interview stage to "interviewing", unless the
  caller says not to. Results also counts an application with a logged interview (not cancelled, rescheduled or no-show) as
  answered and interviewed, whatever its status.
- **Insights are counts of the candidate's own notes**: next interviews, past ones still "planned" (debrief due), counts,
  outcomes and average ratings by type, recurring strengths and things to improve (case-insensitive), tags and the questions
  marked as gone poorly. No model reads or scores the log; nothing predicts an outcome.
- **Sending date.** "Mark as applied" takes an optional past day (`appliedOn`, stored at noon UTC). An application already
  further along (recruiter contacted, interviewing, offer...) keeps its status and only gets the date.
- **MCP parity:** `list_application_interviews`, `list_candidate_interviews`, `get_application_interview`,
  `get_interview_insights` (`jobs:read`), `log_application_interview`, `update_application_interview`,
  `delete_application_interview` (`applications:write`), and `appliedOn` on `mark_application_applied` (`approve`).

## Consequences
- The Interview tab of an application starts with the log; Results has an Interviews section.
- Interviewer names and notes are personal data of the candidate's process: never logged, exported with the candidate.
