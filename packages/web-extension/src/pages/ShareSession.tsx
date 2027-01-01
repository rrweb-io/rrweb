import { useEffect, useRef, useState } from 'react';
import Browser from 'webextension-polyfill';
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Button,
  Flex,
  Link,
  Text,
} from '@chakra-ui/react';
import { FiShare2 } from 'react-icons/fi';
import { config, connectUrl, dashboardRecordingUrl } from '~/config';
import { LocalDataKey, ServiceName } from '~/types';
import type {
  CloudAccount,
  LocalData,
  SessionSource,
  SharedSessions,
  ShareResult,
} from '~/types';
import Channel from '~/utils/channel';
import { useConnection } from '~/utils/useConnection';

const channel = new Channel();

/**
 * Whether this session was uploaded with Share, as stored by the background.
 * unavailable: storage could not be read, so it may already be in rrweb.
 */
type StoredShare =
  | { name: 'loading' }
  | { name: 'unavailable' }
  | { name: 'not-shared' }
  | { name: 'pending'; orgId: string; orgName: string }
  | { name: 'shared'; recordingId: string };

/** This page's own attempt to share the session. */
type Attempt =
  | { name: 'not-shared' }
  /** `account` is the organization the dialog names, even if it changes. */
  | { name: 'confirming'; account: CloudAccount }
  | { name: 'uploading' }
  | { name: 'shared'; recordingId: string }
  | { name: 'share-failed'; errorMessage: string };

const NO_ANSWER_ERROR =
  'The extension did not answer. Reload the page and try again.';

function storedShareFrom(
  shared: SharedSessions | undefined,
  sessionId: string,
): StoredShare {
  const share = shared?.[sessionId];
  if (share?.state === 'shared')
    return { name: 'shared', recordingId: share.recordingId };
  // A pending share is resumed by pressing Share again, in its organization.
  if (share?.state === 'pending')
    return { name: 'pending', orgId: share.orgId, orgName: share.orgName };
  return { name: 'not-shared' };
}

function useStoredShare(sessionId: string): StoredShare {
  const [share, setShare] = useState<StoredShare>({ name: 'loading' });
  useEffect(() => {
    let current = true;
    Browser.storage.local
      .get(LocalDataKey.sharedSessions)
      .then((data) => {
        if (current)
          setShare(
            storedShareFrom(
              (data as LocalData)[LocalDataKey.sharedSessions],
              sessionId,
            ),
          );
      })
      .catch(() => {
        if (current) setShare({ name: 'unavailable' });
      });
    const onChanged = (
      changes: Record<string, Browser.Storage.StorageChange>,
    ) => {
      const change = changes[LocalDataKey.sharedSessions];
      if (!change) return;
      const next = storedShareFrom(
        change.newValue as SharedSessions | undefined,
        sessionId,
      );
      // An uploaded recording's local copy is deleted, and its entry with it.
      // A page still showing it keeps the link to the one in rrweb.
      setShare((share) => (share.name === 'shared' ? share : next));
    };
    Browser.storage.local.onChanged.addListener(onChanged);
    return () => {
      current = false;
      Browser.storage.local.onChanged.removeListener(onChanged);
    };
  }, [sessionId]);
  return share;
}

/** The background's answer, if it is one this version can read. */
function shareResultFrom(value: unknown): ShareResult {
  if (typeof value === 'object' && value !== null) {
    const { name, recordingId, errorMessage } = value as Record<
      string,
      unknown
    >;
    if (name === 'shared' && typeof recordingId === 'string' && recordingId)
      return { name, recordingId };
    if (name === 'share-failed' && typeof errorMessage === 'string')
      return { name, errorMessage };
  }
  return { name: 'share-failed', errorMessage: NO_ANSWER_ERROR };
}

export type ShareSessionProps = {
  /** primary where one session is shown, secondary on each row of a list. */
  look: 'primary' | 'secondary';
  sessionId: string;
  recordedAs: SessionSource;
};

const linkProps = { as: 'a', target: '_blank', rel: 'noreferrer' } as const;

/**
 * "Share" for one offline session: uploads it to the connected
 * organization after the person confirms a dialog that says what the
 * recording may show. Once shared it opens the cloud copy instead.
 */
export function ShareSession(props: ShareSessionProps) {
  // Keyed: the player page can be reused for another session, and nothing about
  // one session's attempt, or its late answer, may reach the next.
  return <ShareOneSession key={props.sessionId} {...props} />;
}

