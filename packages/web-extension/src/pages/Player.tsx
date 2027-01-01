/// <reference types="chrome"/>
import { useRef, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import Replayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';
import { Box, Flex, Heading, Link } from '@chakra-ui/react';
import { getEvents, getSession } from '~/utils/storage';
import type { SessionSource } from '~/types';
import { recordingKindOf } from '~/utils';
import { NO_MARKER_CLASS } from '~/utils/settings';
import { ShareAction } from './ShareAction';

export default function Player() {
  const playerElRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Replayer | null>(null);
  const { sessionId } = useParams();
  const [sessionName, setSessionName] = useState('');
  // Share waits for this: its warning depends on how the session was made.
  const [recordedAs, setRecordedAs] = useState<SessionSource | undefined>();

  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    setRecordedAs(undefined);
    setSessionName('');
    // The title and Share show as soon as the session row loads, even when
    // its events cannot be read.
    const sessionRead = getSession(sessionId).catch((err) => {
      console.error(err);
      return undefined;
    });
    void sessionRead.then((session) => {
      if (!current || !session) return;
      setSessionName(session.name);
      setRecordedAs(recordingKindOf(session));
    });
    // A recording whose session row is missing still plays, drawn with the
    // markers honoured.
    Promise.all([sessionRead, getEvents(sessionId)])
      .then(([session, events]) => {
        if (!current || !events || !playerElRef.current) return;
        if (playerRef.current) return;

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
      })
      .catch((err) => {
        console.error(err);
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

  return (
    <>
      <Link href="#/" fontSize="14px">
        All sessions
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
          title={sessionName}
        >
          {sessionName}
        </Heading>
        {sessionId && recordedAs && (
          <Box flexShrink={0}>
            <ShareAction
              look="primary"
              sessionId={sessionId}
              recordedAs={recordedAs}
            />
          </Box>
        )}
      </Flex>
      {/* The outline shows where a recording of a white page ends. */}
      <Box overflowX="auto">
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
