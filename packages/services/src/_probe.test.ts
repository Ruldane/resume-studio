import { extractRequirementsHeuristic } from '@resume-studio/intelligence';
import { it } from 'vitest';

const JOB = `Applied AI Engineer
Company: Lumenvale Analytics (fictional)
Location: Remote (EU time zones)
Salary: €85,000 – €105,000 per year

About Lumenvale Analytics
Lumenvale Analytics is a fictional company used for demonstration. We build retrieval-based assistants for synthetic enterprise customers.

What you will do
- Design and ship retrieval-augmented generation (RAG) services
- Build evaluation harnesses for LLM features

Requirements
- Strong Python skills
- Experience with RAG pipelines and vector databases
- Kubernetes in production
- Production LLM evaluation experience
- PostgreSQL
- Docker

Nice to have
- Experience with FastAPI

Visa sponsorship is not available for this role. Candidates must already have the right to work in the EU.
`;
it('probe', () => {
  const r = extractRequirementsHeuristic(JOB);
  console.log(JSON.stringify(r.fields, null, 1));
  console.log(
    r.requirements
      .map(
        (x) =>
          `${x.canonical} | ${x.phrase} | ${x.priority} | ${x.type} | ${x.section} | ${x.priorityEvidence}`,
      )
      .join('\n'),
  );
  console.log(r.sections.map((s) => s.kind + ':' + s.heading).join(','));
});
