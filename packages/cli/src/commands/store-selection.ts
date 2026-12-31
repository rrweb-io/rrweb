import { isAbsolute, join } from 'node:path';

export type RuntimeStoreSelection =
  | { readonly kind: 'system' }
  | { readonly kind: 'secure-file'; readonly filePath: string };

export type ResolvedStoreSelection = Readonly<{
  storeSelection: 'system' | { readonly secureFile: string };
  stateDirectory: string;
}>;

export type CliPaths = Readonly<{
  data: string;
}>;

export class StoreSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreSelectionError';
  }
}

export function parseStoreSelection(input: {
  readonly credentialStore?: string;
  readonly credentialFile?: string;
}): RuntimeStoreSelection {
  if (input.credentialStore === undefined) {
    if (input.credentialFile !== undefined) {
      throw new StoreSelectionError(
        'The --credential-file option is only valid with --credential-store secure-file.',
      );
    }
    return Object.freeze({ kind: 'system' });
  }
  if (
    input.credentialStore !== 'system' &&
    input.credentialStore !== 'secure-file'
  ) {
    throw new StoreSelectionError(
      'The --credential-store option must be system or secure-file.',
    );
  }
  if (input.credentialStore === 'system') {
    if (input.credentialFile !== undefined) {
      throw new StoreSelectionError(
        'The --credential-file option is only valid with --credential-store secure-file.',
      );
    }
    return Object.freeze({ kind: 'system' });
  }
  if (input.credentialFile === undefined) {
    throw new StoreSelectionError(
      'The --credential-file option is required with --credential-store secure-file.',
    );
  }
  if (
    !isAbsolute(input.credentialFile) ||
    input.credentialFile.includes('\0')
  ) {
    throw new StoreSelectionError(
      'The --credential-file option must be an absolute path.',
    );
  }
  return Object.freeze({
    kind: 'secure-file',
    filePath: input.credentialFile,
  });
}

export function resolveStoreSelection(input: {
  readonly selection: RuntimeStoreSelection;
  readonly paths: CliPaths;
}): ResolvedStoreSelection {
  if (!isAbsolute(input.paths.data) || input.paths.data.includes('\0')) {
    throw new StoreSelectionError('The credential state path is invalid.');
  }
  const stateDirectory = join(input.paths.data, 'auth');
  if (!isAbsolute(stateDirectory)) {
    throw new StoreSelectionError('The credential state path is invalid.');
  }
  if (input.selection.kind === 'system') {
    return Object.freeze({ storeSelection: 'system', stateDirectory });
  }
  const secureFile = input.selection.filePath;
  if (!isAbsolute(secureFile) || secureFile.includes('\0')) {
    throw new StoreSelectionError('The credential file path is invalid.');
  }
  return Object.freeze({
    storeSelection: Object.freeze({ secureFile }),
    stateDirectory,
  });
}
