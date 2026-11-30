import {
  DEFAULT_STYLE,
  type DocumentBlock,
  type ResumeDocument,
  type ResumeEntry,
} from '@resume-studio/domain';

/**
 * SYNTHETIC DEMO DATA. "Avery Lindqvist" is a fictional person. Organisations are fictional.
 * No real personal information is contained in this fixture (§18.1).
 */
export const DEMO_CANDIDATE_ID = '00000000-0000-4000-8000-00000000a001';
export const DEMO_CANDIDATE_B_ID = '00000000-0000-4000-8000-00000000b001';

let seq = 0;
const b = (text: string, kind: DocumentBlock['kind'] = 'bullet'): DocumentBlock => ({
  id: `blk-${(++seq).toString().padStart(3, '0')}`,
  kind,
  text,
  claimIds: [],
  requirementIds: [],
  locked: false,
});

const entry = (e: Partial<ResumeEntry> & Pick<ResumeEntry, 'id' | 'kind' | 'title'>): ResumeEntry => ({
  description: [],
  bullets: [],
  items: [],
  claimIds: [],
  locked: false,
  ...e,
});

export function buildDemoResume(): ResumeDocument {
  seq = 0;
  return {
    schemaVersion: 1,
    kind: 'resume',
    candidateId: DEMO_CANDIDATE_ID,
    locale: 'en-GB',
    header: {
      fullName: 'Avery Lindqvist',
      email: 'avery.lindqvist@example.com',
      phone: '+44 20 7946 0000',
      location: 'Bristol, United Kingdom',
      links: [
        { label: 'github.com/avery-demo', url: 'https://github.com/avery-demo' },
        { label: 'avery-demo.example.com', url: 'https://avery-demo.example.com' },
      ],
    },
    headline: b(
      'Backend engineer moving into applied AI: retrieval systems, evaluation and production APIs',
      'heading',
    ),
    summary: [
      b(
        'Backend engineer with eight years of experience building Python and Go services for logistics and fintech platforms. For the last two years I have focused on retrieval-augmented generation: designing ingestion pipelines, vector retrieval and evaluation harnesses, and shipping them behind well-tested FastAPI services. I care about measurable quality, clear interfaces and systems that other engineers can operate.',
        'paragraph',
      ),
    ],
    sections: [
      {
        id: 'sec-experience',
        kind: 'experience',
        label: 'Experience',
        order: 0,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'exp-harbourline',
            kind: 'experience',
            title: 'Senior Backend Engineer',
            organization: 'Harbourline Freight (fictional)',
            location: 'Bristol, UK',
            start: { precision: 'month', year: 2021, month: 3 },
            end: null,
            bullets: [
              b(
                'Designed and built a document question-answering service over 40,000 shipping contracts using **FastAPI**, PostgreSQL with pgvector and a hybrid BM25 + vector retriever; adopted by the claims team for daily triage.',
              ),
              b(
                'Introduced an offline evaluation harness (golden question sets, retrieval recall@k and answer faithfulness checks) that runs in CI and blocks regressions before release.',
              ),
              b(
                'Led the migration of the rate-calculation engine from a Python monolith to three Go services with contract tests, reducing p95 latency from 820 ms to 190 ms as measured in production dashboards.',
              ),
              b(
                'Defined API conventions (OpenAPI-first design, idempotency keys, structured errors) adopted across six backend teams; wrote the internal guide and ran onboarding sessions.',
              ),
              b(
                'Mentor two mid-level engineers; run the fortnightly architecture review and maintain the on-call runbook for the pricing platform.',
              ),
            ],
          }),
          entry({
            id: 'exp-ledgerly',
            kind: 'experience',
            title: 'Backend Engineer',
            organization: 'Ledgerly Payments (fictional)',
            location: 'London, UK',
            start: { precision: 'month', year: 2018, month: 1 },
            end: { precision: 'month', year: 2021, month: 2 },
            bullets: [
              b(
                'Built reconciliation services in Python (Django, Celery) processing settlement files from twelve acquiring banks, with deterministic matching rules and an exceptions queue for operations staff.',
              ),
              b(
                'Implemented event-driven ledger updates on Kafka with exactly-once semantics at the consumer level using idempotent writes and outbox tables.',
              ),
              b(
                'Reduced failed nightly reconciliation runs by introducing schema validation at ingestion and replayable job checkpoints.',
              ),
              b(
                'Contributed to PCI DSS evidence collection by documenting data flows and access controls for card-adjacent services.',
              ),
            ],
          }),
          entry({
            id: 'exp-northwind',
            kind: 'experience',
            title: 'Software Developer',
            organization: 'Northwind Analytics (fictional)',
            location: 'Manchester, UK',
            start: { precision: 'month', year: 2016, month: 7 },
            end: { precision: 'month', year: 2017, month: 12 },
            bullets: [
              b(
                'Developed ETL jobs and REST endpoints for a retail analytics product using Python, Flask and PostgreSQL.',
              ),
              b(
                'Wrote the first automated test suite for the reporting module, raising coverage of critical paths before a major client launch.',
              ),
              b(
                'Supported customer data onboarding, translating client CSV exports into the internal schema with validation reports.',
              ),
            ],
          }),
        ],
      },
      {
        id: 'sec-projects',
        kind: 'projects',
        label: 'Selected projects',
        order: 1,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'prj-quarry',
            kind: 'project',
            title: 'Quarry — open-source RAG evaluation toolkit',
            subtitle: 'Personal project · Python, FastAPI, pgvector, pytest',
            url: 'https://github.com/avery-demo/quarry',
            start: { precision: 'year', year: 2023 },
            end: null,
            bullets: [
              b(
                'Personal open-source project: a toolkit for building retrieval test sets, measuring recall@k and checking answer grounding against cited passages.',
              ),
              b(
                'Implements pluggable retrievers (BM25, pgvector, hybrid) behind a typed interface with property-based tests.',
              ),
              b(
                'Documentation includes a reproducible benchmark on a public dataset; not deployed as a production service.',
              ),
            ],
          }),
          entry({
            id: 'prj-routing',
            kind: 'project',
            title: 'Carrier routing assistant prototype',
            subtitle: 'Harbourline internal hackathon · Python, OpenAI API, PostgreSQL',
            start: { precision: 'year', year: 2024 },
            end: { precision: 'year', year: 2024 },
            bullets: [
              b(
                'Prototyped a tool-calling assistant that drafts carrier routing options from tariff tables; presented to the operations leadership team.',
              ),
              b('Added guardrails that refuse to quote prices not present in the source tariffs.'),
            ],
          }),
        ],
      },
      {
        id: 'sec-skills',
        kind: 'skills',
        label: 'Skills',
        order: 2,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'sk-lang',
            kind: 'skill_group',
            title: 'Languages',
            items: ['Python', 'Go', 'SQL', 'TypeScript (working knowledge)'],
          }),
          entry({
            id: 'sk-ai',
            kind: 'skill_group',
            title: 'Applied AI',
            items: [
              'Retrieval-augmented generation (RAG)',
              'pgvector',
              'Hybrid search',
              'LLM evaluation',
              'Prompt design',
            ],
          }),
          entry({
            id: 'sk-platform',
            kind: 'skill_group',
            title: 'Platform',
            items: [
              'FastAPI',
              'Django',
              'PostgreSQL',
              'Kafka',
              'Docker',
              'GitHub Actions',
              'AWS (ECS, S3, RDS)',
            ],
          }),
        ],
      },
      {
        id: 'sec-education',
        kind: 'education',
        label: 'Education',
        order: 3,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'edu-bsc',
            kind: 'education',
            title: 'BSc Computer Science, Upper Second-Class Honours',
            organization: 'University of Lowmoor (fictional)',
            start: { precision: 'year', year: 2013 },
            end: { precision: 'year', year: 2016 },
            description: [
              b(
                'Dissertation: incremental indexing strategies for full-text search over versioned documents.',
                'paragraph',
              ),
            ],
          }),
        ],
      },
      {
        id: 'sec-certs',
        kind: 'certifications',
        label: 'Certifications',
        order: 4,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'cert-aws',
            kind: 'certification',
            title: 'AWS Certified Developer – Associate',
            organization: 'Amazon Web Services',
            start: { precision: 'year', year: 2022 },
          }),
        ],
      },
      {
        id: 'sec-languages',
        kind: 'languages',
        label: 'Languages',
        order: 5,
        locked: false,
        hidden: false,
        entries: [
          entry({
            id: 'lang-1',
            kind: 'language',
            title: 'Languages',
            items: ['English (native)', 'Swedish (professional working)'],
          }),
        ],
      },
    ],
    style: structuredClone(DEFAULT_STYLE),
    sourceVersionIds: [],
  };
}
