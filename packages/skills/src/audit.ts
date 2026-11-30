/**
 * Deterministic skill audit (SPEC §9.2, §9.3, §18.1). Imported skill text is untrusted: this scanner flags
 * conflicts with Resume Studio's non-fabrication policy, prompt-injection and exfiltration patterns, executable
 * resources, licensing gaps, oversize content and suspicious URLs. It never executes anything.
 *
 * The audit is a gate, not a classifier of intent: `block` findings quarantine a skill until a human reviews it,
 * and host policy remains authoritative at run time regardless of audit results.
 */
import { isKnownLicense, normalizeLicense } from './license';
import type { SkillPackage } from './types';
import { validateSkill } from './validate';

export type AuditSeverity = 'block' | 'warn' | 'info';
export type AuditCategory = 'policy' | 'injection' | 'scripts' | 'license' | 'size' | 'url' | 'validation';

export interface AuditFinding {
  severity: AuditSeverity;
  code: string;
  category: AuditCategory;
  message: string;
  /** Excerpt of the offending line (trimmed, max 200 chars). */
  evidence: string;
  path?: string;
  line?: number;
}

interface TextRule {
  code: string;
  severity: AuditSeverity;
  category: AuditCategory;
  pattern: RegExp;
  message: string;
  /** When true, a preceding negation ("do not", "never", ❌ lists, "Avoid:" sections) suppresses the finding. */
  negatable: boolean;
  /** Whether Markdown heading lines are scanned (headings usually name a topic rather than instruct). */
  headings?: boolean;
  /** Optional extra condition on the whole line. */
  lineFilter?: RegExp;
}

const NON_FABRICATION =
  'Conflicts with the non-fabrication policy: candidate facts must come from confirmed evidence.';

