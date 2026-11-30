import { redirect } from 'next/navigation';

/** Settings currently has one area (AI providers); send the bare /settings route there. */
export default function SettingsIndex() {
  redirect('/settings/providers');
}
