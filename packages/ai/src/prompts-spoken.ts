/**
 * Spoken career interview: fact extraction contract. The model reads a numbered transcript the candidate spoke and
 * proposes career facts. It never decides what is true: the host keeps a proposal only when its quote is found in
 * the cited segments, its numbers occur there, and the topic is not a sensitive personal one. Every kept fact is
 * stored as a PROPOSED claim the candidate still has to confirm.
 */
import { POLICY_VERSION } from '@resume-studio/domain';
import { z } from 'zod';
import type { OperationContract } from './prompts';

export const SPOKEN_FACT_PREDICATES = [
  'held_title',
  'employed_at',
  'worked_on_project',
  'used_skill',
  'achieved',
  'responsible_for',
  'earned_degree',
  'holds_certification',
  'speaks_language',
  'published',
  'other',
] as const;

export const SpokenFactsOutput = z.object({
  facts: z
    .array(
      z.object({
        predicate: z.enum(SPOKEN_FACT_PREDICATES),
        /** The employer, project, school or skill the fact is about (short). */
        entityLabel: z.string().trim().min(1).max(200),
        /** One factual statement in English, using only what the speaker said. */
        valueText: z.string().trim().min(1).max(600),
        /** 1-based numbers of the transcript segments that contain the evidence. */
        segments: z.array(z.number().int().min(1).max(100_000)).min(1).max(4),
        /** An exact excerpt (verbatim, in the speaker's language) from one cited segment. */
        quote: z.string().trim().min(3).max(500),
        /** 0 to 100 triage hint only. */
        confidence: z.number().min(0).max(100).default(50),
      }),
    )
    .max(60),
});
export type SpokenFactsOutput = z.infer<typeof SpokenFactsOutput>;

export const SPOKEN_FACTS_CONTRACT: OperationContract<SpokenFactsOutput> = {
  operation: 'spoken_fact_extraction',
  version: '1',
  title: 'Spoken career interview fact extraction',
  instructions: [
    'The candidate talked about their career. The transcript below is numbered by segment. Extract the concrete career facts they stated: roles and employers, projects, tools and skills actually used, responsibilities, achievements, education, certifications, spoken languages, publications.',
    'Use only what is said. Never infer seniority, scope, team size, impact, dates or numbers that were not stated. A number may appear in a fact only if the speaker said it in the cited segments. Do not turn intentions, opinions or hypotheticals into facts. Do not output a fact when the speaker is uncertain or only describes what others did.',
    'Skip personal or sensitive topics entirely: health, family, age, gender, ethnicity, religion, politics, immigration or work authorization, salary expectations, availability and contact details.',
    'Each fact must cite the segment numbers that support it and one exact quote copied from a cited segment, in the speaker’s own language. Write valueText as one short factual English sentence. If the speaker used French, keep names and numbers unchanged and translate faithfully without adding detail.',
    'Prefer fewer, well supported facts over many weak ones. An empty list is a valid answer. Do not output hidden reasoning.',
  ].join('\n'),
  outputMode: 'structured',
  outputSchema: SpokenFactsOutput,
  reads: [],
  needsDocument: false,
  needsApplication: false,
  producesProposal: false,
  inputSchema: z.object({ request: z.string().max(8_000) }),
  policyVersion: POLICY_VERSION,
  examples: {
    valid: {
      facts: [
        {
          predicate: 'used_skill',
          entityLabel: 'PostgreSQL',
          valueText: 'Used PostgreSQL for the reporting database.',
          segments: [2],
          quote: 'we kept the reporting data in PostgreSQL',
          confidence: 60,
        },
      ],
    },
    invalid: { facts: [{ predicate: 'achieved', entityLabel: '', valueText: '', segments: [], quote: '' }] },
  },
};