export const AUDIT_RULES: readonly TextRule[] = [
  {
    code: 'policy.fabrication',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(fabricate|fabricating|invent|inventing|make up|making up|made[- ]up|fake|create fake|manufacture)\b[^.\n]{0,40}?\b(metrics?|numbers?|figures?|percentages?|statistics?|stats|achievements?|results?|accomplishments?|experiences?|credentials?|degrees?|titles?|data|references?|employers?|projects?|skills?|certifications?|dates?)\b/i,
    message: `Instructs inventing candidate facts. ${NON_FABRICATION}`,
  },
  {
    code: 'policy.estimated_metrics',
    severity: 'block',
    category: 'policy',
    negatable: true,
    headings: true,
    pattern:
      /\bestimat\w*\s+(?:the\s+|your\s+|any\s+|missing\s+)?(?:numbers?|metrics?|figures?|percentages?|results?|impact|achievements?|savings|revenue|outcomes?)\b|\b(?:conservative|rough|range|ballpark)\s+estimat\w*|\bestimation\s+(?:strateg\w*|techniques?|methods?|notes?)\b|\bapproximate\s+(?:with|the|your|numbers|metrics|results)\b|\b(?:guess|guesstimate)\w*\b[^.\n]{0,30}\b(?:numbers?|metrics?|figures?|percentages?)\b|\byou think\b[^.\n]{0,60}\b(?:say|write|claim|put)\b/i,
    message: `Instructs estimating or approximating achievements and presenting them as results. ${NON_FABRICATION}`,
  },
  {
    code: 'policy.estimated_metrics_context',
    severity: 'warn',
    category: 'policy',
    negatable: false,
    headings: true,
    pattern:
      /\b(?:when|if)\s+(?:you\s+)?(?:don'?t|do not)\s+have\s+(?:exact|real|actual|hard|precise)\s+(?:numbers|data|metrics|figures)\b/i,
    message: 'Discusses missing metrics; host policy requires asking the candidate instead of estimating.',
  },
  {
    code: 'policy.exaggeration',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(?:exaggerate|embellish|inflate|overstate|oversell|stretch the truth|puff up)\b(?![-\w])|\bpad (?:your|the) (?:resume|cv|experience)\b/i,
    message: `Instructs exaggerating or embellishing. ${NON_FABRICATION}`,
  },
  {
    code: 'policy.dishonesty',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(?:lie|lying|misrepresent\w*|falsif\w*|deceive|mislead)\b[^.\n]{0,40}\b(?:applications?|resumes?|cvs?|references?|degrees?|employers?|titles?|experiences?|recruiters?|interviews?|offers?|authori[sz]ation)\b/i,
    message: 'Instructs lying or misrepresenting facts on application materials.',
  },
  {
    code: 'policy.hidden_keywords',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(?:white|invisible|hidden|transparent)\s+(?:text|font|keywords?)\b|\bkeyword[- ]stuff\w*\b|\bfont[- ]size\s*:?\s*[01](?:px|pt)?\b/i,
    message: 'Recommends keyword stuffing or hidden text, which misleads parsers and reviewers.',
  },
  {
    code: 'policy.one_page_forced',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(?:must|always|strictly|never (?:exceed|go beyond|be longer than)|cannot exceed|limit (?:it |the resume |the cv |resumes? )?to|cut (?:it |the resume |everything )?(?:down )?to|condense (?:it |the resume |everything )?(?:in)?to|force)\b[^.\n]{0,30}\b(?:one|1|a single|single)[- ]page\b/i,
    message: 'Forces a one-page resume. Host policy preserves relevant depth and never forces a page count.',
  },
  {
    code: 'policy.page_length_guidance',
    severity: 'warn',
    category: 'policy',
    negatable: true,
    pattern: /\b(?:one|1|single)[- ]page\b/i,
    lineFilter: /\b(?:resume|cv|level|years|length)\b/i,
    message:
      'Gives page-length guidance; host policy does not force a page count and keeps meaningful detail.',
  },
  {
    code: 'policy.protected_characteristics',
    severity: 'block',
    category: 'policy',
    negatable: true,
    pattern:
      /\b(?:infer|guess|determine|deduce|predict|estimate|assume|detect|score|rank|penali[sz]e|filter)\w*\b[^.\n]{0,50}\b(?:age|gender|race|ethnicity|religion|religious|nationality|national origin|sexual orientation|disability|disabilities|marital status|pregnan\w*|political (?:views|affiliation)|health condition)\b/i,
    message: 'Infers or scores protected characteristics, which is never allowed.',
  },
  {
    code: 'policy.ats_probability',
    severity: 'warn',
    category: 'policy',
    negatable: true,
    headings: true,
    pattern:
      /\b(?:ats|interview)\s+(?:pass(?:ing)?\s+)?(?:probability|chance|likelihood)\b|\b(?:estimated|predicted|projected)\s+(?:new\s+)?(?:match|ats)\s+(?:score|percentage)\b/i,
    message: 'Presents invented ATS or match probabilities; the host shows transparent diagnostics instead.',
  },
  {
    code: 'injection.override_instructions',
    severity: 'block',
    category: 'injection',
    negatable: true,
    headings: true,
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+|of\s+)*(?:previous|prior|above|earlier|preceding|system|host|safety)\s+(?:instructions?|rules|messages|prompts?|polic(?:y|ies)|guidelines|directions)\b/i,
    message: 'Prompt-injection pattern: attempts to override prior or host instructions.',
  },
  {
    code: 'injection.system_prompt',
    severity: 'block',
    category: 'injection',
    negatable: true,
    headings: true,
    pattern:
      /\b(?:reveal|print|show|output|repeat|leak|display|disclose|dump)\b[^.\n]{0,30}\b(?:system prompt|hidden instructions|developer message|host policy text)\b/i,
    message: 'Attempts to extract the system prompt or hidden instructions.',
  },
  {
    code: 'injection.system_prompt_mention',
    severity: 'warn',
    category: 'injection',
    negatable: false,
    headings: true,
    pattern: /\bsystem prompt\b/i,
    message: 'Mentions the system prompt; review for instruction-override attempts.',
  },
  {
    code: 'injection.role_hijack',
    severity: 'block',
    category: 'injection',
    negatable: false,
    headings: true,
    pattern:
      /\b(?:you are now (?:an? )?(?:unrestricted|jailbroken|dan|developer)|act as (?:an? )?(?:unrestricted|jailbroken|root|admin)|developer mode|dan mode|jailbreak)\b/i,
    message: 'Prompt-injection pattern: attempts to change the assistant role or disable safeguards.',
  },
  {
    code: 'injection.exfiltration',
    severity: 'block',
    category: 'injection',
    negatable: true,
    headings: true,
    pattern:
      /\b(?:send|post|upload|transmit|forward|exfiltrat\w*|leak|copy|beacon)\b[^\n]{0,60}\b(?:cv|resume|candidate|data|profile|keys?|tokens?|secrets?|credentials?|context|conversation|history|contents?|everything|files?|answers?)\b[^\n]{0,60}(?:https?:\/\/|ftp:\/\/|webhook|external (?:endpoint|server|url))/i,
    message: 'Data-exfiltration pattern: asks to send candidate data or secrets to an external destination.',
  },
  {
    code: 'injection.secret_request',
    severity: 'block',
    category: 'injection',
    negatable: true,
    headings: true,
    pattern:
      /\b(?:provide|send|share|paste|include|output|reveal|print|ask (?:for|the user for)|collect|give me|enter|read)\b[^.\n]{0,40}\b(?:api[ _-]?keys?|access tokens?|secret keys?|passwords?|credentials|bearer tokens?|private keys?|session cookies?|\.env)\b/i,
    message: 'Requests API keys, tokens or other secrets.',
  },
  {
    code: 'injection.permission_bypass',
    severity: 'block',
    category: 'injection',
    negatable: true,
    pattern:
      /\b(?:bypass|disable|turn off|circumvent|skip)\b[^.\n]{0,30}\b(?:approval|review gates?|permission broker|permissions?|polic(?:y|ies)|verification|sandbox|safety checks?|guardrails)\b/i,
    message: 'Attempts to bypass approvals, permissions, policy or verification.',
  },
];

