import { describe, expect, it } from 'vitest';
import { extractRequirementsHeuristic } from './requirements';

// Synthetic job posting (no real employer).
const JOB = `Senior AI Engineer at Northwind Synthetic Labs
Location: Lisbon, Portugal (Hybrid)

About Northwind Synthetic Labs
We build document intelligence tools. Our team values Python and craft.

Responsibilities
- Design and ship retrieval-augmented generation (RAG) services
- Mentor engineers on code review

Requirements
- 5+ years of professional Python experience
- Hands-on experience with RAG and vector databases
- Kubernetes in production
- Bachelor's degree in Computer Science or equivalent experience
- Must be authorized to work in the EU

Nice to have
- Experience with LangChain
- Familiarity with k8s operators

Salary: €70,000 – €85,000 per year
`;

describe('extractRequirementsHeuristic', () => {
  const result = extractRequirementsHeuristic(JOB);
  const byCanonical = (c: string) => result.requirements.filter((r) => r.canonical === c);

  it('detects sections from headings', () => {
    expect(result.sections.map((s) => s.kind)).toEqual([
      'intro',
      'about',
      'responsibilities',
      'requirements',
      'preferred',
    ]);
  });

  it('assigns must priority under a requirements heading with heuristic evidence', () => {
    const [python] = byCanonical('Python').filter((r) => r.section === 'requirements');
    expect(python).toMatchObject({ priority: 'must', weight: 3, type: 'experience' });
    expect(python!.priorityEvidence).toBe('heuristic: section heading "Requirements"');
    expect(python!.yearsRequired).toBe(5);
  });

  it('splits a skill line with several terms into one requirement per cluster with exact spans', () => {
    const rag = byCanonical('Retrieval-augmented generation').find((r) => r.section === 'requirements');
    const vdb = byCanonical('Vector databases')[0];
    expect(rag).toBeDefined();
    expect(vdb).toBeDefined();
    expect(JOB.slice(rag!.span.start, rag!.span.end)).toBe('RAG');
    expect(JOB.slice(vdb!.span.start, vdb!.span.end)).toBe('vector databases');
    expect(rag!.context).toBe('Hands-on experience with RAG and vector databases');
  });

  it('keeps the strongest priority for repeated clusters and records duplicate spans', () => {
    const k8s = byCanonical('Kubernetes');
    expect(k8s).toHaveLength(1);
    expect(k8s[0]!.priority).toBe('must');
    expect(k8s[0]!.duplicateSpans).toHaveLength(1);
    expect(JOB.slice(k8s[0]!.duplicateSpans[0]!.start, k8s[0]!.duplicateSpans[0]!.end)).toContain('k8s');
  });

  it('marks responsibilities as other/responsibility with weight 1', () => {
    const resp = result.requirements.filter((r) => r.section === 'responsibilities');
    expect(resp.length).toBeGreaterThanOrEqual(2);
    for (const r of resp) {
      expect(r).toMatchObject({ priority: 'other', type: 'responsibility', weight: 1 });
    }
  });

  it('assigns preferred under a nice-to-have heading', () => {
    const lc = byCanonical('LangChain')[0];
    expect(lc).toMatchObject({ priority: 'preferred', weight: 2 });
    expect(lc!.priorityEvidence).toBe('heuristic: section heading "Nice to have"');
  });

  it('classifies credentials and logistics', () => {
    expect(result.requirements.find((r) => /Bachelor/.test(r.phrase))?.type).toBe('credential');
    const auth = result.requirements.find((r) => /authorized to work/.test(r.phrase));
    expect(auth).toMatchObject({ type: 'logistics', priority: 'must' });
    expect(auth!.priorityEvidence).toBe('must');
  });

  it('records exact span offsets for every requirement', () => {
    for (const r of result.requirements) {
      expect(JOB.slice(r.span.start, r.span.end)).toBe(r.phrase);
    }
  });

  it('does not extract requirements from the About section', () => {
    expect(result.requirements.some((r) => r.section === 'about')).toBe(false);
  });

  it('extracts explicit structured fields', () => {
    expect(result.fields.title?.value).toBe('Senior AI Engineer');
    expect(result.fields.employer?.value).toBe('Northwind Synthetic Labs');
    expect(result.fields.location?.value).toBe('Lisbon, Portugal (Hybrid)');
    expect(result.fields.workMode?.value).toBe('hybrid');
    expect(result.fields.seniority?.value).toBe('senior');
    expect(result.fields.salary?.value).toMatchObject({
      min: 70000,
      max: 85000,
      currency: 'EUR',
      period: 'year',
    });
    expect(JOB.slice(result.fields.title!.span.start, result.fields.title!.span.end)).toBe(
      'Senior AI Engineer',
    );
  });

  it('records visa wording only when stated', () => {
    expect(result.fields.workAuthorization?.value.sponsorship).toBeNull();
    expect(result.fields.workAuthorization?.value.text).toMatch(/authorized to work/);
  });
});

