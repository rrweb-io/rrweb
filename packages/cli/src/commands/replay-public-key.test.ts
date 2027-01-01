import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  PublicKeyLoginRequiredError,
  LOGIN_REQUIRED_MESSAGE,
  defaultPublicKeyPath,
  registerReplayPublicKeyCommand,
  runReplayPublicKeyCommand,
} from './replay-public-key.js';
import { cliUserAgent } from '../cli-version.js';
import { AuthError } from '../auth/index.js';
import {
  MissingRrwebCredentialError,
  resolveRrwebCredential,
} from '../replay/credentials.js';

const publicKey = 'public_key_rr_synthetic';
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'rrweb-public-key-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function dependencies(
  response: Response | (() => Promise<Response>) = jsonResponse(200, {
    publicApiKey: publicKey,
  }),
) {
  return {
    env: { RRWEB_PRIVATE_API_KEY: 'test_secret_key_rr_synthetic' },
    homeDir: home,
    createRuntime: vi.fn(async () => {
      throw new Error('No credential-store access expected');
    }),
    fetch: vi.fn(
      async (_url: URL | RequestInfo, _init?: RequestInit): Promise<Response> =>
        typeof response === 'function' ? response() : response.clone(),
    ),
    writeStdout: vi.fn(),
  };
}

const options = { skillProtocol: '1' };

const oauthAuthorization = {
  kind: 'oauth',
  bearerToken: 'oat_synthetic',
  tenantId: 'org_synthetic',
  userId: 'user_synthetic',
  clientId: 'client_synthetic',
  scopes: ['shareable_links:manage'],
  allowedApiOrigins: ['https://api.rrweb.com'],
} as const;

const notLoggedIn = () => new AuthError({ code: 'AUTH_CONFIGURATION_INVALID' });
const missingPrivateKeyFile = () =>
  new MissingRrwebCredentialError(
    'Missing RRWEB_PRIVATE_API_KEY; unable to use default credential file /home/x',
  );

/** Dependencies that authorize through the stored OAuth grant. */
function oauthDependencies(
  response?: Response,
  resolve: () => Promise<unknown> = async () => oauthAuthorization,
) {
  const deps = dependencies(response);
  return {
    ...deps,
    env: {},
    createRuntime: vi.fn(async () => ({ credentials: { resolve } } as never)),
    readConfiguredPrivateApiKey: vi.fn(async (): Promise<string> => {
      throw missingPrivateKeyFile();
    }),
  };
}