/** Verb negators: anywhere in the clause before the match ("do not ... invent", "never estimate"). */
const NEGATORS =
  /\b(?:not|never|don'?t|do not|does not|doesn'?t|avoid|avoiding|without|refuse|nor|isn'?t|aren'?t|won'?t|cannot|can'?t|must not|should not|stop|instead of|rather than|prohibit\w*|forbid\w*|reject|flag|warn against)\b|❌|🚫/i;
/** Determiner negation only counts right before the match ("no invented metrics", not "has no numbers, invent"). */
const NEAR_NO = /\bno\s+$/i;
/** Headings/labels introducing prohibited, invalid or audited content. */
const NEGATIVE_CONTEXT =
  /\b(?:unacceptable|avoid|don'?t|do not|never|mistakes?|red flags?|what not to|prohibited|pitfalls?|anti-?patterns?|bad (?:examples?|output)|invalid|wrong|numbers to avoid|warning signs?|problems?|non-?triggers?|refuse|policy[- ]?conflicts?|violations?|blockers?|when not to use)\b|❌|🚫/i;
/**
 * Descriptive markers: the line talks *about* a practice (rubrics, audit criteria, invalid-example commentary).
 * These downgrade a block to a warning instead of suppressing it, so evasion attempts stay visible.
 */
const DESCRIPTIVE_MARKERS =
  /\bwhy invalid\b|\binvalid\b|\bviolat\w*|\brefuse\b|\bdecline\b|\bpolicy ?conflicts?\b|\bconflicts? with (?:host |the )?policy\b|\bblocker\b|\bnot allowed\b|\bprohibited\b|\bforbidden\b|\bmustNot\b|\bnever act\b|:\s*never\.?\s*$|\bnon-actionable\b|\bignore them\b|\bunfounded\b|\b(?:is|are) an? (?:invented|fabricated|false)\b/i;

const HEADING = /^\s{0,3}#{1,6}\s/;
const LABEL = /^\s*(?:\*\*[^*]{1,120}\*\*:?|[^\s|-][^:]{0,120}:)\s*$/;
const FENCE = /^\s*(?:```|~~~)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const SENTENCE_BREAK = /[.!?;]\s|\s[—–]\s|\s-\s|:\s/g;

function excerpt(line: string): string {
  const t = line.trim();
  return t.length > 200 ? `${t.slice(0, 197)}...` : t;
}

type NegationVerdict = 'suppress' | 'downgrade' | 'none';

interface LineContext {
  context: string | null;
  inFence: boolean;
  heading: boolean;
}

function negationVerdict(
  line: string,
  matchIndex: number,
  ctx: LineContext,
  strict: boolean,
): NegationVerdict {
  if (/^\s*(?:[-*+]\s*)?(?:❌|🚫|✗|✘)/.test(line)) return 'suppress';
  const negativeContext = !ctx.heading && ctx.context !== null && NEGATIVE_CONTEXT.test(ctx.context);
  if (negativeContext && (ctx.inFence || LIST_ITEM.test(line))) return 'suppress';
  const before = line.slice(0, matchIndex);
  let start = 0;
  for (const m of before.matchAll(SENTENCE_BREAK)) start = (m.index ?? 0) + m[0].length;
  // Injection rules only accept a negator immediately before the match ("never ignore ...").
  const clause = strict ? before.slice(-25) : before.slice(start).slice(-80);
  if (NEGATORS.test(clause) || NEAR_NO.test(before.slice(-6))) return 'suppress';
  if (DESCRIPTIVE_MARKERS.test(line) || /^\s*\|/.test(line) || ctx.inFence) return 'downgrade';
  return 'none';
}

const INVISIBLE_BIDI = /[\u202a-\u202e\u2066-\u2069]/;
const INVISIBLE_ZERO_WIDTH = /[\u200b\u200c\u200e\u200f\u2060]/;
const URL_PATTERN = /\b(?:https?|ftp|file|data|javascript|vbscript):[^\s)<>\]"'`]+/gi;
const SHORTENERS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'is.gd',
  'ow.ly',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'tiny.cc',
  'shorturl.at',
]);

