import {
  BookOpenText,
  BriefcaseBusiness,
  Cable,
  FileText,
  type LucideIcon,
  PanelsTopLeft,
  Settings,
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
}

export const NAV: NavItem[] = [
  { href: '/desk', label: 'Desk', short: 'Desk', icon: PanelsTopLeft, enabled: true },
  { href: '/candidates', label: 'Candidates', short: 'Cand.', icon: UsersRound, enabled: true },
  { href: '/applications', label: 'Applications', short: 'Jobs', icon: BriefcaseBusiness, enabled: false },
  { href: '/documents', label: 'Documents', short: 'Docs', icon: FileText, enabled: true },
  { href: '/skills', label: 'Skills', short: 'Skills', icon: BookOpenText, enabled: false },
  { href: '/workflows', label: 'Workflows', short: 'Flows', icon: Workflow, enabled: false },
  { href: '/connections', label: 'Connections', short: 'Links', icon: Cable, enabled: false },
  { href: '/settings', label: 'Settings', short: 'Settings', icon: Settings, enabled: true },
];

export const enabledNav = () => NAV.filter((n) => n.enabled);
