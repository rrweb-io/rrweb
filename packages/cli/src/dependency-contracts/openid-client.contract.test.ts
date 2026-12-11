import * as oauth from 'openid-client';
import { z } from 'zod';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import {
  createLocalOAuthFixtureServer,
  fetchValidatedOAuthUserInfo,
  type LocalOAuthFixtureServer,
} from '../testing/local-oauth-server';

const CLIENT_ID = 'rrweb-cli-contract';
const REDIRECT_URI = 'http://127.0.0.1:49152/oauth/callback';
const SCOPES = [
  'shareable_links:manage',
  'user:org:read',
  'offline_access',
] as const;

const userInfoSchema = z.object({
  sub: z.string().min(1),
  org_id: z.string().min(1),
});

const fixtures: LocalOAuthFixtureServer[] = [];

async function startFixture(): Promise<LocalOAuthFixtureServer> {
  const fixture = await createLocalOAuthFixtureServer({
    clientId: CLIENT_ID,
    redirectUri: REDIRECT_URI,
    scopes: SCOPES,
  });
  fixtures.push(fixture);
  return fixture;
}

async function discover(
  fixture: LocalOAuthFixtureServer,
): Promise<oauth.Configuration> {
  return oauth.discovery(
    fixture.issuer,
    CLIENT_ID,
    { token_endpoint_auth_method: 'none' },
    oauth.None(),
    { execute: [oauth.allowInsecureRequests] },
  );
}

async function authorize(
  fixture: LocalOAuthFixtureServer,
  configuration: oauth.Configuration,
): Promise<{ callbackUrl: URL; codeVerifier: string; state: string }> {
  const codeVerifier = oauth.randomPKCECodeVerifier();
  const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
  const state = oauth.randomState();
  const authorizationUrl = oauth.buildAuthorizationUrl(configuration, {
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES.join(' '),
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });

  return {
    callbackUrl: await fixture.authorize(authorizationUrl),
    codeVerifier,
    state,
  };
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.close()));
});

describe('openid-client OAuth contracts', () => {
  it('discovers metadata and completes an OAuth-only PKCE code and refresh grant', async () => {
    const fixture = await startFixture();
    const configuration = await discover(fixture);
    const metadata = configuration.serverMetadata();

    expect(metadata.issuer).toBe(fixture.issuer.href);
    expect(metadata.authorization_endpoint).toBe(
      new URL('/authorize', fixture.issuer).href,
    );
    expect(metadata.token_endpoint).toBe(
      new URL('/token', fixture.issuer).href,
    );
    expect(metadata.userinfo_endpoint).toBe(
      new URL('/userinfo', fixture.issuer).href,
    );

    const authorization = await authorize(fixture, configuration);
    const tokens = await oauth.authorizationCodeGrant(
      configuration,
      authorization.callbackUrl,
      {
        expectedState: authorization.state,
        pkceCodeVerifier: authorization.codeVerifier,
      },
      { redirect_uri: REDIRECT_URI },
    );

    expect(tokens).toMatchObject({
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      scope: SCOPES.join(' '),
      token_type: 'bearer',
    });
    expect(tokens).not.toHaveProperty('id_token');
    expect(fixture.authorizationRequests).toEqual([
      expect.objectContaining({
        clientId: CLIENT_ID,
        codeChallengeMethod: 'S256',
        redirectUri: REDIRECT_URI,
        scopes: SCOPES,
      }),
    ]);
    expect(fixture.tokenRequests[0]).toMatchObject({
      clientId: CLIENT_ID,
      grantType: 'authorization_code',
      redirectUri: REDIRECT_URI,
    });

    const refreshed = await oauth.refreshTokenGrant(
      configuration,
      tokens.refresh_token!,
    );
    expect(refreshed).toMatchObject({
      access_token: 'access-token-2',
      scope: SCOPES.join(' '),
      token_type: 'bearer',
    });
    expect(refreshed).not.toHaveProperty('id_token');
    expect(fixture.tokenRequests[1]).toMatchObject({
      clientId: CLIENT_ID,
      grantType: 'refresh_token',
      refreshToken: 'refresh-token-1',
    });
  });

  it('rejects a callback whose state does not match before code exchange', async () => {
    const fixture = await startFixture();
    const configuration = await discover(fixture);
    const authorization = await authorize(fixture, configuration);
    authorization.callbackUrl.searchParams.set('state', 'attacker-state');

    await expect(
      oauth.authorizationCodeGrant(
        configuration,
        authorization.callbackUrl,
        {
          expectedState: authorization.state,
          pkceCodeVerifier: authorization.codeVerifier,
        },
        { redirect_uri: REDIRECT_URI },
      ),
    ).rejects.toMatchObject({
      name: 'ClientError',
      message: 'invalid response encountered',
    });
    expect(fixture.tokenRequests).toHaveLength(0);
  });

  it('parses an OAuth token endpoint error', async () => {
    const fixture = await startFixture();
    const configuration = await discover(fixture);
    const authorization = await authorize(fixture, configuration);
    fixture.failNextTokenRequest({
      error: 'invalid_grant',
      error_description: 'authorization code expired',
    });

    const exchange = oauth.authorizationCodeGrant(
      configuration,
      authorization.callbackUrl,
      {
        expectedState: authorization.state,
        pkceCodeVerifier: authorization.codeVerifier,
      },
      { redirect_uri: REDIRECT_URI },
    );

    await expect(exchange).rejects.toMatchObject({
      error: 'invalid_grant',
      error_description: 'authorization code expired',
    });
    await expect(exchange).rejects.toBeInstanceOf(oauth.ResponseBodyError);
  });
});