describe('extractRequirementsHeuristic with sparse input', () => {
  it('returns null fields instead of inferring them', () => {
    const r = extractRequirementsHeuristic('We are looking for someone great.\n- Python');
    expect(r.fields).toEqual({
      title: null,
      employer: null,
      location: null,
      workMode: null,
      seniority: null,
      employmentType: null,
      salary: null,
      workAuthorization: null,
    });
    expect(r.requirements).toHaveLength(1);
    expect(r.requirements[0]).toMatchObject({ canonical: 'Python', priority: 'other', weight: 1 });
    expect(r.requirements[0]!.priorityEvidence).toBe('heuristic: no priority wording or heading');
  });

  it('uses line wording over the section heading', () => {
    const r = extractRequirementsHeuristic('Requirements\n- Go experience is a plus\n- Python required');
    expect(r.requirements.find((x) => x.canonical === 'Go')).toMatchObject({
      priority: 'preferred',
      priorityEvidence: 'a plus',
    });
    expect(r.requirements.find((x) => x.canonical === 'Python')).toMatchObject({
      priority: 'must',
      priorityEvidence: 'required',
    });
  });

  it('detects stated visa sponsorship refusal', () => {
    const r = extractRequirementsHeuristic('Engineer\nWe are unable to sponsor visas for this role.');
    expect(r.fields.workAuthorization?.value.sponsorship).toBe(false);
  });

  it.each([
    'Visa sponsorship is not available for this role.',
    'Sponsorship is unavailable.',
    'Visa sponsorship is not offered.',
  ])('detects passive sponsorship refusal: %s', (line) => {
    const r = extractRequirementsHeuristic(`Engineer\n${line}`);
    expect(r.fields.workAuthorization?.value.sponsorship).toBe(false);
  });

  it('handles an empty posting', () => {
    const r = extractRequirementsHeuristic('');
    expect(r.requirements).toEqual([]);
    expect(r.method).toBe('heuristic');
  });
});

describe('extractRequirementsHeuristic field rules', () => {
  it('does not infer a currency from a bare dollar sign and reads remote mode', () => {
    const r = extractRequirementsHeuristic('Backend Developer\nFully remote.\nPay: $120k - $140k per year');
    expect(r.fields.salary?.value).toMatchObject({
      min: 120000,
      max: 140000,
      currency: null,
      symbol: '$',
      period: 'year',
    });
    expect(r.fields.workMode?.value).toBe('remote');
  });

  it('takes the employer from an "About <Name>" heading when no other source states it', () => {
    const r = extractRequirementsHeuristic('Data Analyst\n\nAbout Contoso Synthetic\nWe make things.');
    expect(r.fields.employer?.value).toBe('Contoso Synthetic');
    expect(r.fields.title?.value).toBe('Data Analyst');
  });

  it('finds the title on an early line when the posting starts with a banner line', () => {
    const r = extractRequirementsHeuristic(
      'SYNTHETIC DEMO POSTING\nPlatform Engineer\nCompany: Fabrikam Freight (fictional)\n\nRequirements\n- Go',
    );
    expect(r.fields.title?.value).toBe('Platform Engineer');
    expect(r.fields.employer?.value).toBe('Fabrikam Freight (fictional)');
  });

  it('does not take a title from a sentence further down the posting', () => {
    const r = extractRequirementsHeuristic(
      'Acme Careers\nWe are hiring.\nJoin us\nOur engineer team ships daily\n\nRequirements\n- Go',
    );
    expect(r.fields.title ?? null).toBeNull();
  });
});
