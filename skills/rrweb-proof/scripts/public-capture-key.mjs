import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const publicKeyPattern =
  /^(?:public_key_rr_|test_public_key_rr_)[A-Za-z0-9._~-]+$/u;
const privateKeyMarker = /(?:test_)?secret_key_rr_/u;

function validatePublicKey(value, source) {
  if (!publicKeyPattern.test(value) || privateKeyMarker.test(value)) {
    throw new Error(`Invalid rrweb public credential in ${source}`);
  }
  return value;
}

async function readPublicKeyFile(path) {
  let handle;
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('symbolic link');
    const nonblocking =
      typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0;
    const noFollow =
      typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    handle = await open(path, constants.O_RDONLY | noFollow | nonblocking);
  } catch {
    throw new Error(`Unable to read rrweb public credential file ${path}`);
  }
  try {
    const status = await handle.stat();
    if (!status.isFile()) {
      throw new Error(
        `rrweb public credential file ${path} must be a regular file`,
      );
    }
    if (process.platform !== 'win32' && (status.mode & 0o777) !== 0o600) {
      throw new Error(
        `rrweb public credential file ${path} must use mode 0600`,
      );
    }
    const contents = await handle.readFile('utf8');
    const credential = contents.endsWith('\r\n')
      ? contents.slice(0, -2)
      : contents.endsWith('\n')
      ? contents.slice(0, -1)
      : contents;
    return validatePublicKey(credential, path);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function resolvePublicCaptureKey(options = {}) {
  const env = options.env ?? process.env;
  const environmentValue = env.RRWEB_PUBLIC_API_KEY;
  if (environmentValue !== undefined && environmentValue.length > 0) {
    return validatePublicKey(environmentValue, 'RRWEB_PUBLIC_API_KEY');
  }

  const explicitFile = env.RRWEB_PUBLIC_API_KEY_FILE?.trim();
  const defaultPath = join(
    options.homeDir ?? homedir(),
    '.config',
    'rrweb',
    'pr-replay',
    'public-api-key',
  );
  try {
    return await readPublicKeyFile(explicitFile || defaultPath);
  } catch (error) {
    if (explicitFile) throw error;
    throw new Error(
      `Missing RRWEB_PUBLIC_API_KEY; unable to use default public credential file ${defaultPath}. Run \`npx --yes @rrweb/cli replay public-key --skill-protocol 1\` to save it.`,
    );
  }
}
