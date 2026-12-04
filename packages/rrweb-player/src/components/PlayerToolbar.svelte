<script context="module" lang="ts">
  let nextToolbar = 0;
</script>

<script lang="ts">
  const switchId = `rrweb-switch-${++nextToolbar}`;
  import { createEventDispatcher } from 'svelte';
  import TimePill from './TimePill.svelte';
  import ToolbarSwitch from './ToolbarSwitch.svelte';
  import ControlIcon from './ControlIcon.svelte';
  import ControlPopover from './ControlPopover.svelte';
  import IconOverride from './IconOverride.svelte';
  import type {
    DownloadSettings,
    ActivityLayer,
    PlayerControls,
    PlayerIcons,
  } from '../features';
  import type { PanelState } from './control-panel';
  export let recordingStartTime: boolean;
  export let jumpButtons: 'off' | 'on';
  export let jumpShortcuts = false;
  export let download: DownloadSettings;
  export let controls: PlayerControls = {};
  export let icons: PlayerIcons = {};
  export let seconds = 10;
  export let fullscreen = false;
  export let container: HTMLElement;
  export let playing: boolean;
  export let canJump: boolean;
  export let currentTime: number;
  export let totalTime: number;
  export let speed: number;
  export let speedOption: number[];
  export let annotations: boolean;
  export let skipInactive: boolean;
  export let hasActivity = false;
  export let activityVisible = true;
  export let layers = {
    inputs: true,
    scroll: true,
    mouse: true,
    clicks: true,
    navigation: true,
  };
  export let allowedLayers: readonly ActivityLayer[] = [
    'inputs',
    'scroll',
    'mouse',
    'clicks',
    'navigation',
  ];
  const legend = [
    ['inputs','Input events',0.65], ['scroll','Scroll',0.36],
    ['mouse','Mouse movement',0.17], ['clicks','Clicks',1],
    ['navigation','Page changes',1],
  ] as const;
  export let hasAnnotations: boolean;
  export let startedAt: number;
  export let recordingTimeZone: string | undefined = undefined;
  const dispatch = createEventDispatcher();
  let panel: PanelState = { kind: 'closed' };
  $: downloadJson = download.kind === 'enabled' && download.json.kind === 'on';
  $: downloadLinks = download.kind === 'enabled' ? download.links : [];
  export let visible = true;
  $: show = {
    play: controls.play !== false,
    jump: jumpButtons === 'on' && controls.jump !== false,
    time: controls.time !== false,
    speed: controls.speed !== false,
    settings: controls.settings !== false,
    activityGraph: controls.activityGraph !== false && hasActivity,
    download: controls.download !== false && (downloadJson || downloadLinks.length > 0),
    fullscreen: controls.fullscreen !== false,
  };
  $: visible = Object.values(show).some(Boolean);
  $: if (panel.kind !== 'closed' && !show[panel.panel])
    panel = { kind: 'closed' };
  $: minSpeed = Math.min(...speedOption);
  $: maxSpeed = Math.max(...speedOption);
  function changeAnnotations(event: Event) {
    if (event.target instanceof HTMLInputElement)
      dispatch('annotations', event.target.checked);
  }
  function changeSpeed(value: number) {
    dispatch('speed', Math.max(minSpeed, Math.min(maxSpeed, value)));
  }
  // The slider's own keys move it. Inside a closed shadow root, page
  // shortcuts cannot see that the key came from a slider, so stop it here.
  function keepSliderKeys(event: KeyboardEvent) {
    if (/^(Arrow|Home$|End$|Page)/.test(event.key)) event.stopPropagation();
  }
  const jumpLabel = (direction: 'Back' | 'Forward', value: number) =>
    `${direction} ${value} ${value === 1 ? 'second' : 'seconds'}`;
</script>

