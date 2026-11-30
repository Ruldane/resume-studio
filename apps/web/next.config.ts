import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// Single source of configuration: the repository-root .env (Docker passes real env vars instead).
const rootEnv = resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const config: NextConfig = {
  reactStrictMode: true,
  // Dev only: lets the HMR socket and dev resources load when the app is opened via 127.0.0.1.
  allowedDevOrigins: ['127.0.0.1'],
  poweredByHeader: false,
  transpilePackages: [
    '@resume-studio/domain',
    '@resume-studio/db',
    '@resume-studio/services',
    '@resume-studio/documents',
    '@resume-studio/renderer',
    '@resume-studio/security',
    '@resume-studio/intelligence',
    '@resume-studio/skills',
    '@resume-studio/ai',
    '@resume-studio/harness',
    '@resume-studio/mcp',
    '@resume-studio/ingestion',
    '@resume-studio/test-fixtures',
  ],
  serverExternalPackages: [
    '@electric-sql/pglite',
    'playwright-core',
    'pg',
    'unpdf',
    'mammoth',
    'docx',
    'jszip',
  ],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