describe('package UserInfo transport contract', () => {
  it('accepts a same-origin response that passes the Zod schema', async () => {
    const fixture = await startFixture();

    await expect(
      fetchValidatedOAuthUserInfo({
        accessToken: 'access-token-1',
        endpoint: new URL('/userinfo', fixture.issuer),
        issuer: fixture.issuer,
        schema: userInfoSchema,
      }),
    ).resolves.toEqual({ sub: 'user_123', org_id: 'org_123' });
    expect(fixture.userInfoRequests).toEqual([
      { authorization: 'Bearer access-token-1' },
    ]);
  });

  it('rejects a cross-origin UserInfo endpoint without making a request', async () => {
    const fixture = await startFixture();
    const accessToken = 'cross-origin-secret';
    const request = fetchValidatedOAuthUserInfo({
      accessToken,
      endpoint: new URL('http://localhost:9/userinfo'),
      issuer: fixture.issuer,
      schema: userInfoSchema,
    });

    await expect(request).rejects.toThrow(
      'UserInfo endpoint must share the issuer origin',
    );
    await expect(request).rejects.not.toThrow(accessToken);
    expect(fixture.userInfoRequests).toHaveLength(0);
  });

  it('rejects redirects instead of forwarding the bearer token', async () => {
    const fixture = await startFixture();
    const accessToken = 'redirect-secret';
    const request = fetchValidatedOAuthUserInfo({
      accessToken,
      endpoint: new URL('/userinfo-redirect', fixture.issuer),
      issuer: fixture.issuer,
      schema: userInfoSchema,
    });

    await expect(request).rejects.toThrow('UserInfo endpoint redirected');
    await expect(request).rejects.not.toThrow(accessToken);
    expect(fixture.userInfoRequests).toHaveLength(0);
    expect(fixture.redirectTargetRequests).toHaveLength(0);
  });

  it('rejects a UserInfo response that fails the Zod schema', async () => {
    const fixture = await startFixture();

    await expect(
      fetchValidatedOAuthUserInfo({
        accessToken: 'access-token-1',
        endpoint: new URL('/userinfo-invalid', fixture.issuer),
        issuer: fixture.issuer,
        schema: userInfoSchema,
      }),
    ).rejects.toBeInstanceOf(z.ZodError);
  });
});