describe('rrweb replay public-key', () => {
  it('writes the public key to the skill default path with mode 0600', async () => {
    const deps = dependencies();
    await runReplayPublicKeyCommand(options, deps);

    const path = defaultPublicKeyPath(home);
    expect(await readFile(path, 'utf8')).toBe(`${publicKey}\n`);
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    expect(deps.fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('/public-api-key', 'https://api.rrweb.com'),
      expect.objectContaining({
        headers: {
          authorization: 'Bearer test_secret_key_rr_synthetic',
          'user-agent': cliUserAgent,
        },
        redirect: 'manual',
      }),
    );
    const stdout = deps.writeStdout.mock.calls.flat().join('');
    expect(JSON.parse(stdout)).toEqual({ path });
    expect(stdout).not.toContain(publicKey);
  });

  it('creates a private parent directory but keeps an existing one', async () => {
    const created = join(home, 'new', 'key');
    await runReplayPublicKeyCommand(
      { ...options, output: created },
      dependencies(),
    );
    const shared = join(home, 'shared');
    await mkdir(shared, { mode: 0o755 });
    await chmod(shared, 0o755);
    await runReplayPublicKeyCommand(
      { ...options, output: join(shared, 'key') },
      dependencies(),
    );
    if (process.platform !== 'win32') {
      expect((await stat(join(home, 'new'))).mode & 0o777).toBe(0o700);
      expect((await stat(shared)).mode & 0o777).toBe(0o755);
    }
  });

  it('leaves a sticky existing parent directory unchanged', async () => {
    if (process.platform === 'win32') return;
    const sticky = join(home, 'sticky');
    await mkdir(sticky);
    await chmod(sticky, 0o1777);
    await runReplayPublicKeyCommand(
      { ...options, output: join(sticky, 'key') },
      dependencies(),
    );
    expect((await stat(sticky)).mode & 0o7777).toBe(0o1777);
    expect((await stat(join(sticky, 'key'))).mode & 0o777).toBe(0o600);
  });

  it('refuses to overwrite a hard-linked key file', async () => {
    const target = join(home, 'target');
    const linked = join(home, 'linked');
    await writeFile(target, 'unchanged');
    await link(target, linked);
    await expect(
      runReplayPublicKeyCommand({ ...options, output: linked }, dependencies()),
    ).rejects.toThrow('is not a regular file');
    expect(await readFile(target, 'utf8')).toBe('unchanged');
  });

  it.each([
    ['a private API key', 'secret_key_rr_private\n'],
    ['a stored OAuth grant', '{"refreshToken":"rt_synthetic"}\n'],
    ['unrelated content', 'hello\n'],
  ])('refuses to overwrite a file containing %s', async (_name, content) => {
    const target = join(home, 'existing');
    await writeFile(target, content, { mode: 0o600 });
    const deps = dependencies();
    await expect(
      runReplayPublicKeyCommand({ ...options, output: target }, deps),
    ).rejects.toThrow('does not contain a public API key');
    expect(await readFile(target, 'utf8')).toBe(content);
  });

  it.each([
    ['an empty file', ''],
    ['a whitespace-only file', ' \n'],
  ])('replaces %s', async (_name, content) => {
    const target = join(home, 'empty');
    await writeFile(target, content, { mode: 0o600 });
    await runReplayPublicKeyCommand(
      { ...options, output: target },
      dependencies(),
    );
    expect(await readFile(target, 'utf8')).toBe(`${publicKey}\n`);
  });

  it('refuses to overwrite a large file even if it starts with a public key', async () => {
    const target = join(home, 'large');
    const content = `public_key_rr_${'a'.repeat(5000)}\n`;
    await writeFile(target, content, { mode: 0o600 });
    await expect(
      runReplayPublicKeyCommand({ ...options, output: target }, dependencies()),
    ).rejects.toThrow('does not contain a public API key');
    expect(await readFile(target, 'utf8')).toBe(content);
  });

  it('refuses a private key file reached through a symlinked directory', async () => {
    const real = join(home, 'real');
    await mkdir(real);
    await writeFile(join(real, 'private-api-key'), 'secret_key_rr_private\n', {
      mode: 0o600,
    });
    await symlink(real, join(home, 'alias'));
    await expect(
      runReplayPublicKeyCommand(
        { ...options, output: join(home, 'alias', 'private-api-key') },
        dependencies(),
      ),
    ).rejects.toThrow('does not contain a public API key');
    expect(await readFile(join(real, 'private-api-key'), 'utf8')).toBe(
      'secret_key_rr_private\n',
    );
  });

  it('asks for a login when the configured private key file is missing', async () => {
    const deps = oauthDependencies(undefined, async () => {
      throw notLoggedIn();
    });
    deps.readConfiguredPrivateApiKey.mockImplementation(async () =>
      resolveRrwebCredential('private', {
        env: { RRWEB_PRIVATE_API_KEY_FILE: join(home, 'missing') },
      }),
    );
    await expect(
      runReplayPublicKeyCommand(options, deps),
    ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
  });

  it('asks for a login when a private key file is rejected', async () => {
    const deps = oauthDependencies(jsonResponse(401, {}), async () => ({
      kind: 'apiKey',
      source: 'configuredFile',
      bearerToken: 'secret_key_rr_from_file',
      allowedApiOrigins: ['https://api.rrweb.com'],
    }));
    await expect(
      runReplayPublicKeyCommand(options, deps),
    ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
  });

  it('checks the protocol without credentials or network', async () => {
    const deps = dependencies();
    await runReplayPublicKeyCommand({ ...options, check: true }, deps);
    expect(deps.writeStdout).toHaveBeenCalledExactlyOnceWith(
      'rrweb replay public-key protocol 1 ready\n',
    );
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('replaces an existing key file', async () => {
    const path = join(home, 'key');
    await writeFile(path, 'public_key_rr_old\n', { mode: 0o600 });
    await runReplayPublicKeyCommand(
      { ...options, output: path },
      dependencies(),
    );
    expect(await readFile(path, 'utf8')).toBe(`${publicKey}\n`);
  });

  it('refuses to write through a symbolic link', async () => {
    const target = join(home, 'target');
    const link = join(home, 'link');
    await writeFile(target, 'unchanged');
    await symlink(target, link);
    await expect(
      runReplayPublicKeyCommand({ ...options, output: link }, dependencies()),
    ).rejects.toThrow('is not a regular file');
    expect(await readFile(target, 'utf8')).toBe('unchanged');
  });

  it('requires an absolute output path', async () => {
    await expect(
      runReplayPublicKeyCommand(
        { ...options, output: 'relative/key' },
        dependencies(),
      ),
    ).rejects.toThrow('arguments: --output must be an absolute path');
  });

  it.each([401, 403])(
    'asks the operator to log in when the API rejects the OAuth token with %i',
    async (status) => {
      await expect(
        runReplayPublicKeyCommand(
          options,
          oauthDependencies(jsonResponse(status, {})),
        ),
      ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
    },
  );

  it('explains a private API key without the read scope', async () => {
    const deps = dependencies(
      new Response(
        'Upstream authentication error: missing scope read:recordingEvents',
        { status: 401 },
      ),
    );
    await expect(runReplayPublicKeyCommand(options, deps)).rejects.toThrow(
      'the configured private API key needs read:recordingEvents',
    );
  });

  it('times out when the response body stalls', async () => {
    vi.useFakeTimers();
    try {
      const deps = dependencies();
      deps.fetch.mockImplementation(async (_url, init) => {
        const signal = init?.signal;
        if (!signal) throw new Error('expected an abort signal');
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"publicApi'));
            signal.addEventListener('abort', () =>
              controller.error(new Error('aborted')),
            );
          },
        });
        return new Response(body, { status: 200 });
      });
      const result = expect(
        runReplayPublicKeyCommand(options, deps),
      ).rejects.toThrow('public-key: the rrweb API could not be reached');
      await vi.advanceTimersByTimeAsync(30_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not ask for a login when a configured API key is rejected', async () => {
    await expect(
      runReplayPublicKeyCommand(options, dependencies(jsonResponse(401, {}))),
    ).rejects.toThrow('the configured private API key was rejected');
  });

  it('uses the stored OAuth token when no API key is configured', async () => {
    const deps = oauthDependencies();
    await runReplayPublicKeyCommand(options, deps);
    expect(deps.fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: {
          authorization: 'Bearer oat_synthetic',
          'user-agent': cliUserAgent,
        },
      }),
    );
  });

  it.each([
    ['an invalid stored grant', 'AUTH_STORED_GRANT_INVALID'],
    ['a revoked grant', 'AUTH_REFRESH_INVALID_GRANT'],
  ] as const)('asks the operator to log in after %s', async (_name, code) => {
    const deps = oauthDependencies(undefined, async () => {
      throw new AuthError({ code });
    });
    await expect(
      runReplayPublicKeyCommand(options, deps),
    ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
  });

  it('reports credential-store failures instead of asking for a login', async () => {
    const deps = oauthDependencies(undefined, async () => {
      throw new AuthError({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
    });
    await expect(runReplayPublicKeyCommand(options, deps)).rejects.toThrow(
      'public-key: no rrweb credential is available (The credential store is unavailable.)',
    );
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('asks the operator to log in when no private key file exists', async () => {
    const deps = oauthDependencies(undefined, async () => {
      throw notLoggedIn();
    });
    deps.readConfiguredPrivateApiKey.mockRejectedValue(
      new MissingRrwebCredentialError('reworded message'),
    );
    await expect(
      runReplayPublicKeyCommand(options, deps),
    ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
  });

  it('asks the operator to log in when no credential is available', async () => {
    const deps = oauthDependencies(undefined, async () => {
      throw notLoggedIn();
    });
    await expect(
      runReplayPublicKeyCommand(options, deps),
    ).rejects.toBeInstanceOf(PublicKeyLoginRequiredError);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['a private key', { publicApiKey: 'secret_key_rr_nope' }],
    ['a missing field', {}],
  ])('rejects a response containing %s', async (_name, body) => {
    await expect(
      runReplayPublicKeyCommand(options, dependencies(jsonResponse(200, body))),
    ).rejects.toThrow('public-key: the rrweb API response was malformed');
  });

  it('explains a missing organization key', async () => {
    const deps = dependencies(
      jsonResponse(404, {
        error: { code: 'no_public_api_key', message: 'any wording' },
      }),
    );
    await expect(runReplayPublicKeyCommand(options, deps)).rejects.toThrow(
      'your organization has no public API key',
    );
  });

  it('reports an API without the public-key route', async () => {
    const deps = dependencies(new Response('404 Not Found', { status: 404 }));
    await expect(runReplayPublicKeyCommand(options, deps)).rejects.toThrow(
      'the rrweb API does not support this command',
    );
  });

  it('prints the login prompt and exits 3 from the registered command', async () => {
    const deps = oauthDependencies(undefined, async () => {
      throw notLoggedIn();
    });
    const writeStderr = vi.fn();
    const setExitCode = vi.fn();
    const replay = new Command('replay');
    registerReplayPublicKeyCommand(replay, {
      ...deps,
      writeStderr,
      setExitCode,
    });
    await replay.parseAsync(['public-key', '--skill-protocol', '1'], {
      from: 'user',
    });
    expect(writeStderr).toHaveBeenCalledExactlyOnceWith(LOGIN_REQUIRED_MESSAGE);
    expect(setExitCode).toHaveBeenCalledExactlyOnceWith(3);
  });
});
