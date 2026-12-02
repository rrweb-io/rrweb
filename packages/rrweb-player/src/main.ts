import _Player from './Player.svelte';
import defaultModules from './advanced-features';
import type {
  PlayerModules,
  RRwebPlayerOptions,
  RRwebPlayerExpose,
} from './types';
import type { SvelteComponent } from 'svelte';

// A clean build initially sees Svelte's generic declaration for this import.
const PlayerComponent = _Player as new (options: {
  target: HTMLElement;
  props: Props & { modules: PlayerModules };
}) => SvelteComponent<RRwebPlayerOptions['props']> & RRwebPlayerExpose;

type Props = RRwebPlayerOptions['props'];

function validateModules(features: Props['features'], modules: PlayerModules) {
  if ((features?.toolbar || features?.download) && !modules.toolbar)
    throw new Error(
      "Import toolbar from 'rrweb-player/toolbar' and pass it in modules.",
    );
  if (features?.timeline?.activityGraph && !modules.activityGraph)
    throw new Error(
      "Import activityGraph from 'rrweb-player/activity-graph' and pass it in modules.",
    );
}

export class Player extends PlayerComponent {
  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    const input = options.data || options.props;
    const modules = { ...defaultModules, ...options.modules };
    validateModules(input.features, modules);
    super({ target: options.target, props: { ...input, modules } });
    const set = this.$set.bind(this);
    this.$set = (next: Partial<Props>) => {
      if ('features' in next) validateModules(next.features, modules);
      return set(next);
    };
  }
}

export default Player;

export type { ActivityOverview } from './activity-overview';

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
  ActivityLayer,
} from './features';
