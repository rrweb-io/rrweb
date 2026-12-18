import { z } from 'zod';

export const CREATE_REPLAY_SHARE_MIN_EXPIRY_SECONDS = 3_600;
export const CREATE_REPLAY_SHARE_MAX_EXPIRY_SECONDS = 2_592_000;
export const CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS = 2_592_000;

const tokenPattern = '[A-Za-z0-9_-]{43}';
const canonicalShareUrlPattern =
  /^https:\/\/[^/?#@\\]+\/shares\/[A-Za-z0-9_-]{43}$/;

export const createReplayShareRequestSchema = z
  .object({
    expiresInSeconds: z
      .number()
      .int()
      .min(CREATE_REPLAY_SHARE_MIN_EXPIRY_SECONDS)
      .max(CREATE_REPLAY_SHARE_MAX_EXPIRY_SECONDS)
      .optional(),
  })
  .strict();

export const replayShareCreationResponseSchema = z
  .object({
    recordingId: z.uuid(),
    url: z.url().regex(canonicalShareUrlPattern),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export const recordingShareabilityResponseSchema = z
  .object({ status: z.enum(['pending', 'ready']) })
  .strict();

// Privacy checks must also inspect fields added by recorder plugins.
const rrwebEventPublicSchema = z.looseObject({
  type: z.number(),
  timestamp: z.number(),
  data: z.record(z.string(), z.unknown()),
  originalTimestamp: z.number().optional(),
});

export const eventsResponseSchema = z.array(rrwebEventPublicSchema);

export const replayShareDescriptorSchema = z
  .object({
    recordingId: z.uuid(),
    expiresAt: z.number().int().positive(),
    playerUrl: z
      .string()
      .regex(new RegExp(`^/shares/(${tokenPattern})/player$`)),
    events: z
      .object({
        status: z.literal('inline'),
        eventsUrl: z
          .string()
          .regex(new RegExp(`^/shares/(${tokenPattern})/events$`)),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.playerUrl.split('/')[2] !== value.events.eventsUrl.split('/')[2]
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Replay share links must use one bearer token',
      });
    }
  });

export type ReplayArtifact = z.infer<typeof replayShareCreationResponseSchema>;
export type RecordingShareability = z.infer<
  typeof recordingShareabilityResponseSchema
>;

export function validateCanonicalArtifact(
  value: unknown,
  apiOrigin: string,
): ReplayArtifact | undefined {
  const artifact = replayShareCreationResponseSchema.safeParse(value);
  if (!artifact.success) {
    return undefined;
  }

  try {
    const shareUrl = new URL(artifact.data.url);
    const path = shareUrl.pathname.split('/');
    const token = path[2];
    return shareUrl.origin === apiOrigin &&
      !shareUrl.username &&
      !shareUrl.password &&
      path.length === 3 &&
      token !== undefined &&
      new RegExp(`^${tokenPattern}$`).test(token) &&
      shareUrl.search === '' &&
      shareUrl.hash === ''
      ? artifact.data
      : undefined;
  } catch {
    return undefined;
  }
}
