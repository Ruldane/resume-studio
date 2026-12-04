/**
 * MCP parity guard (ADR-0012): whatever the user can do in the app, an MCP client can do too. Every service method the
 * web app calls must also be called by an MCP tool, or be listed below with the reason it stays app-only. A new app
 * feature without its tool fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
const WEB = join(ROOT, 'apps/web/src');
const MCP = join(ROOT, 'packages/mcp/src');

/** App-only by design: sign-in, keys, model settings, MCP tokens and owner settings stay in the app (level 4). */
const APP_ONLY: Record<string, string> = {
  'auth.*': 'sign-in, sessions, accounts and passwords',
  'mcpTokens.*': 'MCP token management (a token cannot mint or revoke tokens)',
  'mcpConnections.*': 'outbound MCP connections hold third-party credentials',
  'providers.*': 'AI provider keys and endpoints',
  'modelRouting.update': 'model settings are owner-only',
  'budget.update': 'spending caps are changed by the owner in the app',
  'tremplin.saveLink': 'stores the Tremplin access token',
  'tremplin.deleteLink': 'removes the Tremplin access token',
  'tremplin.test': 'tests the stored Tremplin access token',
};

/** Reached by MCP through a service that calls the same method (the key must be called by that service). */
const VIA: Record<string, { via: string; reason: string }> = {
  'jobs.setApplicationStatus': {
    via: 'copilot.tracker',
    reason:
      'set_application_status goes through copilot.tracker.setStatus, which reads the revision then calls it',
  },
};

function files(dir: string, test: (f: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p, test) : test(p) ? [p] : [];
  });
}

const calls = (paths: string[], re: RegExp) =>
  new Set(paths.flatMap((p) => [...readFileSync(p, 'utf8').matchAll(re)].map((m) => `${m[1]}.${m[2]}`)));

const appOnly = (method: string) => method in APP_ONLY || `${method.split('.')[0]}.*` in APP_ONLY;

describe('MCP parity with the app', () => {
  it('reaches every service method the web app calls, or names why it stays app-only', () => {
    const web = calls(
      files(WEB, (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
      /\bservices\.([a-zA-Z]+)\.([a-zA-Z]+)[.(]/g,
    );
    // Tools call `services.x.y(`; a nested service such as `services.copilot.tracker.setStatus(` counts as `copilot.tracker`.
    const mcp = calls(
      files(MCP, (f) => f.endsWith('.ts') && !f.endsWith('.test.ts')),
      /\bservices\.([a-zA-Z]+)\.([a-zA-Z]+)[.(]/g,
    );
    const missing = [...web].filter((m) => !mcp.has(m) && !appOnly(m) && !mcp.has(VIA[m]?.via ?? '')).sort();
    expect(missing).toEqual([]);
  });

  it('keeps the exception lists honest', () => {
    const svcDir = join(ROOT, 'packages/services/src');
    for (const [method, { via }] of Object.entries(VIA)) {
      const [service, fn] = method.split('.') as [string, string];
      const source = files(svcDir, (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
        .map((p) => readFileSync(p, 'utf8'))
        .join('\n');
      expect(source, `${via} must call ${method}`).toContain(`.${service}.${fn}(`);
    }
  });
});
