import { z } from 'zod';
import { HttpUrl } from './common';

/**
 * The candidate's own structured profile (LinkedIn-style): the user's statement about themselves.
 * Entries carry stable ids so evidence claims derived from them can be updated or retired when they change.
 */

/** "2024" or "2024-03". Month is optional; an unknown month is never invented. */
export const MonthYear = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/, 'Use YYYY or YYYY-MM');
export type MonthYear = z.infer<typeof MonthYear>;

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : undefined));
const optMonth = MonthYear.nullish().transform((v) => v ?? undefined);
const skillNames = z.array(text(80)).max(40).default([]);
const entryId = z.uuid();

export const PROFILE_SECTIONS = [
  'links',
  'experience',
  'education',
  'skills',
  'certifications',
  'projects',
  'languages',
] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];
export const ProfileSectionName = z.enum(PROFILE_SECTIONS);

export const PROFILE_SECTION_LABELS: Record<ProfileSection, string> = {
  links: 'Links',
  experience: 'Experience',
  education: 'Education',
  skills: 'Skills',
  certifications: 'Certifications',
  projects: 'Projects',
  languages: 'Languages',
};

export const MAX_ENTRIES_PER_SECTION: Record<ProfileSection, number> = {
  links: 12,
  experience: 40,
  education: 20,
  skills: 120,
  certifications: 40,
  projects: 40,
  languages: 20,
};

export const LINK_KINDS = ['github', 'linkedin', 'portfolio', 'website', 'other'] as const;
export const SKILL_LEVELS = ['beginner', 'intermediate', 'advanced', 'expert'] as const;

// ───────────── per-section entries (base object, refinement, input = same with optional id) ─────────────

const linkBase = z.object({
  id: entryId,
  kind: z.enum(LINK_KINDS),
  label: z.string().trim().max(80).default(''),
  url: HttpUrl,
});

const experienceBase = z.object({
  id: entryId,
  company: text(160),
  title: text(160),
  location: optText(160),
  start: MonthYear,
  end: optMonth,
  current: z.boolean().default(false),
  /** One achievement or responsibility per item, in the user's words. */
  bullets: z.array(text(600)).max(30).default([]),
  skills: skillNames,
});
const refineExperience = (
  e: { start: string; end?: string | undefined; current: boolean },
  ctx: z.RefinementCtx,
) => {
  if (e.current && e.end) {
    ctx.addIssue({ code: 'custom', path: ['end'], message: 'A current role has no end date.' });
  }
  if (!e.current && !e.end) {
    ctx.addIssue({ code: 'custom', path: ['end'], message: 'Add an end date or mark the role as current.' });
  }
  if (e.end) {
    const n = Math.min(e.end.length, e.start.length);
    if (e.end.slice(0, n) < e.start.slice(0, n)) {
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'The end date is before the start date.' });
    }
  }
};

const educationBase = z.object({
  id: entryId,
  institution: text(200),
  degree: text(200),
  field: optText(200),
  start: optMonth,
  end: optMonth,
  details: optText(1000),
});

const skillBase = z.object({
  id: entryId,
  /** Free text in the user's spelling ("LangChain"); mapped to the taxonomy for matching without rewriting it. */
  name: text(80),
  level: z
    .enum(SKILL_LEVELS)
    .nullish()
    .transform((v) => v ?? undefined),
  years: z
    .number()
    .min(0)
    .max(60)
    .nullish()
    .transform((v) => v ?? undefined),
  /** Experience entry ids where this skill was used. */
  usedIn: z.array(entryId).max(40).default([]),
});

const certificationBase = z.object({
  id: entryId,
  name: text(200),
  issuer: optText(160),
  date: optMonth,
  url: HttpUrl.nullish().transform((v) => v ?? undefined),
});

const projectBase = z.object({
  id: entryId,
  name: text(160),
  url: HttpUrl.nullish().transform((v) => v ?? undefined),
  description: optText(2000),
  skills: skillNames,
});

const languageBase = z.object({
  id: entryId,
  language: text(60),
  proficiency: optText(60),
});

export const ProfileLink = linkBase;
export const ProfileExperience = experienceBase.superRefine(refineExperience);
export const ProfileEducation = educationBase;
export const ProfileSkill = skillBase;
export const ProfileCertification = certificationBase;
export const ProfileProject = projectBase;
export const ProfileLanguage = languageBase;

const optId = { id: entryId.optional() } as const;
/** Same shapes with an optional id: a missing id means "new entry" and the server assigns one. */
export const ProfileEntryInputs = {
  links: linkBase.extend(optId),
  experience: experienceBase.extend(optId).superRefine(refineExperience),
  education: educationBase.extend(optId),
  skills: skillBase.extend(optId),
  certifications: certificationBase.extend(optId),
  projects: projectBase.extend(optId),
  languages: languageBase.extend(optId),
} as const;

export const ProfileEntrySchemas = {
  links: ProfileLink,
  experience: ProfileExperience,
  education: ProfileEducation,
  skills: ProfileSkill,
  certifications: ProfileCertification,
  projects: ProfileProject,
  languages: ProfileLanguage,
} as const;

export type ProfileLink = z.infer<typeof ProfileLink>;
export type ProfileExperience = z.infer<typeof ProfileExperience>;
export type ProfileEducation = z.infer<typeof ProfileEducation>;
export type ProfileSkill = z.infer<typeof ProfileSkill>;
export type ProfileCertification = z.infer<typeof ProfileCertification>;
export type ProfileProject = z.infer<typeof ProfileProject>;
export type ProfileLanguage = z.infer<typeof ProfileLanguage>;
export type ProfileEntryMap = {
  links: ProfileLink;
  experience: ProfileExperience;
  education: ProfileEducation;
  skills: ProfileSkill;
  certifications: ProfileCertification;
  projects: ProfileProject;
  languages: ProfileLanguage;
};

export const ProfileHeaderExtras = z.object({
  location: optText(160),
  about: optText(3000),
});
export type ProfileHeaderExtras = z.infer<typeof ProfileHeaderExtras>;

export const ProfileDocument = z.object({
  header: ProfileHeaderExtras.default({ location: undefined, about: undefined }),
  links: z.array(ProfileLink).max(MAX_ENTRIES_PER_SECTION.links).default([]),
  experience: z.array(ProfileExperience).max(MAX_ENTRIES_PER_SECTION.experience).default([]),
  education: z.array(ProfileEducation).max(MAX_ENTRIES_PER_SECTION.education).default([]),
  skills: z.array(ProfileSkill).max(MAX_ENTRIES_PER_SECTION.skills).default([]),
  certifications: z.array(ProfileCertification).max(MAX_ENTRIES_PER_SECTION.certifications).default([]),
  projects: z.array(ProfileProject).max(MAX_ENTRIES_PER_SECTION.projects).default([]),
  languages: z.array(ProfileLanguage).max(MAX_ENTRIES_PER_SECTION.languages).default([]),
});
export type ProfileDocument = z.infer<typeof ProfileDocument>;

export function emptyProfileDocument(): ProfileDocument {
  return ProfileDocument.parse({});
}

/** Month/year for display: "2024-03" -> "Mar 2024", "2024" -> "2024". */
export function formatMonthYear(v: string | undefined | null): string {
  if (!v) return '';
  const [y, m] = v.split('-');
  if (!m) return y ?? '';
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[Number(m) - 1] ?? m} ${y}`;
}
