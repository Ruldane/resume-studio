import { redirect } from 'next/navigation';
import { getStudioContext } from '@/server/context';

/** Nav entry: the copilot always works on exactly one candidate, so go to the selected candidate's copilot. */
export default async function CopilotIndex() {
  const { current } = await getStudioContext();
  redirect(current ? `/candidates/${current.id}/copilot` : '/candidates');
}
