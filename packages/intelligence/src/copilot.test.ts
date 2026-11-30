import { describe, expect, it } from 'vitest';
import {
  answerPolarity,
  classifyApplicationQuestion,
  consistencyFindings,
  extractNumbers,
  extractProperNames,
  groundingFindings,
  type ResumeFacts,
} from './copilot';

describe('classifyApplicationQuestion', () => {
  it('detects type, limit and sensitivity, and never lets the model draft sensitive facts', () => {
    const rag = classifyApplicationQuestion('Describe your production RAG experience (500 characters)');
    expect(rag.limits.maxChars).toBe(500);
    expect(rag.modelDraftable).toBe(true);
    const sponsor = classifyApplicationQuestion('Will you require visa sponsorship now or in the future?');
    expect(sponsor.type).toBe('work_authorization');
    expect(sponsor.sensitivity).not.toBe('normal');
    expect(sponsor.modelDraftable).toBe(false);
    for (const t of [
      'What are your salary expectations?',
      'Have you ever been convicted of a criminal offence?',
      'Do you have any health conditions we should know about?',
      'Please state your gender (voluntary).',
      'Are you legally authorized to work in the EU?',
    ]) {
      const c = classifyApplicationQuestion(t);
      expect(c.modelDraftable, t).toBe(false);
      expect(c.requiresConfirmation, t).toBe(true);
    }
    expect(classifyApplicationQuestion('Have you ever been convicted of a crime?').sensitivity).toBe(
      'sensitive',
    );
  });
});

describe('extraction helpers', () => {
  it('normalises numbers and finds proper names beyond sentence starts', () => {
    expect(extractNumbers('Served 40,000 contracts, cut latency by 60% in 2021.').sort()).toEqual(
      ['2021', '40000', '60%'].sort(),
    );
    const names = extractProperNames(
      'Today I work with Harbourline Freight and FastAPI. Dear Ms Patel, thanks.',
    );
    expect(names).toContain('Harbourline Freight');
    expect(names).toContain('FastAPI');
    expect(names).not.toContain('Today');
  });
});

const SRC = {
  claims: [
    'Designed an event-driven shipment tracking service in Go and Kafka serving 40 carriers',
    'Senior Backend Engineer, Harbourline Freight',
  ],
  job: 'Applied AI Engineer at Lumenvale Analytics. Remote, EU.',
  research: ['Lumenvale Analytics builds retrieval-based assistants.'],
  userTexts: [] as string[],
  resume: 'Avery Lindqvist. Senior Backend Engineer at Harbourline Freight since 2021.',
};

describe('groundingFindings (A17)', () => {
  const opts = { subject: 'Cover letter', kind: 'letter' as const };

  it('accepts text built only from supplied sources', () => {
    const f = groundingFindings(
      'At Harbourline Freight I designed a tracking service in Go and Kafka that served 40 carriers. Lumenvale Analytics builds retrieval assistants.',
      SRC,
      { ...opts, salutation: 'Dear Hiring Team,', hasConfirmedMotivation: false },
    );
    expect(f).toEqual([]);
  });

  it('flags invented numbers, organisations and a made-up recruiter', () => {
    const f = groundingFindings(
      'I grew revenue by 300% at Zenith Robotics after Jordan Smith hired me.',
      SRC,
      {
        ...opts,
        salutation: 'Dear Ms. Priya Raman,',
      },
    );
    const codes = f.map((x) => x.code);
    expect(codes).toContain('ungrounded_number');
    expect(codes).toContain('ungrounded_name');
    expect(codes).toContain('unconfirmed_recipient');
    expect(f.filter((x) => x.severity === 'blocker').length).toBeGreaterThanOrEqual(3);
  });

  it('accepts a recipient the user confirmed and blocks unconfirmed enthusiasm', () => {
    const withUser = groundingFindings(
      'Thank you.',
      { ...SRC, userTexts: ['Recruiter: Priya Raman'] },
      { ...opts, salutation: 'Dear Ms. Raman,' },
    );
    expect(withUser.map((x) => x.code)).not.toContain('unconfirmed_recipient');
    const passion = groundingFindings(
      'I have always admired your team and am passionate about retrieval.',
      SRC,
      opts,
    );
    expect(passion.map((x) => x.code)).toContain('unconfirmed_motivation');
    const ok = groundingFindings('I am passionate about retrieval.', SRC, {
      ...opts,
      hasConfirmedMotivation: true,
    });
    expect(ok.map((x) => x.code)).not.toContain('unconfirmed_motivation');
  });
});

const RESUME: ResumeFacts = {
  roles: [
    {
      organization: 'Harbourline Freight (fictional)',
      title: 'Senior Backend Engineer',
      startYear: 2021,
      endYear: null,
    },
    {
      organization: 'Ledgerly Payments (fictional)',
      title: 'Backend Engineer',
      startYear: 2018,
      endYear: 2021,
    },
    {
      organization: 'Northwind Analytics (fictional)',
      title: 'Software Developer',
      startYear: 2016,
      endYear: 2017,
    },
  ],
  projects: [{ name: 'Quarry', nonProduction: true }],
  text: 'Senior Backend Engineer Harbourline Freight Quarry personal open-source project not deployed as a production service',
};

describe('consistencyFindings (A19)', () => {
  const base = { resume: RESUME, asOfYear: 2026 };

  it('passes consistent statements', () => {
    expect(
      consistencyFindings({
        ...base,
        statements: [
          {
            subject: 'Cover letter',
            text: 'As a Senior Backend Engineer at Harbourline Freight since 2021 I built Quarry, a personal project. I bring eight years of experience.',
          },
        ],
      }),
    ).toEqual([]);
  });

  it('reports title, date, experience and project-scope contradictions', () => {
    const f = consistencyFindings({
      ...base,
      statements: [
        {
          subject: 'Cover letter',
          text: 'I worked as Lead Backend Engineer at Harbourline Freight since 2018. I have 25 years of experience. I ran Quarry in production for customers.',
        },
      ],
    });
    expect(f.map((x) => x.code).sort()).toEqual(
      ['date_mismatch', 'experience_overstated', 'scope_conflict', 'title_mismatch'].sort(),
    );
    expect(f.every((x) => x.severity === 'blocker' && x.subject === 'Cover letter')).toBe(true);
  });

  it('catches authorization contradictions between the letter and an answer, in both directions', () => {
    const q = 'Will you require visa sponsorship now or in the future?';
    const yes = consistencyFindings({
      ...base,
      statements: [{ subject: 'Cover letter', text: 'I do not require sponsorship to work in the EU.' }],
      answers: [{ subject: 'Answer 2', questionText: q, type: 'work_authorization', value: true }],
    });
    expect(yes.map((x) => x.code)).toEqual(['authorization_conflict']);
    const no = consistencyFindings({
      ...base,
      statements: [{ subject: 'Cover letter', text: 'I will need visa sponsorship.' }],
      answers: [{ subject: 'Answer 2', questionText: q, type: 'work_authorization', value: 'No' }],
    });
    expect(no.map((x) => x.code)).toEqual(['authorization_conflict']);
    expect(answerPolarity('Yes, I do')).toBe(true);
    expect(answerPolarity('maybe')).toBeNull();
  });
});
