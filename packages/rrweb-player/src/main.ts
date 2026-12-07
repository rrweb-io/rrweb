import _Player from './Player.svelte';
import { createClassComponent } from 'svelte/legacy';
import type { Component, SvelteComponent } from 'svelte';
import type { RRwebPlayerOptions, RRwebPlayerExpose } from './types';

// Keeps the published type a Svelte component. The constructor adds the methods.
const ComponentType = class {} as unknown as new (
  options: RRwebPlayerOptions,
) => SvelteComponent<RRwebPlayerOptions['props']> & RRwebPlayerExpose;

export class Player extends ComponentType {
  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    super(options);
    let component: SvelteComponent | null = createClassComponent({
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
