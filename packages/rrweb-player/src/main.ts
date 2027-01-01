import _Player from './Player.svelte';
import { createClassComponent } from 'svelte/legacy';
import type { Component, SvelteComponentTyped } from 'svelte';
import type { RRwebPlayerExpose, RRwebPlayerOptions } from './types';

// Keeps the published type a Svelte component. The constructor adds the methods.
const ComponentType = class {} as unknown as typeof SvelteComponentTyped;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-declaration-merging */
export interface Player extends Omit<RRwebPlayerExpose, '$set'> {
  $set(
    props: Partial<RRwebPlayerOptions['props']> & { [prop: string]: any },
  ): void;
  $on(
    type: string,
    callback: ((event: any) => void) | null | undefined,
  ): () => void;
  $destroy(): void;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class Player extends ComponentType {
  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    super(options);
    let component: SvelteComponentTyped | null = createClassComponent({
      component: _Player as unknown as Component,
      target: options.target,
      props: options.data || options.props,
    });
    // Closures also work through a proxy such as Vue's reactive state.
    for (const name of [...Object.keys(component), '$set', '$on'])
      if (typeof component[name] === 'function')
        this[name] = (...args: unknown[]) =>
          (component?.[name] as (...args: unknown[]) => unknown)?.(...args);
    this.$destroy = () => {
      component?.$destroy();
      // A player kept in a variable no longer keeps its recording.
      component = null;
    };
  }
}

export default Player;

export type { annotationData } from '@rrweb/types';

export type { PlayerFeatures, JumpEvent } from './features';
