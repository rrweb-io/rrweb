<script context="module" lang="ts">
  let nextToolbar = 0;
</script>

<script lang="ts">
  const switchId = `rrweb-switch-${++nextToolbar}`;
  import { createEventDispatcher, flushSync, tick } from 'svelte';
  import type { Action } from 'svelte/action';
  import TimePill from './TimePill.svelte';
  import ToolbarSwitch from './ToolbarSwitch.svelte';
  import ControlIcon from './ControlIcon.svelte';
  import ControlPopover from './ControlPopover.svelte';
  import type {
    DownloadSettings,
    PlayerControls,
    PlayerIcons,
  } from '../features';
  import type { Panel, PanelState } from './control-panel';
  import { formatTime } from '../utils';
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
  /** The speed the host set. Any other speed marks the speed button. */
  export let defaultSpeed = 1;
  export let speedOption: number[];
  export let annotations: boolean;
  export let skipInactive: boolean;
  export let hasAnnotations: boolean;
  export let startedAt: number;
  export let recordingTimeZone: string | undefined = undefined;
  const dispatch = createEventDispatcher();
  let panel: PanelState = { kind: 'closed' };
  let toolbarElement: HTMLDivElement;
  let moreTrigger: HTMLButtonElement | undefined;
  // When the controls no longer fit, these fold into one menu. Play, jumps,
  // time and fullscreen stay in the row, and the replay switches move onto
  // the menu itself.
  const overflowPanels = [
    { icon: 'speed', label: 'Playback speed' },
    { icon: 'download', label: 'Download' },
  ] as const;
  let collapsed = false;
  $: overflowTrigger = collapsed ? moreTrigger : undefined;
  $: timeDigits = formatTime(Math.max(0, currentTime)).length;

  // Measure the inline layout even while the menu is in use, without
  // unmounting a control or its popover during the measurement.
  const measureToolbar: Action<HTMLDivElement, unknown> = (toolbar) => {
    const view = toolbar.ownerDocument.defaultView;
    if (!view) return;
    let pending: number | undefined;
    function measure() {
      pending = undefined;
      if (!toolbar.clientWidth) return;
      toolbar.classList.add('measuring');
      const overflows = toolbar.scrollWidth > toolbar.clientWidth;
      toolbar.classList.remove('measuring');
      resizeToolbar(overflows);
    }
    const schedule = () => {
      if (pending === undefined) pending = view.requestAnimationFrame(measure);
    };
    schedule();
    let resize: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      // eslint-disable-next-line compat/compat -- ResizeObserver is optional.
      resize = new ResizeObserver(schedule);
      resize.observe(toolbar);
    }
    return {
      update: schedule,
      destroy() {
        resize?.disconnect();
        if (pending !== undefined) view.cancelAnimationFrame(pending);
      },
    };
  };

  function resizeToolbar(next: boolean) {
    if (collapsed === next) return;
    // Capture focus while the controls from the old layout are still mounted.
    const toolbar = toolbarElement;
    const root = toolbar?.getRootNode() as Document | ShadowRoot | undefined;
    const focused = root?.activeElement;
    let handoff: string | undefined;
    if (focused && toolbar.contains(focused)) {
      const current = focused
        .closest('[data-rr-panel]')
        ?.getAttribute('data-rr-panel');
      if (
        next &&
        (current === 'settings' ||
          (focused.matches('button[data-rr-panel]') &&
            overflowItems.some(({ icon }) => icon === current)))
      ) {
        handoff = 'more';
      } else if (!next && current === 'more') {
        handoff =
          focused.getAttribute('data-rr-overflow-panel') ??
          (showReplaySwitches ? 'settings' : overflowItems[0]?.icon);
      } else if (!next && current && focused.matches('.rr-control-panel__back')) {
        panel = { kind: 'closed' };
        handoff = current;
      }
    }
    collapsed = next;
    if (handoff)
      void tick().then(() => {
        if (collapsed !== next) return;
        const active = root?.activeElement;
        if (!active || active === focused || active === toolbar.ownerDocument.body)
          toolbar
            .querySelector<HTMLButtonElement>(`button[data-rr-panel="${handoff}"]`)
            ?.focus({ preventScroll: true });
      });
  }

  function openFromMore(icon: Panel) {
    flushSync(() => (panel = { kind: 'pinned', panel: icon }));
    toolbarElement
      .querySelector<HTMLElement>(`.rr-control-panel[data-rr-panel="${icon}"]`)
      ?.focus({ preventScroll: true });
  }
  $: downloadJson = download.kind === 'enabled' && download.json.kind === 'on';
  $: downloadLinks = download.kind === 'enabled' ? download.links : [];
  export let visible = true;
  $: showReplaySwitches = controls.settings !== false;
  $: show = {
    play: controls.play !== false,
    jump: jumpButtons === 'on' && controls.jump !== false,
    time: controls.time !== false,
    speed: controls.speed !== false,
    settings: showReplaySwitches,
    download: controls.download !== false && (downloadJson || downloadLinks.length > 0),
    fullscreen: controls.fullscreen !== false,
  };
  $: overflowItems = overflowPanels.filter(({ icon }) => show[icon]);
  // Settings away from their defaults, so the toolbar can point them out.
  $: changed = {
    // A speed that rounds to the default still shows in full, so the two
    // never read the same.
    speed:
      speed === defaultSpeed
        ? undefined
        : speedText(speed) === speedText(defaultSpeed)
          ? `${speed}×`
          : speedText(speed),
  } as Partial<Record<Panel, string>>;
  $: changedInMore = overflowItems
    .filter(({ icon }) => changed[icon])
    .map(({ icon, label }) => `${label} ${changed[icon]}`)
    .join(', ');
  $: showMore = collapsed && (showReplaySwitches || overflowItems.length > 0);
  $: visible = showMore || Object.values(show).some(Boolean);
  $: if (
    panel.kind !== 'closed' &&
    (!(panel.panel === 'more' ? showMore : show[panel.panel]) ||
      (panel.panel === 'settings' && collapsed))
  )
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
  // Speeds read as 0.25×, 1× and 1.5×, to two decimals at most.
  const speedText = (value: number) => `${Number(value.toFixed(2))}×`;
  // The slider runs on a log scale, so each doubling of speed gets the same
  // length and slow speeds keep room beside fast ones. A position that rounds
  // to a preset lands on it exactly, so 0.125× stays 0.125×.
  function fromSlider(position: number) {
    const raw = 2 ** position;
    const nearest = speedOption.reduce((best, value) =>
      Math.abs(value - raw) < Math.abs(best - raw) ? value : best,
    );
    return Math.abs(nearest - raw) < 0.005 ? nearest : Number(raw.toFixed(2));
  }
  // The slider's own keys move it. Inside a closed shadow root, page
  // shortcuts cannot see that the key came from a slider, so stop it here.
  function keepSliderKeys(event: KeyboardEvent) {
    if (/^(Arrow|Home$|End$|Page)/.test(event.key)) event.stopPropagation();
  }
  const jumpLabel = (direction: 'Back' | 'Forward', value: number) =>
    `${direction} ${value} ${value === 1 ? 'second' : 'seconds'}`;
