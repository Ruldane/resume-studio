/**
 * Resumable operations for external-agent model tasks (ADR-0011). When an agent submits an output, the operation
 * that created the task is invoked again with its original arguments as its original actor; it replays the already
 * answered calls and either completes (the same host guards as an API answer apply) or stops at its next task.
 *
 * Every model-calling feature that can wait for an external agent must be registered here; the run engine is resumed
 * through its own hooks (continueAfterModelTask).
 */
import type { AdvisorService } from './advisor';
import type { CareerService } from './career';
import type { CopilotService } from './copilot';
import type { HiringCommitteeService } from './hiring-committee';
import type { InterviewSessionService } from './interview-sessions';
import type { ModelTaskService } from './model-tasks';
import type { ProfileDocumentService } from './profile-documents';
import type { ProofProjectService } from './proof-projects';
import type { QuestionImportService } from './question-import';
import type { SkillBuilder } from './skill-ai';
import type { SkillService } from './skills';
import type { VoiceService } from './voice';

type Args = Record<string, unknown>;
const str = (args: Args, k: string) => {
  const v = args[k];
  if (typeof v !== 'string') throw new Error(`Missing resume argument ${k}.`);
  return v;
};
const obj = (args: Args, k: string) =>
  args[k] && typeof args[k] === 'object' ? (args[k] as never) : ({} as never);

export function registerModelTaskOperations(s: {
  modelTasks: ModelTaskService;
  advisor: AdvisorService;
  copilot: CopilotService;
  career: CareerService;
  interviewSessions: InterviewSessionService;
  voice: VoiceService;
  questionImport: QuestionImportService;
  skills: SkillService;
  skillBuilder: SkillBuilder;
  // Wave 2 (additive): context documents, proof projects and the hiring committee.
  profileDocuments: ProfileDocumentService;
  proofProjects: ProofProjectService;
  hiringCommittee: HiringCommitteeService;
}) {
  const m = s.modelTasks;
  m.register('advisor.reply', {
    run: (a, args) =>
      s.advisor.resumeReply(a, {
        applicationId: str(args, 'applicationId'),
        messageId: str(args, 'messageId'),
        ...(typeof args.providerId === 'string' && { providerId: args.providerId }),
      }),
  });
  m.register('copilot.letter.generate', {
    run: (a, args) => s.copilot.letter.generate(a, str(args, 'applicationId'), obj(args, 'input')),
  });
  m.register('copilot.answer.draft', {
    run: (a, args) => s.copilot.questions.draft(a, str(args, 'questionId'), obj(args, 'input')),
  });
  m.register('career.interview_prep', {
    run: (a, args) => s.career.interviewPrep(a, str(args, 'applicationId'), obj(args, 'input')),
  });
  m.register('career.follow_up', {
    run: (a, args) => s.career.followUp(a, str(args, 'applicationId'), obj(args, 'input')),
  });
  m.register('interview.start', {
    run: (a, args) => s.interviewSessions.start(a, str(args, 'applicationId'), obj(args, 'input')),
  });
  m.register('interview.answer', {
    run: (a, args) => s.interviewSessions.answer(a, str(args, 'sessionId'), obj(args, 'input')),
  });
  m.register('interview.next', {
    run: (a, args) => s.interviewSessions.next(a, str(args, 'sessionId')),
  });
  m.register('interview.end', {
    run: (a, args) => s.interviewSessions.end(a, str(args, 'sessionId'), obj(args, 'input')),
  });
  m.register('voice.extract', {
    run: (a, args) => s.voice.continueExtraction(a, str(args, 'sessionId')),
    onCancel: (a, args) => s.voice.cancelExtraction(a, str(args, 'sessionId')),
  });
  m.register('questions.import_image', {
    // The screenshot is not repeated in the arguments: it is read back from the task (vision input).
    run: (a, args, task) => {
      const image = task.images[0];
      if (!image) throw new Error('The screenshot of this task is missing.');
      return s.questionImport.extract(a, {
        applicationId: str(args, 'applicationId'),
        consent: true,
        mediaType: str(args, 'mediaType') as never,
        dataBase64: image.dataBase64,
      });
    },
  });
  m.register('skills.test', {
    run: (a, args) =>
      s.skills.test(a, str(args, 'skillId'), {
        versionId: str(args, 'versionId'),
        ...(typeof args.request === 'string' && { request: args.request }),
      }),
  });
  m.register('profile_doc.extract', {
    run: (a, args) => s.profileDocuments.continueExtraction(a, str(args, 'documentId')),
    onCancel: (a, args) => s.profileDocuments.cancelExtraction(a, str(args, 'documentId')),
  });
  m.register('proof.plan', {
    run: (a, args) =>
      s.proofProjects.plan(a, {
        candidateId: str(args, 'candidateId'),
        skill: str(args, 'skill'),
        ...(typeof args.applicationId === 'string' && {
          applicationId: args.applicationId,
          requirementId: str(args, 'requirementId'),
        }),
        ...(args.regenerate === true && { regenerate: true }),
      }),
  });
  m.register('committee.run', {
    run: (a, args) => s.hiringCommittee.resume(a, str(args, 'passId')),
    onCancel: (a, args) => s.hiringCommittee.cancel(a, str(args, 'passId')),
  });
  m.register('skills.build', {
    run: (a, args) => s.skillBuilder.build(a, { description: str(args, 'description') }),
  });
}
