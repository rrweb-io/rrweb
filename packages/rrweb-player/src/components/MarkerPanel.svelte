<script lang="ts">
  import TrashIcon from './TrashIcon.svelte';
  import { replayTookFocus } from './replay-focus';
  import EditIcon from './EditIcon.svelte';
  import CheckIcon from './CheckIcon.svelte';
  import { createEventDispatcher, flushSync } from 'svelte';
  import { groupLabel, isActive, markerAccessibleName, markerKey, markerLabel } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker } from '../timeline-markers';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where the panel points, in percent of the timeline. */
  export let position: number;
  /** Hover previews accept the pointer so long notes can be scrolled. */
  export let presentation: 'focused-preview' | 'hovered-preview' | 'list';
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let element: HTMLDivElement | undefined = undefined;
  export let removable: EditPermissions;
  /** Whether viewers can rename host markers, through onMarkerChange. */
  export let renamable: EditPermissions;
  /** A marker to open for editing, as F2 on it asks. */
  export let requestEdit: { kind: 'none' } | { kind: 'requested'; key: string } = { kind: 'none' };
  /** How much higher it sits, above markers placed above the track, in pixels. */
  export let raised = 0;
  $: mode = presentation === 'list' ? 'list' : 'preview';
  $: interactive = presentation !== 'focused-preview';

  const dispatch = createEventDispatcher<{
    choose: DisplayTimelineMarker;
    remove: DisplayTimelineMarker;
    edit: DisplayTimelineMarker;
    rename: { marker: DisplayTimelineMarker; text: string };
  }>();
  import { canRemove, canRename, type EditPermissions } from '../timeline-markers';
  $: alignment = position < 20 ? 'left' : position > 80 ? 'right' : 'center';
  const showsTrash = (item: DisplayTimelineMarker, on: EditPermissions, panelMode: typeof mode, count: number) =>
    canRemove(item, on) && (panelMode === 'list' || count === 1);
  const showsEdit = (item: DisplayTimelineMarker, on: EditPermissions, panelMode: typeof mode, count: number) =>
    canRename(item, on) && (panelMode === 'list' || count === 1);

  // While editing, the panel keeps at least the width it had, so the
  // field never shrinks it.
  let editing:
    | { kind: 'none' }
    | { kind: 'editing'; key: string; text: string; width: number } = { kind: 'none' };
  function startEditing(item: DisplayTimelineMarker) {
    // Another marker's edit keeps its text before this one starts.
    if (editing.kind === 'editing') {
      const current = editing.key;
      const other = markers.find((marker) => markerKey(marker) === current);
      if (other) finishEditing(other, true, 'blur');
    }
    const width = element?.getBoundingClientRect().width ?? 0;
    editing = { kind: 'editing', key: markerKey(item), text: item.text, width };
    dispatch('edit', item);
  }
  $: takeRequest(requestEdit);
  function takeRequest(request: typeof requestEdit) {
    if (request.kind !== 'requested' || editing.kind === 'editing') return;
    const item = markers.find((marker) => markerKey(marker) === request.key);
    if (item) startEditing(item);
  }
  // The checkmark, Enter or leaving the field and the checkmark keeps the
  // new text, Escape the old one. An empty or unchanged text changes
  // nothing. After the checkmark, Enter or Escape, focus returns to the
  // marker's row; leaving keeps focus where it went.
  // An edit ends without a change once the marker can no longer be renamed.
  $: if (editing.kind === 'editing' && !markers.some((marker) => isEditing(marker, editing) && canRename(marker, renamable)))
    editing = { kind: 'none' };
  function finishEditing(item: DisplayTimelineMarker, keep: boolean, by: 'control' | 'blur') {
    if (editing.kind !== 'editing' || editing.key !== markerKey(item)) return;
    const text = editing.text.trim();
    const key = editing.key;
    const endEdit = () => {
      editing = { kind: 'none' };
      if (keep && text && text !== item.text && canRename(item, renamable)) dispatch('rename', { marker: item, text });
    };
    if (by === 'blur') {
      endEdit();
      return;
    }
    flushSync(endEdit);
    Array.from(element?.querySelectorAll<HTMLElement>('.rr-custom-event__choice') ?? [])
      .find((choice) => choice.dataset.markerKey === key)
      ?.focus();
  }
  const isEditing = (item: DisplayTimelineMarker, current: typeof editing) =>
    current.kind === 'editing' && current.key === markerKey(item);
  const fromReplay = replayTookFocus();
  // Focus moving between the field and its checkmark stays in the edit.
  function leaveRow(event: FocusEvent, item: DisplayTimelineMarker) {
    // The draft stays when the replay takes focus; the viewer taps back in.
    if (fromReplay(event)) return;
    const row = event.currentTarget as HTMLElement;
    if (!(event.relatedTarget instanceof Node && row.contains(event.relatedTarget)))
      finishEditing(item, true, 'blur');
  }
  function onFieldKey(event: KeyboardEvent, item: DisplayTimelineMarker) {
    // The marker layer's keys (Delete, Escape, arrows) and the player's own
    // stay out of the field and its checkmark.
    event.stopPropagation();
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      finishEditing(item, true, 'control');
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finishEditing(item, false, 'control');
    }
  }
  const focusField = (field: HTMLInputElement) => {
    field.focus();
    field.select();
  };
