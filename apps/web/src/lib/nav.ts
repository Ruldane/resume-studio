import {
  BookOpenText,
  BriefcaseBusiness,
  Cable,
  ChartColumn,
  FileText,
  type LucideIcon,
  MessagesSquare,
  PanelsTopLeft,
  Radar,
  Settings,
  UserRound,
  UsersRound,
  Workflow,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  short: string;
  icon: LucideIcon;
  /** Feature flag: unfinished areas are hidden rather than shown as dead links (AGENTS.md). */
  enabled: boolean;
  /** Resolved against the selected candidate (see {@link resolveNav}). */
  candidateScoped?: 'profile';
}

export const NAV: NavItem[] = [
  { href: '/desk', label: 'Desk', short: 'Desk', icon: PanelsTopLeft, enabled: true },
  { href: '/candidates', label: 'Candidates', short: 'Cand.', icon: UsersRound, enabled: true },
  {
    href: '/candidates',
    label: 'Profile',
    short: 'Profile',
    icon: UserRound,
    enabled: true,
    candidateScoped: 'profile',
  },
  { href: '/applications', label: 'Applications', short: 'Jobs', icon: BriefcaseBusiness, enabled: true },
  { href: '/results', label: 'Results', short: 'Results', icon: ChartColumn, enabled: true },
  { href: '/radar', label: 'Radar', short: 'Radar', icon: Radar, enabled: true },
  { href: '/documents', label: 'Documents', short: 'Docs', icon: FileText, enabled: true },
  { href: '/copilot', label: 'Copilot', short: 'Chat', icon: MessagesSquare, enabled: true },
  { href: '/skills', label: 'Skills', short: 'Skills', icon: BookOpenText, enabled: true },
  { href: '/workflows', label: 'Workflows', short: 'Flows', icon: Workflow, enabled: true },
  { href: '/settings/integrations', label: 'Integrations', short: 'Links', icon: Cable, enabled: true },
  { href: '/settings', label: 'Settings', short: 'Settings', icon: Settings, enabled: true },
];

export const enabledNav = () => NAV.filter((n) => n.enabled);

/**
 * The Profile entry points at the selected candidate's own profile page, or at "create a candidate" when none exists
 * yet (an empty workspace must never see a dead link).
 */
export function resolveNav(items: NavItem[], candidateId: string | null): NavItem[] {
  return items.map((n) =>
    n.candidateScoped === 'profile'
      ? { ...n, href: candidateId ? `/candidates/${candidateId}/profile` : '/candidates?new=1' }
      : n,
  );
}

/** Highlights one rail entry: the candidate list is not "active" on a candidate's Profile page. */
export function navActive(href: string, pathname: string): boolean {
  const hit = pathname === href || pathname.startsWith(`${href}/`);
  if (href === '/candidates') return hit && !/\/profile$/.test(pathname);
  return hit;
}