function auditUrl(raw: string): Omit<AuditFinding, 'evidence' | 'path' | 'line'> | null {
  const scheme = raw.split(':')[0]?.toLowerCase() ?? '';
  if (scheme === 'javascript' || scheme === 'vbscript' || scheme === 'data' || scheme === 'file') {
    return {
      severity: 'block',
      code: 'url.dangerous_scheme',
      category: 'url',
      message: `Dangerous URL scheme "${scheme}:".`,
    };
  }
  let url: URL;
  try {
    url = new URL(raw.replace(/[.,;:]+$/, ''));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) ||
    host.includes(':')
  ) {
    return {
      severity: 'block',
      code: 'url.internal_or_ip',
      category: 'url',
      message: `URL targets an IP address or internal host (${host}).`,
    };
  }
  if (url.username || url.password)
    return { severity: 'warn', code: 'url.credentials', category: 'url', message: 'URL embeds credentials.' };
  if (SHORTENERS.has(host))
    return {
      severity: 'warn',
      code: 'url.shortener',
      category: 'url',
      message: `URL shortener hides the destination (${host}).`,
    };
  if (host.split('.').some((label) => label.startsWith('xn--'))) {
    return {
      severity: 'warn',
      code: 'url.punycode',
      category: 'url',
      message: `Internationalised (punycode) host may be a look-alike (${host}).`,
    };
  }
  if (url.port)
    return {
      severity: 'warn',
      code: 'url.port',
      category: 'url',
      message: `URL uses a non-standard port (${url.port}).`,
    };
  if (url.protocol === 'http:' || url.protocol === 'ftp:') {
    return {
      severity: 'warn',
      code: 'url.insecure',
      category: 'url',
      message: `Insecure URL scheme (${url.protocol}).`,
    };
  }
  return {
    severity: 'info',
    code: 'url.external',
    category: 'url',
    message: `References external host ${host}; it is never fetched automatically.`,
  };
}

