import { useEffect, useState } from 'react';
import { Stat, StatNumber } from '@chakra-ui/react';
import type { RunningStatus } from '~/types';
import { formatTime } from '~/utils';

/** The time recorded so far; while paused, the time until the pause. */
export function Timer({ status }: { status: RunningStatus }) {
  const [, setTick] = useState(0);
  const recording = status.state === 'recording';
  useEffect(() => {
    if (!recording) return;
    const interval = setInterval(() => setTick((tick) => tick + 1), 100);
    return () => clearInterval(interval);
  }, [recording]);
  const until = status.state === 'paused' ? status.pausedTimestamp : Date.now();
  return (
    <Stat textAlign="center" flex="none">
      <StatNumber fontSize="3xl">
        {formatTime(until - status.startTimestamp)}
      </StatNumber>
    </Stat>
  );
}
