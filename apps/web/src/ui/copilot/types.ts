import type { PacketPreflight, QuestionView, Services } from '@resume-studio/services';

/** Wire shapes of the application copilot routes, derived from the service layer so they cannot drift. */
type Copilot = Services['copilot'];
export type LetterState = Awaited<ReturnType<Copilot['letter']['get']>>;
export type TrackerState = Awaited<ReturnType<Copilot['tracker']['get']>>;
export type PacketRow = Awaited<ReturnType<Copilot['packet']['list']>>[number];
export type { PacketPreflight, QuestionView };

export interface PacketState {
  preflight: PacketPreflight;
  packets: PacketRow[];
}

export interface SuggestionView {
  id: string;
  prompt: string;
  answer: string;
  kind: string;
  sensitive: boolean;
  confirmedAt: string | null;
  score: number;
  conflicts: Array<{ code: string; message: string; excerpt?: string }>;
}
