/** License recognition for imported skills and packs (SPEC §9.2 "Unknown license ... enters quarantine"). */

/** SPDX identifiers (or host-defined identifiers) that are recognised and allowed for import. */
export const KNOWN_LICENSES = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'Unlicense',
  'GPL-3.0-only',
  'LGPL-3.0-only',
  'Proprietary-ResumeStudio-Builtin',
  'LicenseRef-User-Authored',
] as const;

const ALIASES: Record<string, string> = {
  mit: 'MIT',
  'mit license': 'MIT',
  'apache-2.0': 'Apache-2.0',
  'apache 2.0': 'Apache-2.0',
  'apache license 2.0': 'Apache-2.0',
  'apache-2': 'Apache-2.0',
  'bsd-2-clause': 'BSD-2-Clause',
  'bsd-3-clause': 'BSD-3-Clause',
  isc: 'ISC',
  'mpl-2.0': 'MPL-2.0',
  'cc-by-4.0': 'CC-BY-4.0',
  'cc0-1.0': 'CC0-1.0',
  cc0: 'CC0-1.0',
  unlicense: 'Unlicense',
  'gpl-3.0': 'GPL-3.0-only',
  'gpl-3.0-only': 'GPL-3.0-only',
  'lgpl-3.0': 'LGPL-3.0-only',
  'lgpl-3.0-only': 'LGPL-3.0-only',
  'proprietary-resumestudio-builtin': 'Proprietary-ResumeStudio-Builtin',
  'licenseref-user-authored': 'LicenseRef-User-Authored',
};

/** Normalises a declared license string to a known identifier, or null when unknown. */
export function normalizeLicense(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return ALIASES[key] ?? null;
}

export function isKnownLicense(value: string | null | undefined): boolean {
  return typeof value === 'string' && (KNOWN_LICENSES as readonly string[]).includes(value);
}

/** Detects a license from the text of a LICENSE file using distinctive phrases. Returns null if unsure. */
export function detectLicenseText(text: string): string | null {
  const t = text.replace(/\s+/g, ' ');
  if (/MIT License/i.test(t) && /Permission is hereby granted, free of charge/i.test(t)) return 'MIT';
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(t)) return 'MIT';
  if (/Apache License,? Version 2\.0/i.test(t)) return 'Apache-2.0';
  if (/Mozilla Public License,? (Version|v\.?) ?2\.0/i.test(t)) return 'MPL-2.0';
  if (/GNU LESSER GENERAL PUBLIC LICENSE\s*Version 3/i.test(t)) return 'LGPL-3.0-only';
  if (/GNU GENERAL PUBLIC LICENSE\s*Version 3/i.test(t)) return 'GPL-3.0-only';
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return 'Unlicense';
  if (/Permission to use, copy, modify, and\/or distribute this software for any purpose/i.test(t))
    return 'ISC';
  if (/Redistribution and use in source and binary forms/i.test(t)) {
    return /Neither the name/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  if (/Creative Commons Attribution 4\.0/i.test(t)) return 'CC-BY-4.0';
  if (/CC0 1\.0 Universal/i.test(t)) return 'CC0-1.0';
  return null;
}

export const LICENSE_FILE_NAMES = /^(license|licence|copying)(\.(md|txt))?$/i;
