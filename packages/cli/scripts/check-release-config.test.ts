import { describe, expect, it, vi } from 'vite-plus/test';

import {
  RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
  RRWEB_PRODUCTION_OAUTH_ISSUER,
  createTrustedCliOAuthConfig,
} from '../src/config/rrweb.js';
import {
  FAILURE_LINE,
  PASS_LINE,
  checkRrwebCliReleaseConfiguration,
} from './check-release-config.js';

describe('rrweb CLI release configuration gate', () => {
  it('accepts only the exact frozen production tuple and canonical API origins', () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: RRWEB_PRODUCTION_OAUTH_ISSUER,
      clientId: RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
      allowedApiOrigins: [
        'https://api.rrweb.com',
        'https://api.rrwebcloud.com',
      ],
    });

    expect(checkRrwebCliReleaseConfiguration(() => configuration)).toEqual({
      ok: true,
      line: PASS_LINE,
    });

    configuration.issuer.pathname = '/mutated';
    expect(checkRrwebCliReleaseConfiguration(() => configuration)).toEqual({
      ok: false,
      line: FAILURE_LINE,
    });

    for (const candidate of [
      createTrustedCliOAuthConfig({
        issuer: 'https://attacker.example',
        clientId: RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
        allowedApiOrigins: [
          'https://api.rrweb.com',
          'https://api.rrwebcloud.com',
        ],
      }),
      createTrustedCliOAuthConfig({
        issuer: RRWEB_PRODUCTION_OAUTH_ISSUER,
        clientId: 'other-public-client',
        allowedApiOrigins: [
          'https://api.rrweb.com',
          'https://api.rrwebcloud.com',
        ],
      }),
    ]) {
      expect(checkRrwebCliReleaseConfiguration(() => candidate)).toEqual({
        ok: false,
        line: FAILURE_LINE,
      });
    }
  });

  it('uses the embedded production tuple regardless of process settings', () => {
    vi.stubEnv('RRWEB_CLERK_TEST_ISSUER', 'https://untrusted.example');
    vi.stubEnv('RRWEB_CLERK_TEST_OAUTH_CLIENT_ID', 'untrusted-client');
    try {
      expect(checkRrwebCliReleaseConfiguration()).toEqual({
        ok: true,
        line: PASS_LINE,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
