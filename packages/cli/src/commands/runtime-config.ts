import type {
  CredentialProvider,
  LoginService,
  LogoutService,
  SecretRedactor,
  StatusService,
} from '../auth/index.js';
import type { TrustedCliOAuthConfig } from '../config/rrweb.js';
import { createDefaultRrwebCliRuntime } from './internal/runtime-config.js';
import type { RuntimeStoreSelection } from './store-selection.js';

export type CliDependencies = Readonly<{
  redactor: SecretRedactor;
  login: LoginService;
  status: StatusService;
  logout: LogoutService;
  credentials?: CredentialProvider;
  loginTimeoutMs?: number;
  deviceLoginTimeoutMs?: number;
}>;

export type CliRuntimeFactory = (
  selection: RuntimeStoreSelection,
) => Promise<CliDependencies>;

export type BrowserLauncher = (url: string) => Promise<unknown>;

export type AuthCommandContext = Readonly<{
  createRuntime: CliRuntimeFactory;
  openBrowser: BrowserLauncher;
  writeStdout: (message: string) => unknown;
  writeStderr: (message: string) => unknown;
  setExitCode: (exitCode: number) => void;
}>;

export type RrwebCliRuntimeInput = Readonly<{
  configuration: TrustedCliOAuthConfig;
  storeSelection: 'system' | { readonly secureFile: string };
  stateDirectory: string;
}>;

export function createRrwebCliRuntime(
  input: RrwebCliRuntimeInput,
): Promise<CliDependencies> {
  return createDefaultRrwebCliRuntime(input);
}