{#if visible}
<div class="rr-toolbar" role="group" aria-label="Replay controls">
  {#if show.play}
    <button
      type="button"
      class="rr-toolbar__control"
      data-rr-play
      aria-label={playing ? 'Pause' : 'Play'}
      aria-keyshortcuts="Space"
      title={playing ? 'Pause' : 'Play'}
      on:click={() => dispatch('toggle')}
      ><ControlIcon {icons} name={playing ? 'pause' : 'play'} /></button
    >
  {/if}
  {#if show.jump}
    <button
      type="button"
      class="rr-toolbar__control"
      data-rr-jump="-1"
      aria-label={jumpLabel('Back', seconds)}
      aria-keyshortcuts={jumpShortcuts ? 'ArrowLeft' : undefined}
      title={jumpLabel('Back', seconds)}
      disabled={!canJump}
      on:click={() => dispatch('jump', -1)}
      ><ControlIcon {icons} {seconds} name="jump-back" /></button
    >
    <button
      type="button"
      class="rr-toolbar__control"
      data-rr-jump="1"
      aria-label={jumpLabel('Forward', seconds)}
      aria-keyshortcuts={jumpShortcuts ? 'ArrowRight' : undefined}
      title={jumpLabel('Forward', seconds)}
      disabled={!canJump}
      on:click={() => dispatch('jump', 1)}
      ><ControlIcon {icons} {seconds} name="jump-forward" /></button
    >
  {/if}
  {#if show.time}
    <TimePill
      {container}
      {currentTime}
      {totalTime}
      {startedAt}
      {recordingTimeZone}
      showStart={recordingStartTime}
    />
  {/if}
  <div class="rr-control-spacer" />
  {#if show.speed}
  <ControlPopover
    {icons}
    label="Playback speed"
    icon="speed"
    {container}
    bind:active={panel}
  >
    <p class="rr-control-value" aria-live="polite">{speed.toFixed(2)}×</p>
    <div class="rr-control-range">
      <button
        type="button"
        aria-label="Decrease playback speed"
        disabled={speed <= minSpeed}
        on:click={() => changeSpeed(speed - 0.25)}>−</button
      >
      <input
        type="range"
        min={minSpeed}
        max={maxSpeed}
        step="any"
        value={speed}
        aria-label="Playback speed"
        aria-valuetext={`${speed.toFixed(2)} times`}
        on:input={(event) => changeSpeed(Number(event.currentTarget.value))}
        on:keydown={keepSliderKeys}
      />
      <button
        type="button"
        aria-label="Increase playback speed"
        disabled={speed >= maxSpeed}
        on:click={() => changeSpeed(speed + 0.25)}>+</button
      >
    </div>
    <div class="rr-speed-presets">
      {#each speedOption as value}
        <div>
          <button
            type="button"
            aria-label={`${value}× speed`}
            aria-pressed={speed === value}
            on:click={() => changeSpeed(value)}
            ><span class:normal={value === 1}
              >{Number.isInteger(value) ? value.toFixed(1) : value}</span
            ></button
          >{#if value === 1}<small>Normal</small>{/if}
        </div>
      {/each}
    </div>
  </ControlPopover>
  {/if}
  {#if show.settings}
  <ControlPopover
    {icons}
    label="Replay settings"
    icon="settings"
    {container}
    bind:active={panel}
  >
    {#if hasAnnotations}
      <label for={switchId + '-annotations'} class="rr-setting"
        ><span>Annotations<small>Captions and timeline notes</small></span
        ><ToolbarSwitch
          id={switchId + '-annotations'}
          label="Annotations"
          checked={annotations}
          on:change={changeAnnotations}
        /></label
      >
    {/if}
    <label for={switchId + '-skip-inactive'} class="rr-setting"
      ><span>Skip inactive</span><ToolbarSwitch
        id={switchId + '-skip-inactive'}
        label="Skip inactive"
        bind:checked={skipInactive}
      /></label
    >
  </ControlPopover>
  {/if}
  {#if show.activityGraph}
    <ControlPopover
      {icons}
      label="Timeline activity"
      icon="activityGraph"
      {container}
      bind:active={panel}
    >
      <label for={switchId + '-activity'} class="rr-setting rr-activity-toggle"
        ><span
          ><strong>Activity graph</strong><small
            >Input, scrolling, pointer movement, clicks and page changes</small
          ></span
        ><ToolbarSwitch
          id={switchId + '-activity'}
          label="Activity graph"
          bind:checked={activityVisible}
        /></label
      >
      {#if activityVisible}
        <div class="rr-layer-list">
          {#each legend.filter(([key]) => allowedLayers.includes(key)) as [key, label, opacity]}
            <label for={`${switchId}-${key}`} class="rr-layer-row">
              <span
                aria-hidden="true"
                class="rr-swatch"
                data-legend-swatch={key}
                class:click-dot={key === 'clicks' || key === 'navigation'}
              >
                {#if key === 'clicks'}
                  <IconOverride {icons} name="click">
                    <i style:background="var(--rr-text)" style:opacity />
                  </IconOverride>
                {:else if key === 'navigation'}
                  <IconOverride {icons} name="navigation">
                    <i class="ring-dot" />
                  </IconOverride>
                {:else}
                  <i style:background="var(--rr-text)" style:opacity />
                {/if}
              </span>
              <span>{label}</span>
              <ToolbarSwitch
                id={`${switchId}-${key}`}
                {label}
                bind:checked={layers[key]}
              />
            </label>
          {/each}
        </div>
      {/if}
    </ControlPopover>
  {/if}
  {#if show.download}
  <ControlPopover
    {icons}
    label="Download"
    icon="download"
    {container}
    bind:active={panel}
  >
    <ul class="rr-downloads">
      {#if downloadJson}
        <li>
          <button type="button" on:click={() => dispatch('download')}
            >rrweb events (JSON)</button
          >
        </li>
      {/if}
      {#each downloadLinks as link}
        <li>
          <a href={link.href} target="_blank" rel="noopener noreferrer"
            >{link.label}{#if link.description}<small>{link.description}</small
              >{/if}</a
          >
        </li>
      {/each}
    </ul>
  </ControlPopover>
  {/if}
  {#if show.fullscreen}
    <button
      type="button"
      class="rr-toolbar__control"
      aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      on:click={() => dispatch('fullscreen')}
      ><ControlIcon
        {icons}
        name={fullscreen ? 'exit-fullscreen' : 'enter-fullscreen'}
      /></button
    >
  {/if}
</div>

{/if}

<style>
  .rr-activity-toggle { padding-block: 8px; gap: 16px; }
  .rr-activity-toggle strong { font-weight: 500; }
  .rr-activity-toggle small { font-size: 11px; color: var(--rr-muted); }
  .rr-layer-list { padding-left: 12px; border-left: 1px solid var(--rr-line); }
  .rr-layer-row > :global(.switch) { margin-left: auto; }
  .rr-layer-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding-block: 4px;
    cursor: pointer;
  }
  .rr-swatch {
    width: 12px;
    height: 12px;
    flex: none;
    box-shadow: 0 0 0 1px var(--rr-line);
    border-radius: 3px;
  }
  .rr-swatch i { display: block; width: 100%; height: 100%; border-radius: inherit; }
  .rr-swatch.click-dot { box-shadow: none; }
  .click-dot i { width: 8px; height: 8px; margin: 2px; border-radius: 50%; }
  .click-dot i.ring-dot { box-sizing: border-box; border: 2px solid var(--rr-text); }
  /* A host icon fills the swatch, whatever size it was drawn at. */
  .rr-swatch :global(.rr-icon-override),
  .rr-swatch :global(.rr-icon-override svg) { display: block; width: 100%; height: 100%; }
  .rr-toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    box-sizing: border-box;
    padding: 4px 12px;
    /* Popovers are positioned against an ancestor outside the scrolling row. */
    overflow-x: auto;
    color: var(--rr-text);
    font: 12px/1.5 system-ui, sans-serif;
  }
  .rr-toolbar :global(button) {
    padding: 0;
    border: 0;
    color: inherit;
    font: inherit;
    background: none;
    cursor: pointer;
  }
  .rr-toolbar :global(.rr-toolbar__control) {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border-radius: 50%;
  }
  .rr-toolbar :global(button:hover),
  .rr-toolbar :global(button:active),
  .rr-toolbar :global(button.active) {
    background: var(--rr-accent-soft);
  }
  .rr-toolbar :global(button:focus-visible),
  .rr-toolbar :global(input:focus-visible) {
    outline: 2px solid var(--rr-focus);
    outline-offset: 2px;
  }
  .rr-toolbar :global(button:disabled) {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .rr-control-spacer {
    flex: 1;
    min-width: 0;
  }
  .rr-control-value {
    margin: 0 0 4px;
    text-align: center;
    font-size: 16px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .rr-control-range {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .rr-control-range button {
    min-width: 28px;
    height: 28px;
    border-radius: 999px;
    background: var(--rr-subtle);
  }
  input[type='range'] {
    min-width: 0;
    flex: 1;
    height: 32px;
    margin: 0;
    background: transparent;
    accent-color: var(--rr-accent);
    cursor: pointer;
    -webkit-appearance: none;
    appearance: none;
  }
  input[type='range']::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 999px;
    background: var(--rr-track);
  }
  input[type='range']::-moz-range-track {
    height: 4px;
    border-radius: 999px;
    background: var(--rr-track);
  }
  input[type='range']::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 14px;
    height: 14px;
    margin-top: -5px;
    border: 2px solid var(--rr-surface);
    border-radius: 50%;
    background: var(--rr-accent);
  }
  input[type='range']::-moz-range-thumb {
    width: 10px;
    height: 10px;
    border: 2px solid var(--rr-surface);
    border-radius: 50%;
    background: var(--rr-accent);
  }
  .rr-speed-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
    text-align: center;
  }
  .rr-speed-presets div {
    flex: 1;
    min-width: 40px;
  }
  .rr-speed-presets button {
    width: 100%;
    padding: 6px 0;
    background: var(--rr-subtle);
    border-radius: 999px;
    font-size: 11px;
  }
  .rr-speed-presets button[aria-pressed='true'] {
    background: var(--rr-accent-soft);
  }
  .normal {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  small {
    display: block;
    margin-top: 4px;
    color: var(--rr-muted);
    font-size: 10px;
  }
  .rr-setting {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    cursor: pointer;
  }
  .rr-downloads {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .rr-downloads button,
  .rr-downloads a {
    display: block;
    width: 100%;
    padding: 8px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }
  .rr-downloads button:hover,
  .rr-downloads a:hover {
    background: var(--rr-subtle);
  }
  .rr-downloads button:focus-visible,
  .rr-downloads a:focus-visible {
    outline: 2px solid var(--rr-focus);
    outline-offset: -2px;
  }
  .rr-setting + .rr-setting {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--rr-line);
  }
  @container (max-width: 440px) {
    .rr-toolbar {
      gap: 0;
      padding-inline: 8px;
    }
  }
</style>
