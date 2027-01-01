/// <reference types="chrome"/>
import { useRef, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import Replayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';
import { Box, Flex, Heading, Link, Text } from '@chakra-ui/react';
import { getEvents, getSession } from '~/utils/storage';
import type { Session } from '~/types';
import { recordingKindOf, sessionTitle } from '~/utils';
import { NO_MARKER_CLASS } from '~/utils/settings';
import { ShareAction } from './ShareAction';

/** The session's stored details. missing: none stored, or unreadable. */
type Details =
  | { name: 'loading' }
  | { name: 'missing' }
  | { name: 'loaded'; session: Session };

/**
 * missing: no events are stored, as after the session was deleted.
 * unplayable: the events could not be read, or the player refused them.
 */
type Playback = 'loading' | 'playing' | 'missing' | 'unplayable';

const PLAYBACK_ERRORS = {
  missing:
    'This recording is not stored in this browser. It may have been deleted or uploaded to rrweb.',
  unplayable:
    'This recording could not be played. Reload the page to try again.',
};

export default function Player() {
  const playerElRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Replayer | null>(null);
  const { sessionId } = useParams();
  const [details, setDetails] = useState<Details>({ name: 'loading' });
  const [playback, setPlayback] = useState<Playback>('loading');

  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    setDetails({ name: 'loading' });
    setPlayback('loading');
    // The title and Share show as soon as the session row loads, even when
    // its events cannot be read.
    const sessionRead = getSession(sessionId).catch((err) => {
      console.error(err);
      return undefined;
    });
    void sessionRead.then((session) => {
      if (!current) return;
      setDetails(session ? { name: 'loaded', session } : { name: 'missing' });
    });
    // A recording whose session row is missing still plays, drawn with the
    // markers honoured.
    Promise.all([sessionRead, getEvents(sessionId)])
      .then(([session, events]) => {
        if (!current || !playerElRef.current) return;
        if (!events) return setPlayback('missing');
        playerRef.current = new Replayer({
          target: playerElRef.current as HTMLElement,
          props: {
            events,
            autoPlay: true,
            // Content recorded despite a site's rr-block marker is drawn as
            // recorded, without the blocked placeholder's fill over it.
            blockClass:
              session?.siteMarkers === 'ignore' ? NO_MARKER_CLASS : 'rr-block',
          },
        });
        setPlayback('playing');
      })
      .catch((err) => {
        console.error(err);
        if (current) setPlayback('unplayable');
      });
    return () => {
      current = false;
      // eslint-disable-next-line
      playerRef.current?.pause();
      // eslint-disable-next-line
      playerRef.current?.$destroy();
      // The next session starts its own player.
      playerRef.current = null;
    };
  }, [sessionId]);

  const title =
    details.name === 'loading'
      ? ''
      : details.name === 'loaded'
      ? sessionTitle(details.session)
      : 'Untitled session';

  const failed = playback === 'missing' || playback === 'unplayable';

  return (
    <>
      <Link href="#/" fontSize="14px">
        Offline sessions
      </Link>
      <Flex
        justify="space-between"
        align="flex-start"
        gap="16px"
        mt="8px"
        mb="24px"
      >
        <Heading
          as="h1"
          fontSize="24px"
          fontWeight={600}
          minW={0}
          noOfLines={1}
          wordBreak="break-all"
          title={title}
        >
          {title}
        </Heading>
        {/* Its warning depends on how the session was made. */}
        {details.name === 'loaded' && (
          <Box flexShrink={0}>
            <ShareAction
              look="primary"
              sessionId={details.session.id}
              recordedAs={recordingKindOf(details.session)}
            />
          </Box>
        )}
      </Flex>
      {failed && (
        <Text color="page.danger" role="alert">
          {PLAYBACK_ERRORS[playback]}
        </Text>
      )}
      {/* The outline shows where a recording of a white page ends. */}
      <Box overflowX="auto" hidden={failed}>
        <Box
          ref={playerElRef}
          w="fit-content"
          border="1px solid"
          borderColor="page.rule"
        ></Box>
      </Box>
    </>
  );
}
