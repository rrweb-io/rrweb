import { z } from 'zod';
import {
  captureReceiptSchema,
  verificationExpectationsSchema,
} from '../replay/verification-contracts.js';
import { replayShareCreationResponseSchema } from '../replay/api-contracts.js';

const repoPath = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.split('/').includes('..') &&
      !value.includes('\\'),
    'Use a repository-relative path',
  );
export const journeyManifestSchema = z
  .object({
    schemaVersion: z.literal('rrweb.journeys/1'),
    id: z.string().min(1),
    claims: z
      .array(
        z
          .object({
            id: z.string().min(1),
            description: z.string().min(1),
            file: repoPath,
            test: z.string().min(1),
            assertion: z.string().min(1),
            requiredChecks: z
              .array(z.enum(['capture', 'replay', 'build']))
              .default([]),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type JourneyManifest = z.infer<typeof journeyManifestSchema>;
export const journeyAttachmentSchema = z
  .object({
    claimId: z.string().min(1),
    recordingId: z.uuid(),
    receipt: captureReceiptSchema,
    eventsJson: z
      .string()
      .min(1)
      .max(10 * 1024 * 1024),
    buildCommit: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
    artifact: replayShareCreationResponseSchema.optional(),
    expectations: verificationExpectationsSchema.optional(),
  })
  .strict();
export const runnerReportSchema = z.object({
  runId: z.uuid(),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  rootDir: z.string().default(''),
  status: z.enum(['passed', 'failed', 'timedout', 'interrupted']),
  errors: z.array(z.string()),
  tests: z.array(
    z.object({
      id: z.string(),
      file: z.string(),
      title: z.string(),
      project: z.string(),
      expectedStatus: z.string(),
      attempts: z.array(
        z.object({
          retry: z.number(),
          status: z.string(),
          assertions: z.array(z.string()),
          attachments: z.array(journeyAttachmentSchema),
          errors: z.array(z.string()),
        }),
      ),
    }),
  ),
});
export type RunnerReport = z.infer<typeof runnerReportSchema>;
