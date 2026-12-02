import _Player from './Player.svelte';
import { asClassComponent } from 'svelte/legacy';
import type { Component, SvelteComponent } from 'svelte';
import type { RRwebPlayerExpose, RRwebPlayerOptions } from './types';

type Props = RRwebPlayerOptions['props'];

type PlayerInstance = SvelteComponent<Props, Record<string, CustomEvent>> &
  Omit<RRwebPlayerExpose, '$set'>;

// Keep Player on the prototype chain when Svelte mounts the component.
const PlayerComponent: new (options: RRwebPlayerOptions) => PlayerInstance =
  asClassComponent(_Player as unknown as Component<Props>);

export class Player extends PlayerComponent {
  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    super({
      target: options.target,
      props: options.data || options.props,
    });
  }
}

export default Player;

export type { annotationData } from '@rrweb/types';