</script>

{#snippet replaySwitches()}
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
{/snippet}

{#if visible}
<div
  class="rr-toolbar"
  class:collapsed
  bind:this={toolbarElement}
  use:measureToolbar={{ show, timeDigits, totalTime }}
  role="group"
  aria-label="Replay controls"
>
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
  {#if showMore}
    <ControlPopover
      {icons}
      label="More replay controls"
      changed={changedInMore || undefined}
      icon="more"
      {container}
      bind:trigger={moreTrigger}
      bind:active={panel}
    >
      <svg slot="trigger" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h16" />
      </svg>
      {#if overflowItems.length}
        <ul class="rr-more-controls">
          {#each overflowItems as { icon, label } (icon)}
            <li>
              <button
                type="button"
                aria-haspopup="dialog"
                data-rr-overflow-panel={icon}
                on:mousedown|preventDefault
                on:click={() => openFromMore(icon)}
              >
                <ControlIcon {icons} name={icon} />
                {label}
                {#if changed[icon]}<span class="rr-more-value">{changed[icon]}</span>{/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if showReplaySwitches}
        <div class="rr-more-switches">
          {@render replaySwitches()}
        </div>
      {/if}
    </ControlPopover>
  {/if}
  {#if show.speed}
  <ControlPopover
    {icons}
    label="Playback speed"
    icon="speed"
    changed={changed.speed}
    {container}
    {overflowTrigger}
    bind:active={panel}
  >
    <p class="rr-control-value" aria-live="polite">{speedText(speed)}</p>
    <div class="rr-control-range">
      <button
        type="button"
        aria-label="Decrease playback speed"
        disabled={speed <= minSpeed}
        on:click={() => changeSpeed(speed - 0.25)}>−</button
      >
      <input
        type="range"
        min={Math.log2(minSpeed)}
        max={Math.log2(maxSpeed)}
        step="any"
        value={Math.log2(speed)}
        aria-label="Playback speed"
        aria-valuetext={`${Number(speed.toFixed(2))} times`}
        on:input={(event) => changeSpeed(fromSlider(Number(event.currentTarget.value)))}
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
              >{speedText(value)}</span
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
    {overflowTrigger}
    bind:active={panel}
  >
    <div class="rr-replay-settings">
      {@render replaySwitches()}
    </div>
  </ControlPopover>
  {/if}
  {#if show.download}
  <ControlPopover
    {icons}
    label="Download"
    icon="download"
    {container}
    {overflowTrigger}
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
  .rr-toolbar.collapsed:not(:global(.measuring)) {
    gap: 0;
    padding-inline: 8px;
  }
  .rr-toolbar.collapsed:not(:global(.measuring)) :global(.rr-time-pill) {
    display: block;
    min-width: 0;
    flex-shrink: 1;
    padding: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rr-toolbar:not(:global(.measuring)) :global(button[data-rr-overflowed]) {
    display: none;
  }
  .rr-toolbar:global(.measuring) :global(button[data-rr-overflowed]) {
    visibility: hidden;
  }
  .rr-toolbar:global(.measuring) :global(button[data-rr-panel='more']) {
    position: absolute;
    inset-inline-start: 0;
  }
  .rr-more-controls {
    list-style: none;
    padding: 0;
    margin: -4px;
  }
  /* A setting away from its default takes the accent and a dot, so it shows
     without relying on color. The dot is a border, which forced colors keep. */
  .rr-toolbar :global(.rr-toolbar__control[data-rr-changed]) {
    position: relative;
    color: var(--rr-accent);
  }
  .rr-toolbar :global(.rr-toolbar__control[data-rr-changed])::after {
    content: '';
    position: absolute;
    top: 4px;
    right: 4px;
    border: 3px solid;
    border-radius: 50%;
  }
  .rr-more-value {
    margin-inline-start: auto;
    color: var(--rr-accent);
    font-variant-numeric: tabular-nums;
  }
  .rr-more-controls button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 8px;
    border-radius: 6px;
    text-align: left;
  }
  .rr-more-controls + .rr-more-switches {
    margin-top: 8px;
    border-top: 1px solid var(--rr-line);
  }
  .rr-more-switches :global(.rr-setting) {
    min-height: 34px;
    padding-inline: 4px;
  }
  .rr-more-controls :global(svg) {
    flex: none;
  }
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
  /* One row of equal columns, however many presets the host passes. */
  .rr-speed-presets {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: 6px;
    margin-top: 8px;
    text-align: center;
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
  .rr-replay-settings .rr-setting + .rr-setting {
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
