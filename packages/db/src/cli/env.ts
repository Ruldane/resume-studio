import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** Load the repository-root .env for CLI scripts (Node built-in loader, no dotenv dependency). */
export function loadEnv() {
  for (const dir of [process.cwd(), resolve(process.cwd(), '..'), resolve(process.cwd(), '../..')]) {
    const file = resolve(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
  }
}
