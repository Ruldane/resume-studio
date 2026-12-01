import {
  BookOpenText,
  BriefcaseBusiness,
  Cable,
  FileText,
  type LucideIcon,
  MessagesSquare,
  PanelsTopLeft,
  Radar,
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
  { href: '/applications', label: 'Applications', short: 'Jobs', icon: BriefcaseBusiness, enabled: true },
  { href: '/radar', label: 'Radar', short: 'Radar', icon: Radar, enabled: true },
  { href: '/documents', label: 'Documents', short: 'Docs', icon: FileText, enabled: true },
  { href: '/copilot', label: 'Copilot', short: 'Chat', icon: MessagesSquare, enabled: true },
  { href: '/skills', label: 'Skills', short: 'Skills', icon: BookOpenText, enabled: true },
  { href: '/workflows', label: 'Workflows', short: 'Flows', icon: Workflow, enabled: true },
  { href: '/settings/integrations', label: 'Integrations', short: 'Links', icon: Cable, enabled: true },
  { href: '/settings', label: 'Settings', short: 'Settings', icon: Settings, enabled: true },
];

export const enabledNav = () => NAV.filter((n) => n.enabled);
