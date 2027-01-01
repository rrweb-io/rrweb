import { useEffect, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import {
  Box,
  Button,
  Checkbox,
  Flex,
  Heading,
  IconButton,
  Input,
  Link,
  Text,
  useToast,
} from '@chakra-ui/react';
import { FiEdit3 } from 'react-icons/fi';
import type { eventWithTime } from 'rrweb';
import { sessionPage } from '~/config';
import {
  type Session,
  type SessionsChange,
  EventName,
  ServiceName,
} from '~/types';
import Channel from '~/utils/channel';
import { recordingKindOf, sessionTitle } from '~/utils';
import {
  getAllSessions,
  downloadSessions,
  addSession,
  updateSession,
} from '~/utils/storage';
import { Panel } from './Panel';
import { ShareAction } from './ShareAction';

const channel = new Channel();

/** How many sessions show at first, and how many "Show more" adds. */
const SHOWN_AT_ONCE = 50;

type StoredSessions =
  | { name: 'loading' }
  | { name: 'unavailable' }
  | { name: 'loaded'; sessions: Session[] };

/** The sessions stored in this browser, newest first. */
export function SessionList() {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [stored, setStored] = useState<StoredSessions>({ name: 'loading' });
  const [limit, setLimit] = useState(SHOWN_AT_ONCE);
  const [downloading, setDownloading] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const updateSessions = async () => {
    try {
      setStored({ name: 'loaded', sessions: await getAllSessions() });
    } catch (error) {
      console.error('Could not read the sessions:', error);
      // A list already on screen stays.
      setStored((now) =>
        now.name === 'loaded' ? now : { name: 'unavailable' },
      );
    }
  };

  useEffect(() => {
    void updateSessions();
    return channel.on(EventName.SessionUpdated, () => {
      void updateSessions();
    });
  }, []);

  const sessions = stored.name === 'loaded' ? stored.sessions : [];
  const shown = sessions.slice(0, limit);
  // Ids of sessions deleted elsewhere drop out.
  const selectedIds = sessions
    .map((session) => session.id)
    .filter((id) => selected.has(id));
  const allShownSelected = shown.every((session) => selected.has(session.id));

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  const rename = (session: Session, name: string) => {
    const renamed = { ...session, name };
    setStored({
      name: 'loaded',
      sessions: sessions.map((s) => (s.id === session.id ? renamed : s)),
    });
    void updateSession(renamed);
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    // Picking the same file again is a change too.
    event.target.value = '';

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const content = e.target?.result as string;
        const data = JSON.parse(content) as Partial<{
          session: Session;
          events: eventWithTime[];
        }> | null;
        if (
          typeof data?.session !== 'object' ||
          data.session === null ||
          typeof data.session.name !== 'string' ||
          !Number.isFinite(data.session.createTimestamp) ||
          !Array.isArray(data.events)
        )
          throw new Error('This file is not an rrweb session export.');
        // How a file was recorded is unknown, whatever it says.
        await addSession(
          { ...data.session, id: nanoid(), recordedAs: 'unknown' },
          data.events,
        );
        toast({
          title: 'Session imported',
          status: 'success',
          duration: 3000,
          isClosable: true,
        });
        await updateSessions();
      } catch (error) {
        console.error('Error uploading file:', error);
        toast({
          title: 'Error importing session',
          description: (error as Error).message,
          status: 'error',
          duration: 3000,
          isClosable: true,
        });
      }
    };
    reader.readAsText(file);
  };

  const downloadSelected = async () => {
    setDownloading(true);
    try {
      await downloadSessions(selectedIds);
    } finally {
      setDownloading(false);
    }
  };

  const deleteSelected = async () => {
    try {
      // The background also removes what Share kept for these sessions.
      await channel.request(ServiceName.DeleteSessions, {
        sessionIds: selectedIds,
      });
    } catch (error) {
      toast({
        title: 'Could not delete the sessions',
        description: error instanceof Error ? error.message : String(error),
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }
    setSelected(new Set());
    void updateSessions();
    const removed: SessionsChange = { name: 'removed' };
    channel.emit(EventName.SessionUpdated, removed);
  };

  return (
    <>
      <Flex justify="space-between" align="center" gap="16px" mb="24px">
        <Heading
          as="h1"
          fontSize={{ base: '24px', sm: '32px' }}
          fontWeight={600}
        >
          Offline sessions
        </Heading>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
        >
          Import session
        </Button>
        <input
          type="file"
          accept="application/json"
          ref={fileInputRef}
          style={{ display: 'none' }}
          onChange={handleFileUpload}
        />
      </Flex>
      {stored.name === 'unavailable' && (
        <Panel px="20px" py="32px" color="page.danger" role="alert">
          Your sessions could not be read. Reload the page to try again.
        </Panel>
      )}
      {stored.name === 'loaded' && sessions.length === 0 && (
        <Panel px="20px" py="32px" color="page.muted">
          No sessions yet. Offline recordings you make with the rrweb button in
          your toolbar are kept here, in this browser.
        </Panel>
      )}
      {sessions.length > 0 && (
        <Panel overflow="hidden">
          <Flex align="center" gap="8px" minH="52px" px="20px" fontSize="14px">
            <Checkbox
              isChecked={allShownSelected}
              isIndeterminate={selectedIds.length > 0 && !allShownSelected}
              onChange={() =>
                setSelected(
                  new Set(allShownSelected ? [] : shown.map((s) => s.id)),
                )
              }
              mr="auto"
            >
              <Text as="span" fontSize="14px" color="page.muted">
                {selectedIds.length > 0
                  ? `${selectedIds.length} selected`
                  : 'Select all'}
              </Text>
            </Checkbox>
            {selectedIds.length > 0 && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  isLoading={downloading}
                  loadingText="Downloading"
                  onClick={() => void downloadSelected()}
                >
                  Download
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  // A session deleted before its turn would not be saved.
                  isDisabled={downloading}
                  onClick={() => void deleteSelected()}
                >
                  Delete
                </Button>
              </>
            )}
          </Flex>
          <Box as="ul" listStyleType="none" aria-label="Offline sessions">
            {shown.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                selected={selected.has(session.id)}
                onToggle={() => toggle(session.id)}
                onRename={(name) => rename(session, name)}
              />
            ))}
          </Box>
          {sessions.length > limit && (
            <Button
              variant="secondary"
              size="sm"
              m="16px 20px"
              onClick={() => setLimit(limit + SHOWN_AT_ONCE)}
            >
              Show more
            </Button>
          )}
        </Panel>
      )}
    </>
  );
}

