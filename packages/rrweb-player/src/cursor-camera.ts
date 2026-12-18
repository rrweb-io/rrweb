import type { Replayer } from '@rrweb/replay';
type Point = { x: number; y: number };

// Pointer and bounding-rect coordinates include any embedding page scale.
// A frame with no layout, such as a hidden one, has none to measure.
export function measureFrameScale(
  frame: HTMLElement,
): { kind: 'unmeasured' } | ({ kind: 'measured' } & Point) {
  const { width, height } = frame.getBoundingClientRect();
  return width && height && frame.clientWidth && frame.clientHeight
    ? {
        kind: 'measured',
        x: width / frame.clientWidth,
        y: height / frame.clientHeight,
      }
    : { kind: 'unmeasured' };
}

export function getFrameScale(frame: HTMLElement): Point {
  const scale = measureFrameScale(frame);
  return scale.kind === 'measured' ? scale : { x: 1, y: 1 };
}

type CursorReading =
  | { kind: 'unpositioned' }
  | { kind: 'invalid-position' }
  | { kind: 'awaiting-layout' }
  | { kind: 'ready'; position: Point; size: { width: number; height: number } };

// Where the replayed cursor is drawn, in the replay's own pixels.
function readCursor(cursor: HTMLElement, replay: HTMLElement): CursorReading {
  if (!cursor.style.left || !cursor.style.top) return { kind: 'unpositioned' };
  const x = Number.parseFloat(cursor.style.left);
  const y = Number.parseFloat(cursor.style.top);
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return { kind: 'invalid-position' };
  if (!replay.offsetWidth || !replay.offsetHeight)
    return { kind: 'awaiting-layout' };
  return {
    kind: 'ready',
    position: { x, y },
    size: { width: replay.offsetWidth, height: replay.offsetHeight },
  };
}

// A start event has no offset. A pause in the same task identifies a paused seek.
type Playback =
  | { kind: 'playing' }
  | { kind: 'starting'; intent: 'seek' | 'resume' }
  | { kind: 'paused'; at: number }
  // A stall at a requested offset is a seek. A stall at the clock position can resume its
  // framing.
  | { kind: 'stalled'; resume: { kind: 'seek' } | { kind: 'at'; at: number } };

