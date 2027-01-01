import { createRequire } from 'node:module';
import { z } from 'zod';

export const { version: cliVersion } = z
  .object({ version: z.string().min(1) })
  .parse(createRequire(import.meta.url)('@rrweb/cli/package.json'));

export const cliUserAgent = `rrweb-cli/${cliVersion}`;
