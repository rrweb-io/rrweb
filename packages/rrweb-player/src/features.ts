export type PlayerFeatures = {
  /**
   * Off unless set. Adds back and forward jump buttons to the controller.
   * `keyboard` also lets the left and right arrows jump and Space play or
   * pause: `'player'` while the player has focus, `'page'` from anywhere on
   * the page.
   */
  jump?: { seconds?: number; keyboard?: 'player' | 'page' };
};

export type JumpEvent = {
  fromMs: number;
  toMs: number;
  source: 'button' | 'keyboard' | 'api';
};

export type JumpInterval =
  | { kind: 'default'; seconds: 10 }
  | { kind: 'invalid'; seconds: 10; value: unknown }
  | { kind: 'configured'; seconds: number };

export type JumpSettings = {
  // The API jumps whether or not the buttons show.
  buttons: 'off' | 'on';
  keyboard: 'off' | 'player' | 'page';
  interval: JumpInterval;
};

export function jumpSettings(jump: PlayerFeatures['jump']): JumpSettings {
  return {
    buttons: jump ? 'on' : 'off',
    keyboard:
      jump?.keyboard === 'player' || jump?.keyboard === 'page'
        ? jump.keyboard
        : 'off',
    interval: jumpInterval(jump?.seconds),
  };
}

function jumpInterval(value: unknown): JumpInterval {
  if (value === undefined) return { kind: 'default', seconds: 10 };
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? { kind: 'configured', seconds: value }
    : { kind: 'invalid', seconds: 10, value };
}

export function jumpSeconds(jump: PlayerFeatures['jump']) {
  return jumpInterval(jump?.seconds).seconds;
}