function ShareOneSession({ look, sessionId, recordedAs }: ShareSessionProps) {
  const connection = useConnection();
  const stored = useStoredShare(sessionId);
  const [attempt, setAttempt] = useState<Attempt>({ name: 'not-shared' });
  const cancelRef = useRef<HTMLButtonElement>(null);

  if (connection.name === 'loading' || stored.name === 'loading') return null;
  if (stored.name === 'unavailable')
    return (
      <Text fontSize="12px" color="page.danger" role="alert">
        Could not check whether this is shared. Reload the page.
      </Text>
    );
  const shared =
    stored.name === 'shared'
      ? stored
      : attempt.name === 'shared'
      ? attempt
      : null;
  if (shared)
    return (
      <Button
        {...linkProps}
        href={dashboardRecordingUrl(shared.recordingId)}
        variant={look}
        size="sm"
      >
        Open in rrweb
      </Button>
    );
  if (connection.name === 'not-connected')
    return (
      // The dashboard connects an organization; this page follows along.
      <Button {...linkProps} href={connectUrl()} variant={look} size="sm">
        Connect to share
      </Button>
    );
  const org = connection.account;
  if (stored.name === 'pending' && stored.orgId !== org.orgId)
    return (
      <Button {...linkProps} href={connectUrl()} variant={look} size="sm">
        Connect {stored.orgName} to finish sharing
      </Button>
    );

  const confirmed = attempt.name === 'confirming' ? attempt.account : org;

  const upload = async () => {
    setAttempt({ name: 'uploading' });
    let result: ShareResult;
    try {
      result = shareResultFrom(
        await channel.request(ServiceName.ShareSession, {
          sessionId,
          orgId: confirmed.orgId,
        }),
      );
    } catch (error) {
      result = {
        name: 'share-failed',
        errorMessage: error instanceof Error ? error.message : NO_ANSWER_ERROR,
      };
    }
    setAttempt(result);
  };

  return (
    <Flex direction="column" align="flex-end" gap="4px">
      <Button
        variant={look}
        size="sm"
        leftIcon={<FiShare2 />}
        isLoading={attempt.name === 'uploading'}
        loadingText="Uploading"
        onClick={() => setAttempt({ name: 'confirming', account: org })}
      >
        Share
      </Button>
      {stored.name === 'pending' &&
        (attempt.name === 'not-shared' || attempt.name === 'confirming') && (
          <Text fontSize="12px" color="page.muted">
            Not fully uploaded to {stored.orgName}
          </Text>
        )}
      {attempt.name === 'share-failed' && (
        <Text fontSize="12px" color="page.danger" role="alert">
          {attempt.errorMessage}
        </Text>
      )}
      <AlertDialog
        isOpen={attempt.name === 'confirming'}
        leastDestructiveRef={cancelRef}
        onClose={() => setAttempt({ name: 'not-shared' })}
        isCentered
      >
        <AlertDialogOverlay>
          <AlertDialogContent mx="16px">
            <AlertDialogHeader fontSize="18px" fontWeight={600}>
              {stored.name === 'pending'
                ? `Finish uploading this recording to ${stored.orgName}?`
                : 'Share this recording?'}
            </AlertDialogHeader>
            <AlertDialogBody fontSize="14px">
              {stored.name === 'pending'
                ? `This finishes the earlier upload to ${stored.orgName} in rrweb. Part of the recording may already be there.`
                : `This uploads the recording to ${confirmed.orgName} in rrweb.`}{' '}
              {recordedAs === 'cloud'
                ? 'Typed form input was masked when this was recorded.'
                : recordedAs === 'unknown'
                ? // Version 2.4.2 followed the person to other tabs.
                  'This recording was imported or made with an older version. It may show other tabs you had open and what you typed in them. Watch it before you share it.'
                : "Offline recordings don't mask form fields, so everything in the forms on every recorded page will be uploaded, including fields that were already filled in. Password fields stay masked."}
              <Text mt="12px">
                <Link href={config.privacyPolicyUrl} isExternal>
                  Read how rrweb handles your recordings in our privacy policy
                </Link>
              </Text>
            </AlertDialogBody>
            <AlertDialogFooter gap="8px">
              <Button
                ref={cancelRef}
                variant="secondary"
                onClick={() => setAttempt({ name: 'not-shared' })}
              >
                Cancel
              </Button>
              <Button variant="primary" onClick={() => void upload()}>
                Upload and share
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </Flex>
  );
}
