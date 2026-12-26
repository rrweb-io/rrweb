import {
  type actionWithDelay,
  type eventWithTime,
  EventType,
  IncrementalSource,
} from '@rrweb/types';

export class Timer {
  public timeOffset = 0;
  public speed: number;

  // Only the suffix starting at head contains pending actions.
  private actions: (actionWithDelay | undefined)[];
  private head = 0;
  private raf: number | true | null = null;
  private lastTimestamp: number;
  private onExhausted?: () => void;

  constructor(
    actions: actionWithDelay[] = [],
    config: {
      speed: number;
      onExhausted?: () => void;
    },
  ) {
    this.actions = actions;
    this.speed = config.speed;
    this.onExhausted = config.onExhausted;
  }

  private pendingAction(index: number): actionWithDelay {
    // Only slots before head are cleared.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return this.actions[index]!;
  }

  /**
   * Add an action, possibly after the timer starts.
   */
  public addAction(action: actionWithDelay) {
    const rafWasActive = this.raf === true;
    if (
      !this.actions.length ||
      this.pendingAction(this.actions.length - 1).delay <= action.delay
    ) {
      // 'fast track'
      this.actions.push(action);
    } else {
      // binary search - events can arrive out of order in a realtime context
      const index = this.findActionIndex(action);
      this.actions.splice(index, 0, action);
    }
    if (rafWasActive) {
      this.raf = requestAnimationFrame(this.rafCheck.bind(this));
    }
  }

  public start() {
    this.timeOffset = 0;
    this.lastTimestamp = performance.now();
    this.raf = requestAnimationFrame(this.rafCheck.bind(this));
  }

  public updateLiveTime() {
    if (this.raf === true) {
      // in live mode awaiting new events
      // we don't run requestAnimationFrame
      this.rafCheck(); // updates timeOffset
    }
  }

  private rafCheck() {
    const time = performance.now();
    this.timeOffset += (time - this.lastTimestamp) * this.speed;
    this.lastTimestamp = time;
    while (this.head < this.actions.length) {
      const action = this.pendingAction(this.head);

      if (this.timeOffset >= action.delay) {
        // Release the callback and restore the queue invariants before
        // doAction can add more work or clear the timer.
        this.actions[this.head++] = undefined;
        if (this.head === this.actions.length) {
          this.actions.length = 0;
          this.head = 0;
        } else if (this.head >= 1024 && this.head * 2 >= this.actions.length) {
          // Move at most as many actions as we've consumed since compaction.
          this.actions.copyWithin(0, this.head);
          this.actions.length -= this.head;
          this.head = 0;
        }
        action.doAction();
      } else {
        break;
      }
    }
    if (this.raf === null) {
      // if an action itself cleared the timer
      return;
    }
    if (this.actions.length > 0) {
      this.raf = requestAnimationFrame(this.rafCheck.bind(this));
    } else {
      if (this.onExhausted) {
        this.onExhausted();
      }
      this.raf = true; // was active
    }
  }

  public clear() {
    if (this.raf) {
      if (this.raf !== true) {
        cancelAnimationFrame(this.raf);
      }
      this.raf = null;
    }
    this.actions.length = 0;
    this.head = 0;
  }

  public setSpeed(speed: number) {
    this.speed = speed;
  }

  public isActive() {
    return this.raf !== null;
  }

  public hasUpcomingActions() {
    return this.actions.length > 0;
  }

  private findActionIndex(action: actionWithDelay): number {
    let start = this.head;
    let end = this.actions.length - 1;
    while (start <= end) {
      const mid = Math.floor((start + end) / 2);
      const delay = this.pendingAction(mid).delay;
      if (delay < action.delay) {
        start = mid + 1;
      } else if (delay > action.delay) {
        end = mid - 1;
      } else {
        // already an action with same delay (timestamp)
        // the plus one will splice the new one after the existing one
        return mid + 1;
      }
    }
    return start;
  }
}

// TODO: add speed to mouse move timestamp calculation
export function addDelay(event: eventWithTime, baselineTime: number): number {
  // Mouse move events was recorded in a throttle function,
  // so we need to find the real timestamp by traverse the time offsets.
  if (
    event.type === EventType.IncrementalSnapshot &&
    event.data.source === IncrementalSource.MouseMove &&
    event.data.positions &&
    event.data.positions.length
  ) {
    const firstOffset = event.data.positions[0].timeOffset;
    // timeOffset is a negative offset to event.timestamp
    const firstTimestamp = event.timestamp + firstOffset;
    event.delay = firstTimestamp - baselineTime;
    return firstTimestamp - baselineTime;
  }

  event.delay = event.timestamp - baselineTime;
  return event.delay;
}
