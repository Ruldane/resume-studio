/**
 * Host permission catalogue (SPEC §9.6). Skills may *request* permissions (e.g. via `allowed-tools`), but only
 * host-level grants are authoritative, and script execution is always denied in this release.
 */
export const HOST_PERMISSIONS = [
  'candidate:read',
  'job:read',
  'proposal:write',
  'web:fetch',
  'github:read',
  'renderer',
  'mcp:external',
  'script:execute',
] as const;

export type HostPermission = (typeof HOST_PERMISSIONS)[number];

export const HOST_PERMISSION_LABELS: Record<HostPermission, string> = {
  'candidate:read': 'Read the selected candidate context',
  'job:read': 'Read the selected job and company snapshot',
  'proposal:write': 'Write proposals for human review (never direct edits)',
  'web:fetch': 'Fetch public web pages through the URL-safety broker',
  'github:read': 'Read authorised GitHub repositories',
  renderer: 'Render document previews and exports',
  'mcp:external': 'Call external MCP tools',
  'script:execute': 'Execute packaged scripts (disabled: no sandbox available)',
};

/** Default grant for an imported skill: read-only instruction mode. */
export const DEFAULT_IMPORTED_GRANTS: readonly HostPermission[] = ['candidate:read', 'job:read'];

export const SCRIPT_EXECUTION_AVAILABLE = false;

export function isHostPermission(value: string): value is HostPermission {
  return (HOST_PERMISSIONS as readonly string[]).includes(value);
}

export interface AllowedToolsMapping {
  requested: HostPermission[];
  unmapped: string[];
}

const TOOL_RULES: Array<[RegExp, HostPermission[]]> = [
  [
    /^(bash|shell|sh|zsh|powershell|pwsh|cmd|exec|run|terminal|python|node|deno|bun|npx|npm|pip|uv)\b/i,
    ['script:execute'],
  ],
  [/^mcp__github|^github\b|^gh\b/i, ['github:read']],
  [/^mcp__/i, ['mcp:external']],
  [/^(webfetch|websearch|fetch|http|browser|curl|wget|web)\b/i, ['web:fetch']],
  [/^(read|view|glob|grep|ls|list|search|notebookread)\b/i, ['candidate:read', 'job:read']],
  [/^(write|edit|multiedit|notebookedit|create|update|patch)\b/i, ['proposal:write']],
  [/^(render|pdf|docx|export|preview)\b/i, ['renderer']],
];

/**
 * Maps `allowed-tools` entries (e.g. `Bash(git:*) Read WebFetch`) to host permission *requests*. This is a hint
 * for the import preview only; it never grants anything.
 */
export function mapAllowedToolsToRequests(
  allowedTools: string | readonly string[] | undefined,
): AllowedToolsMapping {
  const tokens = typeof allowedTools === 'string' ? allowedTools.split(/\s+/) : [...(allowedTools ?? [])];
  const requested = new Set<HostPermission>();
  const unmapped: string[] = [];
  for (const raw of tokens) {
    const token = raw.trim();
    if (!token) continue;
    if (isHostPermission(token)) {
      requested.add(token);
      continue;
    }
    const rule = TOOL_RULES.find(([re]) => re.test(token));
    if (rule) for (const p of rule[1]) requested.add(p);
    else unmapped.push(token);
  }
  return { requested: HOST_PERMISSIONS.filter((p) => requested.has(p)), unmapped };
}

export interface EffectivePermissions {
  effective: HostPermission[];
  denied: Array<{ permission: HostPermission; reason: string }>;
}

/** Effective permissions = requested ∩ granted, with script execution always denied in this release. */
export function effectivePermissions(
  requested: readonly HostPermission[],
  granted: readonly HostPermission[],
): EffectivePermissions {
  const grantSet = new Set(granted);
  const effective: HostPermission[] = [];
  const denied: EffectivePermissions['denied'] = [];
  for (const permission of HOST_PERMISSIONS.filter((p) => requested.includes(p))) {
    if (permission === 'script:execute' && !SCRIPT_EXECUTION_AVAILABLE) {
      denied.push({
        permission,
        reason: 'Script execution is disabled: no isolated sandbox is available in this release.',
      });
    } else if (!grantSet.has(permission)) {
      denied.push({ permission, reason: 'Not granted by the workspace administrator.' });
    } else {
      effective.push(permission);
    }
  }
  return { effective, denied };
}
