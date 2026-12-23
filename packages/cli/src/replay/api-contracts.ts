import { z } from 'zod';
import {
  RRWEB_SHARE_ORIGIN,
  shareOriginForApiOrigin,
} from '../config/rrweb.js';

export const CREATE_REPLAY_SHARE_MIN_EXPIRY_SECONDS = 3_600;
export const CREATE_REPLAY_SHARE_MAX_EXPIRY_SECONDS = 2_592_000;
export const CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS = 2_592_000;

const tokenPattern = '(?:[A-Za-z0-9]{22}|[A-Za-z0-9_-]{43})';
const exactTokenPattern = new RegExp(`^${tokenPattern}$`);
// Root-path links exist only on the share host. For `/shares/` links this checks
// the shape only; parseCanonicalArtifact decides which origins are trusted.
const canonicalShareUrlPattern = new RegExp(
  `^(?:${RRWEB_SHARE_ORIGIN.replaceAll(
    '.',
    '\\.',
  )}|https://[^/?#@\\\\]+/shares)/${tokenPattern}$`,
);
const shortPlayerUrlPattern = new RegExp(`^/(${tokenPattern})$`);
const legacyPlayerUrlPattern = new RegExp(`^/shares/(${tokenPattern})/player$`);
const shortEventsUrlPattern = new RegExp(`^/(${tokenPattern})/events$`);
const legacyEventsUrlPattern = new RegExp(`^/shares/(${tokenPattern})/events$`);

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
      .regex(
        new RegExp(`^(?:/${tokenPattern}|/shares/${tokenPattern}/player)$`),
      ),
    events: z
      .object({
        status: z.literal('inline'),
        eventsUrl: z
          .string()
          .regex(new RegExp(`^(?:/shares)?/${tokenPattern}/events$`)),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    const shortPlayer = shortPlayerUrlPattern.exec(value.playerUrl);
    const shortEvents = shortEventsUrlPattern.exec(value.events.eventsUrl);
    const legacyPlayer = legacyPlayerUrlPattern.exec(value.playerUrl);
    const legacyEvents = legacyEventsUrlPattern.exec(value.events.eventsUrl);
    const matched =
      (shortPlayer !== null &&
        shortEvents !== null &&
        shortPlayer[1] === shortEvents[1]) ||
      (legacyPlayer !== null &&
        legacyEvents !== null &&
        legacyPlayer[1] === legacyEvents[1]);
    if (!matched) {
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

export type ParsedCanonicalShareUrl = {
  origin: string;
  token: string;
  mode: 'short' | 'legacy';
};

function parseCanonicalShareUrl(
  url: string,
  apiOrigin: string,
): ParsedCanonicalShareUrl | undefined {
  try {
    const shareUrl = new URL(url);
    if (
      shareUrl.username ||
      shareUrl.password ||
      shareUrl.search !== '' ||
      shareUrl.hash !== ''
    ) {
      return undefined;
    }
    const path = shareUrl.pathname.split('/');
    const shareOrigin = shareOriginForApiOrigin(apiOrigin);
    if (shareOrigin !== undefined && shareUrl.origin === shareOrigin) {
      const token = path[1];
      return path.length === 2 &&
        token !== undefined &&
        exactTokenPattern.test(token)
        ? { origin: shareOrigin, token, mode: 'short' }
        : undefined;
    }
    if (shareUrl.origin === apiOrigin) {
      const token = path[2];
      return path.length === 3 &&
        path[1] === 'shares' &&
        token !== undefined &&
        exactTokenPattern.test(token)
        ? { origin: apiOrigin, token, mode: 'legacy' }
        : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function parseCanonicalArtifact(
  value: unknown,
  apiOrigin: string,
):
  | { artifact: ReplayArtifact; canonical: ParsedCanonicalShareUrl }
  | undefined {
  const artifact = replayShareCreationResponseSchema.safeParse(value);
  if (!artifact.success) {
    return undefined;
  }

  const canonical = parseCanonicalShareUrl(artifact.data.url, apiOrigin);
  return canonical ? { artifact: artifact.data, canonical } : undefined;
}
