/** Every non-model studio tool, in one list so server.ts needs a single additive edit. */
import { ANSWER_TOOLS } from './answer-tools';
import { APPLICATION_TOOLS } from './application-tools';
import { DOCUMENT_TOOLS } from './document-tools';
import { EVIDENCE_TOOLS } from './evidence-tools';
import { INSIGHT_TOOLS } from './insight-tools';
import { INTERVIEW_LOG_TOOLS } from './interview-log-tools';
import { PRIVACY_TOOLS } from './privacy-tools';
import { RADAR_TOOLS } from './radar-tools';
import { SKILL_TOOLS } from './skill-tools';
import { TRACKING_TOOLS } from './tracking-tools';
import { VOICE_TOOLS } from './voice-tools';
import { WORKFLOW_TOOLS } from './workflow-tools';

export const STUDIO_TOOLS = [
  ...APPLICATION_TOOLS,
  ...EVIDENCE_TOOLS,
  ...DOCUMENT_TOOLS,
  ...ANSWER_TOOLS,
  ...RADAR_TOOLS,
  ...VOICE_TOOLS,
  ...PRIVACY_TOOLS,
  ...SKILL_TOOLS,
  ...INSIGHT_TOOLS,
  ...TRACKING_TOOLS,
  ...INTERVIEW_LOG_TOOLS,
  ...WORKFLOW_TOOLS,
];
