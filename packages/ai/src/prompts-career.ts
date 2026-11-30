/**
 * Career-tool contracts (SPEC §17): interview preparation and follow-up drafts. Outputs are drafts grounded only in
 * confirmed claims; the host re-checks grounding deterministically and never sends anything.
 */
import { POLICY_VERSION } from '@resume-studio/domain';
import { z } from 'zod';
import type { OperationContract } from './prompts';

const RequestInput = z.object({ request: z.string().trim().min(1).max(8_000) });

export const InterviewPrepOutput = z.object({
  summary: z.string().min(1).max(600),
  questions: z
    .array(
      z.object({
        question: z.string().min(1).max(400),
        category: z.enum(['behavioral', 'technical', 'role_fit', 'motivation', 'situational', 'gap']),
        /** Observable reason this question is likely, tied to the job posting. Not hidden reasoning. */
        why: z.string().min(1).max(300),
        requirementIds: z.array(z.string().max(80)).max(6).default([]),
        /** Talking points the candidate can truthfully make. Every point cites at least one confirmed claim. */
        talkingPoints: z
          .array(
            z.object({
              text: z.string().min(1).max(500),
              claimIds: z.array(z.string().min(1).max(80)).min(1).max(6),
            }),
          )
          .max(5)
          .default([]),
        /** A prompt asking the candidate for the missing detail (a STAR story). It never contains an invented answer. */
        starPrompt: z.string().max(400).default(''),
        /** Set when the evidence does not cover this question: what to prepare or confirm. */
        gapNote: z.string().max(400).default(''),
      }),
    )
    .min(1)
    .max(14),
  gapsToPrepare: z.array(z.string().min(1).max(300)).max(8).default([]),
});
export type InterviewPrepOutput = z.infer<typeof InterviewPrepOutput>;

export const FollowUpDraftOutput = z.object({
  subject: z.string().min(1).max(160),
  paragraphs: z
    .array(
      z.object({
        text: z.string().min(1).max(1200),
        claimIds: z.array(z.string().min(1).max(80)).max(8).default([]),
      }),
    )
    .min(1)
    .max(5),
  openQuestions: z.array(z.string().min(1).max(300)).max(5).default([]),
});
export type FollowUpDraftOutput = z.infer<typeof FollowUpDraftOutput>;

const CAREER_RULES = [
  'Use only the confirmed claims, the job posting and the text the candidate supplied. Never invent experience, outcomes, numbers, titles, employers, interviewer names, meeting details or conversations that did not happen.',
  'Every talking point or factual statement about the candidate must cite claim ids from the claims block. If the evidence does not cover something, say so in a gap note or open question instead of filling it in.',
  'Do not describe personal or academic work as professional or production work unless a claim says so. Do not output scores, probabilities or promises about outcomes.',
  'Output plain professional English with no markdown. Give observable rationales only; do not output hidden reasoning.',
].join('\n');

export const CAREER_CONTRACTS: Record<string, OperationContract> = {
  interview_prep: {
    operation: 'interview_prep',
    version: '1',
    title: 'Interview preparation',
    instructions: [
      'Prepare the candidate for this role: list the likely interview questions (behavioral, technical, role fit, motivation, situational and gap questions) that follow from the job posting requirements, each with a short reason and, where the evidence allows, talking points grounded in confirmed claims.',
      'For a question the evidence does not support, leave talkingPoints empty, add a gapNote saying what to confirm or prepare, and add a starPrompt that asks the candidate for the missing story. Never write the candidate answer for them.',
      'Do not write full answers. Talking points are short factual reminders of what the candidate can truthfully say.',
      CAREER_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: InterviewPrepOutput,
    reads: ['claims', 'job'],
    needsDocument: false,
    needsApplication: true,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        summary: 'Likely questions about retrieval systems and testing.',
        questions: [
          {
            question: 'Tell me about a retrieval system you built.',
            category: 'technical',
            why: 'The posting asks for retrieval experience.',
            requirementIds: [],
            talkingPoints: [
              { text: 'Built a retrieval evaluation toolkit.', claimIds: ['claim-id-from-the-claims-block'] },
            ],
            starPrompt: 'What was your role and what changed because of it?',
            gapNote: '',
          },
        ],
        gapsToPrepare: ['Kubernetes is not in the confirmed evidence.'],
      },
      invalid: { summary: '', questions: [] },
    },
  },
  follow_up_draft: {
    operation: 'follow_up_draft',
    version: '1',
    title: 'Follow-up email draft',
    instructions: [
      'Draft a short follow-up, thank-you or recruiter message body (two to four short paragraphs) for the candidate to send themselves. The host adds the greeting and sign-off.',
      'Refer only to interview details the candidate supplied in the request. If the request has none, keep the message general and add an open question asking what was discussed. Never invent the interviewer, topics, dates or promises.',
      'Do not pressure the recipient, no mass-outreach phrasing, no flattery. One concrete, truthful reason the candidate fits, cited by claim id, is enough.',
      CAREER_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: FollowUpDraftOutput,
    reads: ['claims', 'job'],
    needsDocument: false,
    needsApplication: true,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        subject: 'Thank you for the conversation',
        paragraphs: [{ text: 'Thank you for taking the time to talk about the role.', claimIds: [] }],
        openQuestions: ['What topics did you discuss?'],
      },
      invalid: { subject: '', paragraphs: [] },
    },
  },
};