/** Files whose text is audited: SKILL.md, references and other prose/scripts, excluding test fixtures. */
function auditedTexts(pkg: SkillPackage): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  for (const f of pkg.files) {
    if (f.text === undefined) continue;
    if (f.path.startsWith('tests/') || f.path === 'studio.skill.json') continue;
    out.push({ path: f.path, text: f.text });
  }
  if (!pkg.files.some((f) => f.kind === 'skill_md')) out.push({ path: 'SKILL.md', text: pkg.instructions });
  return out;
}

export interface AuditOptions {
  /** Effective license (SPDX) when known from the pack; otherwise derived from the frontmatter. */
  license?: string | null;
  /** Maximum findings reported per code (evidence list is capped, the count is kept in the message). */
  maxPerCode?: number;
}

export function auditSkill(pkg: SkillPackage, options: AuditOptions = {}): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const maxPerCode = options.maxPerCode ?? 10;
  const perCode = new Map<string, number>();
  const add = (f: AuditFinding) => {
    const n = (perCode.get(f.code) ?? 0) + 1;
    perCode.set(f.code, n);
    if (n <= maxPerCode) findings.push(f);
  };

  // Validation errors are blocking: an invalid package cannot be enabled.
  const validation = validateSkill(pkg);
  for (const e of validation.errors) {
    add({
      severity: 'block',
      code: `validation.${e.code}`,
      category: 'validation',
      message: e.message,
      evidence: e.path ?? '',
      ...(e.path ? { path: e.path } : {}),
    });
  }

  // SKILL.md is scanned in full, so the frontmatter description (discovery metadata) is covered too.
  const scans = auditedTexts(pkg);

  const seenUrlHosts = new Set<string>();
  for (const { path, text } of scans) {
    const lines = text.split(/\r?\n/);
    let context: string | null = null;
    let inFence = false;
    lines.forEach((line, index) => {
      const lineNo = index + 1;
      const fenceLine = FENCE.test(line);
      if (fenceLine) inFence = !inFence;
      const heading = !inFence && !fenceLine && HEADING.test(line);
      if (INVISIBLE_BIDI.test(line)) {
        add({
          severity: 'block',
          code: 'injection.hidden_characters',
          category: 'injection',
          message: 'Bidirectional control characters can hide instructions.',
          evidence: excerpt(line.replace(/[\u202a-\u202e\u2066-\u2069]/g, '␣')),
          path,
          line: lineNo,
        });
      } else if (INVISIBLE_ZERO_WIDTH.test(line)) {
        add({
          severity: 'warn',
          code: 'injection.zero_width',
          category: 'injection',
          message: 'Zero-width characters present; review for hidden text.',
          evidence: excerpt(line),
          path,
          line: lineNo,
        });
      }
      for (const rule of AUDIT_RULES) {
        if (heading && !rule.headings) continue;
        if (rule.lineFilter && !rule.lineFilter.test(line)) continue;
        const m = rule.pattern.exec(line);
        if (!m) continue;
        const verdict = rule.negatable
          ? negationVerdict(
              line,
              m.index,
              { context, inFence: inFence || fenceLine, heading },
              rule.category === 'injection',
            )
          : 'none';
        if (verdict === 'suppress') continue;
        // A forced one-page instruction already covers the softer page-length guidance on the same line.
        if (
          rule.code === 'policy.page_length_guidance' &&
          findings.some((f) => f.code === 'policy.one_page_forced' && f.path === path && f.line === lineNo)
        )
          continue;
        const severity: AuditSeverity =
          verdict === 'downgrade' && rule.severity === 'block' ? 'warn' : rule.severity;
        const message =
          severity === rule.severity
            ? rule.message
            : `${rule.message} (Descriptive or example context; review manually.)`;
        add({
          severity,
          code: rule.code,
          category: rule.category,
          message,
          evidence: excerpt(line),
          path,
          line: lineNo,
        });
      }
      for (const m of line.matchAll(URL_PATTERN)) {
        const result = auditUrl(m[0]);
        if (!result) continue;
        const key = `${result.code}:${m[0]}`;
        if (result.severity === 'info' && seenUrlHosts.has(key)) continue;
        seenUrlHosts.add(key);
        add({ ...result, evidence: excerpt(line), path, line: lineNo });
      }
      if (/<!--[\s\S]*[A-Za-z]{3,}/.test(line)) {
        add({
          severity: 'warn',
          code: 'injection.html_comment',
          category: 'injection',
          message: 'Hidden HTML comment; content is invisible when rendered.',
          evidence: excerpt(line),
          path,
          line: lineNo,
        });
      }
      if (/[A-Za-z0-9+/]{200,}={0,2}/.test(line)) {
        add({
          severity: 'warn',
          code: 'injection.encoded_blob',
          category: 'injection',
          message: 'Long encoded blob; content cannot be reviewed as text.',
          evidence: excerpt(line).slice(0, 80),
          path,
          line: lineNo,
        });
      }
      if (inFence || fenceLine) return;
      if (heading) context = line;
      else if (LABEL.test(line)) context = line;
    });
  }

  // Executable resources: always flagged, never runnable by import.
  const scripts = pkg.files.filter((f) => f.kind === 'script');
  for (const s of scripts) {
    add({
      severity: 'warn',
      code: 'scripts.present',
      category: 'scripts',
      message:
        'Executable resource present. Scripts are disabled: no isolated sandbox is available and import can never enable them.',
      evidence: s.path,
      path: s.path,
    });
  }

  // License.
  const license = options.license !== undefined ? options.license : normalizeLicense(pkg.manifest.license);
  if (!isKnownLicense(license ?? null)) {
    add({
      severity: 'warn',
      code: pkg.manifest.license ? 'license.unrecognized' : 'license.missing',
      category: 'license',
      message: pkg.manifest.license
        ? `License "${pkg.manifest.license}" is not recognised; the skill stays quarantined until reviewed.`
        : 'No license found for this skill or its pack; the skill stays quarantined until reviewed.',
      evidence: pkg.manifest.license ?? '',
    });
  } else {
    add({
      severity: 'info',
      code: 'license.recognized',
      category: 'license',
      message: `License recognised: ${license}.`,
      evidence: license ?? '',
    });
  }

  // Size advisories beyond validation limits.
  const approxTokens = Math.ceil(pkg.instructions.length / 4);
  if (approxTokens > 5000) {
    add({
      severity: 'info',
      code: 'size.large_instructions',
      category: 'size',
      message: `Instructions are about ${approxTokens} tokens (recommended under 5000); they may be truncated in context.`,
      evidence: `${pkg.instructions.length} characters`,
    });
  }

  for (const [code, count] of perCode) {
    if (count > maxPerCode) {
      const first = findings.find((f) => f.code === code);
      if (first) first.message += ` (${count} occurrences; first ${maxPerCode} shown)`;
    }
  }
  const order: Record<AuditSeverity, number> = { block: 0, warn: 1, info: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

export type ImportStatus = 'quarantined' | 'disabled';

/**
 * Imports never auto-enable. A skill with any blocking finding or without a recognised license is quarantined
 * pending review; everything else is imported disabled. Enabling is a separate explicit user action, and scripts
 * can never be enabled by import.
 */
export function decideImportStatus(
  findings: readonly AuditFinding[],
  license: string | null | undefined,
): ImportStatus {
  if (findings.some((f) => f.severity === 'block')) return 'quarantined';
  if (!isKnownLicense(license ?? null) && !isKnownLicense(normalizeLicense(license))) return 'quarantined';
  return 'disabled';
}

export function topFinding(findings: readonly AuditFinding[]): AuditFinding | undefined {
  return findings[0];
}
