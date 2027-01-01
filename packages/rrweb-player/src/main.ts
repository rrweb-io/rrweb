import _Player from './Player.svelte';
import { createClassComponent } from 'svelte/legacy';
import type { Component, SvelteComponentTyped } from 'svelte';
import defaultModules from './advanced-features';
import type {
  PlayerModules,
  RRwebPlayerExpose,
  RRwebPlayerOptions,
} from './types';

type Props = RRwebPlayerOptions['props'];

// Keeps the published type a Svelte component. The constructor adds the methods.
const ComponentType = class {} as unknown as typeof SvelteComponentTyped;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-declaration-merging */
export interface Player extends Omit<RRwebPlayerExpose, '$set'> {
  $set(props: Partial<Props> & { [prop: string]: any }): void;
  $on(
    type: string,
    callback: ((event: any) => void) | null | undefined,
  ): () => void;
  $destroy(): void;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function validateModules(features: Props['features'], modules: PlayerModules) {
  if ((features?.toolbar || features?.download) && !modules.toolbar)
    throw new Error(
      "Import toolbar from 'rrweb-player/toolbar' and pass it in modules.",
    );
  if (features?.zoom && !modules.zoom)
    throw new Error(
      "Import zoom from 'rrweb-player/zoom' and pass it in modules.",
    );
}

export class Player extends ComponentType {
  constructor(
    options: {
      // for compatibility
      data?: Props;
    } & RRwebPlayerOptions,
  ) {
    const input = options.data || options.props;
    const modules = { ...defaultModules, ...options.modules };
    validateModules(input.features, modules);
    super(options);
    let component: SvelteComponentTyped | null = createClassComponent({
      component: _Player as unknown as Component,
      target: options.target,
      props: { ...input, modules },
    });
    // Closures also work through a proxy such as Vue's reactive state.
    for (const name of [...Object.keys(component), '$set', '$on'])
      if (typeof component[name] === 'function')
        this[name] = (...args: unknown[]) =>
          (component?.[name] as (...args: unknown[]) => unknown)?.(...args);
    this.$set = (next: Partial<Props>) => {
      if ('features' in next) validateModules(next.features, modules);
      component?.$set(next);
    };
    this.$destroy = () => {
      component?.$destroy();
      // A player kept in a variable no longer keeps its recording.
      component = null;
    };
  }
}

export default Player;

export type { annotationData } from '@rrweb/types';
export type { PlayerModules } from './types';

export type {
  PlayerFeatures,
  DownloadLink,
  PlayerControls,
  PlayerIcons,
  PlayerIconName,
  PlayerIconContext,
  JumpEvent,
} from './features';
