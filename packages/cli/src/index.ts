export {
  createProgram,
  type CreateProgramOptions,
} from './commands/program.js';
export {
  runCliFromProcess,
  type RunCliFromProcessOptions,
} from './commands/run-cli-from-process.js';
export {
  createRrwebCliRuntime,
  type BrowserLauncher,
  type CliDependencies,
  type CliRuntimeFactory,
} from './commands/runtime-config.js';
export {
  RRWEB_API_ORIGINS,
  createTrustedCliOAuthConfig,
  getRrwebProductionCliOAuthConfig,
  type TrustedCliOAuthConfig,
} from './config/rrweb.js';

export {
  captureTest,
  type CaptureClient,
  verifyCapture,
} from './replay/capture-evidence.js';
export { verifyReplay } from './replay/verification.js';
export {
  captureReceiptSchema,
  verificationExpectationsSchema,
  type CaptureReceipt,
  type VerificationReport,
} from './replay/verification-contracts.js';

export { selectJourneys } from './journeys/selection.js';
export { evaluateJourneys } from './journeys/evidence.js';
export {
  journeyManifestSchema,
  journeyAttachmentSchema,
  runnerReportSchema,
} from './journeys/contracts.js';