function SessionRow({
  session,
  selected,
  onToggle,
  onRename,
}: {
  session: Session;
  selected: boolean;
  onToggle: () => void;
  onRename: (name: string) => void;
}) {
  const [name, setName] = useState<
    { state: 'shown' } | { state: 'editing'; draft: string }
  >({ state: 'shown' });

  const shownName = sessionTitle(session);
  const save = () => {
    if (name.state !== 'editing') return;
    const draft = name.draft.trim();
    setName({ state: 'shown' });
    if (draft && draft !== session.name) onRename(draft);
  };

  return (
    <Flex
      as="li"
      role="group"
      align="center"
      gap="16px"
      minH="60px"
      px="20px"
      py="10px"
      borderTop="1px solid"
      borderColor="page.rule"
    >
      <Checkbox
        isChecked={selected}
        onChange={onToggle}
        aria-label={`Select ${shownName}`}
      />
      <Box flex="1" minW={0}>
        {name.state === 'editing' ? (
          <Input
            size="sm"
            maxW="420px"
            autoFocus
            aria-label="Session name"
            value={name.draft}
            onChange={(e) =>
              setName({ state: 'editing', draft: e.target.value })
            }
            onBlur={save}
            onKeyDown={(e) => {
              // Enter that confirms an input method's suggestion is not a save.
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') setName({ state: 'shown' });
            }}
          />
        ) : (
          <Flex align="center" gap="4px">
            <Link
              href={sessionPage(session.id)}
              fontWeight={600}
              textDecoration="none"
              _hover={{ textDecoration: 'underline' }}
              noOfLines={1}
              wordBreak="break-all"
              title={shownName}
            >
              {shownName}
            </Link>
            <IconButton
              aria-label={`Rename ${shownName}`}
              size="xs"
              variant="ghost"
              icon={<FiEdit3 />}
              // Out of the way until the row is pointed at or tabbed into.
              opacity={0}
              _groupHover={{ opacity: 1 }}
              _focusVisible={{ opacity: 1, boxShadow: 'outline' }}
              onClick={() => setName({ state: 'editing', draft: session.name })}
            />
          </Flex>
        )}
        <Text fontSize="13px" color="page.muted">
          {new Date(session.createTimestamp).toLocaleString()}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <ShareAction
          look="secondary"
          sessionId={session.id}
          recordedAs={recordingKindOf(session)}
        />
      </Box>
    </Flex>
  );
}
