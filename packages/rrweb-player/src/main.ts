import _Player from './Player.svelte';
import { createClassComponent } from 'svelte/legacy';
import type { Component } from 'svelte';
import type { RRwebPlayerOptions } from './types';

export class Player {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  [method: string]: any;
  declare $set: (props: Record<string, any>) => void;
  declare $on: (
    type: string,
    callback: ((event: any) => void) | null | undefined,
  ) => () => void;
  declare $destroy: () => void;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    const component = createClassComponent({
      component: _Player as unknown as Component,
      target: options.target,
      props: options.data || options.props,
    });
    // Bound, so they also work through a proxy such as Vue's reactive state.
    for (const name of [...Object.keys(component), '$set', '$on', '$destroy'])
      if (typeof component[name] === 'function')
        this[name] = component[name].bind(component);
  }
}

export default Player;

export type { annotationData } from '@rrweb/types';