</script>

<!-- Keep focus in the panel on press so removing or selecting a marker cannot reopen its preview. -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex a11y-no-static-element-interactions -->
<div
  bind:this={element}
  style:min-width={editing.kind === 'editing' && editing.width > 0 ? `${editing.width}px` : undefined}
  class="rr-custom-event__timeline-marker-panel"
  class:rr-custom-event__timeline-marker-panel--interactive={interactive}
  class:left={alignment === 'left'}
  class:right={alignment === 'right'}
  style:left={`${position}%`}
  style:--rr-marker-raised={raised ? `${raised}px` : undefined}
  role={mode === 'list' ? 'dialog' : 'tooltip'}
  aria-label={groupLabel(markers)}
  tabindex={mode === 'list' ? -1 : undefined}
  on:mouseenter
  on:mousemove
  on:mouseleave
>
  {#each markers as item (markerKey(item))}
    <div
      class="rr-custom-event__row"
      class:rr-custom-event__row--current={isActive(item, active)}
      class:rr-custom-event__row--removable={showsTrash(item, removable, mode, markers.length) || showsEdit(item, renamable, mode, markers.length)}
      class:rr-custom-event__row--editing={isEditing(item, editing)}
      on:focusout={(event) => leaveRow(event, item)}
      on:keydown={(event) => isEditing(item, editing) && onFieldKey(event, item)}
    >
      {#if editing.kind === 'editing' && editing.key === markerKey(item)}
        <div class="rr-custom-event__choice">
          <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
          <strong class="rr-custom-event__title">{markerLabel(item)}</strong>
          <input
            class="rr-custom-event__field"
            aria-label={`Rename ${markerLabel(item)}: ${item.text}`}
            bind:value={editing.text}
            use:focusField
          />
        </div>
      {:else if mode === 'list'}
        <button
          type="button"
          class="rr-custom-event__choice"
          data-marker-key={markerKey(item)}
          aria-label={markerAccessibleName(item)}
          aria-current={isActive(item, active) ? 'true' : undefined}
          aria-keyshortcuts={canRemove(item, removable) ? 'Delete' : undefined}
          on:mousedown|preventDefault
          on:click={() => dispatch('choose', item)}
        >
          <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
          <strong class="rr-custom-event__title">{markerLabel(item)}</strong>
          {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
          <span class="rr-custom-event__text">{item.text}</span>
        </button>
      {:else}
        <div class="rr-custom-event__choice" aria-current={isActive(item, active) ? 'true' : undefined}>
          <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
          <strong class="rr-custom-event__title">{markerLabel(item)}</strong>
          {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
          <span class="rr-custom-event__text">{item.text}</span>
        </div>
      {/if}
      <div class="rr-custom-event__actions">
        {#if isEditing(item, editing)}
          <!-- Pressing it keeps focus in the field, so leaving never runs first. -->
          <button
            type="button"
            class="rr-custom-event__action"
            aria-label={`Confirm new text for ${markerLabel(item)}: ${item.text}`}
            on:mousedown|preventDefault
            on:click|stopPropagation={() => finishEditing(item, true, 'control')}
          ><CheckIcon size={16} /></button>
        {:else if showsEdit(item, renamable, mode, markers.length)}
          <button
            type="button"
            class="rr-custom-event__action"
            tabindex={mode === 'list' ? undefined : -1}
            aria-label={`Edit ${markerLabel(item)}: ${item.text}`}
            on:mousedown|preventDefault
            on:click={() => startEditing(item)}
          ><EditIcon size={16} /></button>
        {/if}
        {#if showsTrash(item, removable, mode, markers.length)}
          <button
            type="button"
            class="rr-custom-event__action rr-custom-event__remove"
            tabindex="-1"
            aria-label={`Remove ${markerLabel(item)}: ${item.text}`}
            on:mousedown|preventDefault
            on:click={() => dispatch('remove', item)}
          ><TrashIcon size={16} /></button>
        {/if}
      </div>
    </div>
  {/each}
</div>

<style>
  /* One panel for every marker, a fixed gap above the track, clear of the
     playhead and the ends of a range. It is as wide as its content, up to the
     player's limit. */
  .rr-custom-event__timeline-marker-panel {
    position: absolute;
    bottom: calc(100% + var(--rr-marker-panel-gap) + var(--rr-marker-raised, 0px));
    transform: translateX(-50%);
    z-index: 5;
    width: max-content;
    max-width: var(--rr-timeline-marker-panel-width, 280px);
    max-height: var(--rr-timeline-marker-panel-height, 240px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 4px;
    border-radius: 6px;
    /* A host's translucent color shows the blur behind it. */
    background: var(--rrweb-player-tooltip, #242936);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    /* A thin light scrollbar inside the dark panel, on a clear track. */
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.4) transparent;
    color: #fff;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    font: 14px/1.5 system-ui, sans-serif;
    text-align: left;
    white-space: normal;
    overflow-wrap: anywhere;
    /* A preview never takes the pointer from what is under it. */
    pointer-events: none;
  }
  .rr-custom-event__timeline-marker-panel--interactive { pointer-events: auto; }
  .rr-custom-event__timeline-marker-panel.left { transform: none; }
  .rr-custom-event__timeline-marker-panel.right { transform: translateX(-100%); }

  .rr-custom-event__row { position: relative; border-radius: 4px; }
  .rr-custom-event__row + .rr-custom-event__row { margin-top: 2px; }
  .rr-custom-event__row:hover,
  .rr-custom-event__row:focus-within { background: #343a49; }
  .rr-custom-event__row--current,
  .rr-custom-event__row--current:hover,
  .rr-custom-event__row--current:focus-within { background: #4b5366; }
  .rr-custom-event__choice {
    display: grid;
    grid-template-columns: 3px minmax(0, 1fr) auto;
    grid-template-areas: 'tick title pill' 'tick text text';
    align-items: center;
    column-gap: 8px;
    row-gap: 2px;
    width: 100%;
    box-sizing: border-box;
    border: 0;
    border-radius: 4px;
    padding: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  .rr-custom-event__row--removable > .rr-custom-event__choice { padding-right: 34px; }
  button.rr-custom-event__choice { cursor: pointer; }
  /* The stronger fill distinguishes the current marker without relying on color. */
  .rr-custom-event__choice-tick {
    grid-area: tick;
    align-self: stretch;
    border-radius: 2px;
  }
  .rr-custom-event__title {
    grid-area: title;
    min-width: 0;
    font-size: 14px;
    font-weight: 600;
    line-height: 20px;
  }
  .rr-custom-event__text {
    grid-area: text;
    min-width: 0;
    font-size: 13px;
    line-height: 18px;
    white-space: pre-wrap;
  }
  .rr-custom-event__current {
    grid-area: pill;
    padding: 2px 8px;
    border-radius: 9px;
    background: #fff;
    color: #242936;
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
  }
  /* Edit above the trash can, at the row's right edge. */
  .rr-custom-event__actions {
    position: absolute;
    top: 6px;
    right: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rr-custom-event__action {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 4px;
    padding: 0;
    background: transparent;
    color: inherit;
    opacity: 0.75;
    cursor: pointer;
  }
  .rr-custom-event__action:hover { background: rgba(255, 255, 255, 0.14); opacity: 1; }
  .rr-custom-event__choice:focus-visible,
  .rr-custom-event__action:focus-visible {
    outline: 2px solid var(--rr-focus, rgb(73, 80, 246));
    outline-offset: -2px;
  }
  /* Room for the field beside the checkmark and trash can, within the
     panel's width limit and its 4px padding. */
  .rr-custom-event__row--editing {
    min-width: min(260px, calc(var(--rr-timeline-marker-panel-width, 280px) - 8px));
  }
  .rr-custom-event__field {
    grid-area: text;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 4px;
    padding: 2px 6px;
    background: #1a1e28;
    color: inherit;
    font: inherit;
    font-size: 13px;
    line-height: 18px;
  }
  .rr-custom-event__field:focus-visible { outline: 2px solid var(--rr-focus, rgb(73, 80, 246)); outline-offset: 1px; }
</style>
