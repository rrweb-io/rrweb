<script lang="ts">
  import TrashIcon from './TrashIcon.svelte';
  import { replayTookFocus } from './replay-focus';
  import EditIcon from './EditIcon.svelte';
  import CheckIcon from './CheckIcon.svelte';
  import { createEventDispatcher, flushSync } from 'svelte';
  import type { Snippet } from 'svelte';
  import { isActive, markerKey, markerLabel } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker } from '../timeline-markers';

  // A marker panel's rows, with buttons that rename and remove markers.
  export let markers: readonly DisplayTimelineMarker[];
  export let mode: 'list' | 'preview';
  export let active: ActiveMarker;
  export let defaultColor: string;
  /** The panel the rows are in. */
  export let element: HTMLDivElement | undefined;
  /** The width the panel keeps while a field is open, in pixels. */
  export let minWidth = 0;
  /** A row's marker, as the panel shows it, with the keys it takes. */
  export let choice: Snippet<[DisplayTimelineMarker, string | undefined]>;
  export let removable: EditPermissions;
  /** Whether viewers can rename host markers, through onMarkerChange. */
  export let renamable: EditPermissions;
  /** A marker to open for editing, as F2 on it asks. */
  export let requestEdit: { kind: 'none' } | { kind: 'requested'; key: string } = { kind: 'none' };

  const dispatch = createEventDispatcher<{
    remove: DisplayTimelineMarker;
    edit: DisplayTimelineMarker;
    rename: { marker: DisplayTimelineMarker; text: string };
  }>();
  import { canRemove, canRename, type EditPermissions } from '../timeline-markers';
  const showsTrash = (item: DisplayTimelineMarker, on: EditPermissions, panelMode: typeof mode, count: number) =>
    canRemove(item, on) && (panelMode === 'list' || count === 1);
  const showsEdit = (item: DisplayTimelineMarker, on: EditPermissions, panelMode: typeof mode, count: number) =>
    canRename(item, on) && (panelMode === 'list' || count === 1);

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
  $: minWidth = editing.kind === 'editing' ? editing.width : 0;
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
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
    {:else}
      {@render choice(item, canRemove(item, removable) ? 'Delete' : undefined)}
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

<style>
  /* Two classes, so the room for the buttons wins over the panel's own padding
     in either stylesheet order. */
  .rr-custom-event__row.rr-custom-event__row--removable > :global(.rr-custom-event__choice) { padding-right: 34px; }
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