export function followReplayCursor(
  frame: HTMLElement,
  replay: HTMLElement,
  replayer: Replayer,
  getPan: () => Point,
  setPan: (p: Point) => void,
  clampPan: (p: Point) => Point,
): { kind: 'no-cursor' } | { kind: 'following'; stop: () => void } {
  const found = replay.querySelector<HTMLElement>('.replayer-mouse');
  if (!found) return { kind: 'no-cursor' };
  const cursor = found;
  let target = getPan();
  let velocity: Point = { x: 0, y: 0 };
  let animation:
    | { kind: 'idle' }
    | { kind: 'scheduled'; frameId: number; lastTime: number } = {
    kind: 'idle',
  };
  // Live playback advances without a start event.
  const live = () => replayer.service.state.matches('live');
  const advancing = () =>
    playback.kind === 'playing' || playback.kind === 'starting';
  // During a targeted stall, getCurrentTime() returns the requested offset.
  const clock = () => {
    const { baselineTime, events } = replayer.service.state.context;
    return baselineTime - events[0].timestamp + replayer.timer.timeOffset;
  };
  // Reframe after a targeted stall even if the seek distance is small.
  let playback: Playback = replayer.isStalled()
    ? replayer.getCurrentTime() !== clock()
      ? { kind: 'stalled', resume: { kind: 'seek' } }
      : {
          kind: 'stalled',
          resume: { kind: 'at', at: replayer.getCurrentTime() },
        }
    : replayer.isPlaying()
    ? { kind: 'playing' }
    : { kind: 'paused', at: replayer.getCurrentTime() };
  // Read when the camera moves, so a changed preference applies at once.
  // Without matchMedia the camera animates.
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  function paint(point: Point) {
    const next = clampPan(point);
    if (next.x !== point.x) velocity.x = 0;
    if (next.y !== point.y) velocity.y = 0;
    setPan(next);
  }

  function animate(time: number) {
    const lastTime = animation.kind === 'scheduled' ? animation.lastTime : time;
    animation = { kind: 'idle' };
    const seconds = Math.max(0, Math.min(time - lastTime, 64)) / 1000;
    const previous = getPan();
    const distance = Math.hypot(target.x - previous.x, target.y - previous.y);
    if (distance < 0.25 && Math.hypot(velocity.x, velocity.y) < 2) {
      velocity = { x: 0, y: 0 };
      paint(target);
      return;
    }
    // Carry velocity between camera targets to keep acceleration continuous.
    const frequency = 8;
    const decay = Math.exp(-frequency * seconds);
    const next = { ...previous };
    for (const axis of ['x', 'y'] as const) {
      const offset = previous[axis] - target[axis];
      const impulse = velocity[axis] + frequency * offset;
      next[axis] = target[axis] + (offset + impulse * seconds) * decay;
      velocity[axis] = (velocity[axis] - frequency * impulse * seconds) * decay;
      // Velocity from the previous goal can carry the camera past a new one.
      if ((previous[axis] - target[axis]) * (next[axis] - target[axis]) <= 0) {
        next[axis] = target[axis];
        velocity[axis] = 0;
      }
    }
    paint(next);
    animation = {
      kind: 'scheduled',
      frameId: requestAnimationFrame(animate),
      lastTime: time,
    };
  }

  function follow(snap = false) {
    const reading = readCursor(cursor, replay);
    if (reading.kind !== 'ready') return;
    const { position, size } = reading;
    const bounds = replay.getBoundingClientRect();
    const scale = getFrameScale(frame);
    const width = bounds.width / scale.x;
    const height = bounds.height / scale.y;
    const centered = {
      x: (size.width / 2 - position.x) * (width / size.width),
      y: (size.height / 2 - position.y) * (height / size.height),
    };
    // Let the cursor roam within the central half. Once it leaves, center
    // only that axis to give it room before the next camera movement.
    const marginX = frame.clientWidth * 0.25;
    const marginY = frame.clientHeight * 0.25;
    target = clampPan({
      x: Math.abs(centered.x - target.x) > marginX ? centered.x : target.x,
      y: Math.abs(centered.y - target.y) > marginY ? centered.y : target.y,
    });
    if (snap || motionQuery?.matches) {
      stopAnimation();
      paint(target);
    } else if (animation.kind === 'idle') {
      animation = {
        kind: 'scheduled',
        frameId: requestAnimationFrame(animate),
        lastTime: performance.now(),
      };
    }
  }
  function stopAnimation() {
    if (animation.kind === 'scheduled') cancelAnimationFrame(animation.frameId);
    animation = { kind: 'idle' };
    velocity = { x: 0, y: 0 };
  }
  function reframe() {
    stopAnimation();
    target = getPan();
    follow(true);
  }
  function pause() {
    const seeking = playback.kind === 'starting';
    playback = { kind: 'paused', at: replayer.getCurrentTime() };
    stopAnimation();
    // pause(offset) casts the destination and emits start before it pauses.
    if (seeking) reframe();
  }
  // Preserve the camera framing when a stall interrupts the playback clock.
  function hold() {
    const at = replayer.getCurrentTime();
    if (at !== clock())
      playback = { kind: 'stalled', resume: { kind: 'seek' } };
    else if (advancing())
      playback = { kind: 'stalled', resume: { kind: 'at', at } };
    else if (playback.kind === 'paused')
      playback = { kind: 'stalled', resume: { kind: 'at', at: playback.at } };
    stopAnimation();
  }
  // The resumed offset distinguishes an ordinary resume from a seek while paused.
  function intentOf(state: Playback): 'seek' | 'resume' {
    if (state.kind === 'playing' || state.kind === 'starting') return 'seek';
    const resume =
      state.kind === 'paused'
        ? { kind: 'at' as const, at: state.at }
        : state.resume;
    return resume.kind === 'seek' ||
      Math.abs(replayer.getCurrentTime() - resume.at) > 1
      ? 'seek'
      : 'resume';
  }
  function start() {
    // Start follows synchronous casts for both play(offset) and pause(offset).
    const starting: Playback = { kind: 'starting', intent: intentOf(playback) };
    playback = starting;
    // Wait one task so a synchronous pause can identify a paused seek.
    queueMicrotask(() => {
      if (playback === starting) playback = { kind: 'playing' };
    });
    if (starting.intent === 'seek') {
      stopAnimation();
      target = getPan();
    }
    follow(starting.intent === 'seek');
  }
  follow(!advancing() && !live());
  replayer.on('start', start);
  replayer.on('pause', pause);
  replayer.on('finish', pause);
  replayer.on('stall-start', hold);
  // Observe the rendered cursor, including seek and iframe-adjusted positions.
  const observer = new MutationObserver(() => {
    if (advancing() || live()) follow();
  });
  observer.observe(cursor, { attributes: true, attributeFilter: ['style'] });
  const resize =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : // eslint-disable-next-line compat/compat -- guarded by the typeof check above.
        new ResizeObserver(() => follow(!advancing() && !live()));
  resize?.observe(frame);
  resize?.observe(replay);
  return {
    kind: 'following',
    stop: () => {
      observer.disconnect();
      resize?.disconnect();
      replayer.off('start', start);
      replayer.off('pause', pause);
      replayer.off('finish', pause);
      replayer.off('stall-start', hold);
      stopAnimation();
    },
  };
}

