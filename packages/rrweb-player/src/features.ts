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

export type JumpSettings = {
  // The API jumps whether or not the buttons show.
  buttons: 'off' | 'on';
  keyboard: 'off' | 'player' | 'page';
  seconds: number;
};

export function jumpSettings(jump: PlayerFeatures['jump']): JumpSettings {
  return {
    buttons: jump ? 'on' : 'off',
    keyboard:
      jump?.keyboard === 'player' || jump?.keyboard === 'page'
        ? jump.keyboard
        : 'off',
    seconds: jumpSeconds(jump?.seconds),
  };
}

function jumpSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 10;
}