export function createZoomCamera(
  frame: HTMLElement,
  replay: HTMLElement,
  replayer: Replayer,
) {
  let pan = { x: 0, y: 0 };
  let zoom = 1;
  let stopFollowing: (() => void) | undefined;

  function clamp(point: Point) {
    if (zoom <= 1) return { x: 0, y: 0 };
    const { width, height } = replay.getBoundingClientRect();
    if (!width || !height) return point;
    const scale = getFrameScale(frame);
    const x = Math.max(0, (width / scale.x - frame.clientWidth) / 2);
    const y = Math.max(0, (height / scale.y - frame.clientHeight) / 2);
    return {
      x: Math.max(-x, Math.min(x, point.x)),
      y: Math.max(-y, Math.min(y, point.y)),
    };
  }

  function paint(point: Point) {
    pan = point;
    if (zoom <= 1) replay.style.removeProperty('translate');
    else replay.style.setProperty('translate', `${pan.x}px ${pan.y}px`);
  }

  function move(x: number, y: number) {
    paint(clamp({ x: pan.x + x, y: pan.y + y }));
  }

  return {
    setZoom(value: number) {
      zoom = value;
      if (zoom <= 1) replay.style.removeProperty('scale');
      else replay.style.setProperty('scale', String(zoom));
      paint(clamp(pan));
    },
    follow(value: number, followCursor: boolean, holdingPointer: boolean) {
      stopFollowing?.();
      stopFollowing = undefined;
      if (value <= 1 || !followCursor || holdingPointer) return;
      const result = followReplayCursor(
        frame,
        replay,
        replayer,
        () => pan,
        paint,
        clamp,
      );
      if (result.kind === 'following') stopFollowing = result.stop;
    },
    drag(x: number, y: number) {
      const scale = getFrameScale(frame);
      move(x / scale.x, y / scale.y);
    },
    move,
    resize() {
      paint(clamp(pan));
    },
    destroy() {
      stopFollowing?.();
      replay.style.removeProperty('scale');
      replay.style.removeProperty('translate');
    },
  };
}
