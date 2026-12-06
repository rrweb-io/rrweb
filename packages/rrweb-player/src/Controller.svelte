<script context="module" lang="ts">
  const players = new Map<HTMLElement, { takesPageKeys: () => boolean }>();

  type KeyRoute = {
    // Closed roots hide the innermost player from outer listeners. The first root to find
    // a player claims the key.
    owner: { kind: 'unclaimed' } | { kind: 'player'; element: HTMLElement };
    // A closed root hides its focused widget from the window listener.
    widget: 'not-seen' | 'seen';
    // Track which controllers saw the key inside a closed root before its path was
    // retargeted.
    visitedRoots: Set<object>;
  };
  const routes = new WeakMap<Event, KeyRoute>();

  function routeOf(event: Event): KeyRoute {
    let route = routes.get(event);
    if (!route) {
      route = {
        owner: { kind: 'unclaimed' },
        widget: 'not-seen',
        visitedRoots: new Set(),
      };
      routes.set(event, route);
    }
    return route;
  }
</script>

<script lang="ts">
  import type { playerMetaData } from '@rrweb/types';
  import { MouseInteractions } from '@rrweb/types';
  import { provideReplayFocus } from './components/replay-focus';
  import type { Replayer, SpeedMachineState } from '@rrweb/replay';
  import {
    onMount,
    onDestroy,
    createEventDispatcher,
    afterUpdate,
    tick,
  } from 'svelte';
  import { formatTime, highlightShortcut } from './utils';
  import SeekPreview, { type PreviewTitle } from './components/SeekPreview.svelte';
  import Switch from './components/Switch.svelte';
  import { pauseBars, pauseCutouts } from './components/pause-icon';
  import type { ActivityOverview } from './activity-overview';
  import type { ActivityPlot, TimelineInteraction } from './timeline-activity';
  import { graphAt, graphHandles, markerAt, markersHandle, rowsHandleClick, rowsHidePreview } from './timeline-hit';
  import CustomEventMarker from './components/CustomEventMarker.svelte';
  import defaultModules from './advanced-features';
  import type { PlayerModules, TimelineMarker, TimelineMarkerSelection, TimelineMarkerChange, TimelineSelection, TimelineSelectionTrack } from './types';
  import type { ActiveMarker, DisplayTimelineMarker } from './timeline-markers';
  import { canRemove, markerKey, markerLabel, shapeOf } from './timeline-markers';
  import { parseAnnotationEvent, getActiveCaption } from './annotations';
  import { scaleForTimelineIndex } from './recording-timeline';
  import { createReplayTimelineScale } from './timeline-scale';
  import {
    activityGraphOption,
    compressionOption,
    markersOption,
    seekPreviewOption,
    selectionModeOf,
  } from './timeline-options';
  import { activeSince, createTimelineIndex } from './timeline-index';

  import {
    downloadFileName,
    downloadSettings,
    jumpSettings,
    type ToolbarSettings,
    type PlayerControls,
    type PlayerFeatures,
    type PlayerIcons,
    type JumpEvent,
  } from './features';
  export let features: PlayerFeatures = {};
  export let modules: PlayerModules = defaultModules;
  export let toolbar: ToolbarSettings = { kind: 'classic' };
  let toolbarVisible = true;
  export let controllerHeight = 80;
  $: controllerHeight = (toolbar.kind === 'compact' && !toolbarVisible ? 36 : 80) + markerDepth;
  $: downloads = downloadSettings(features?.download);
  export let playerElement: HTMLElement;
  $: jumpOptions = jumpSettings(features?.jump);
  $: seconds = jumpOptions.interval.seconds;

  const takesPageKeys = () =>
    showController && jumpSettings(features?.jump).keyboard === 'page';
  let registration:
    | { kind: 'unregistered' }
    | { kind: 'registered'; element: HTMLElement } = { kind: 'unregistered' };
  function register(element: HTMLElement | undefined) {
    if (registration.kind === 'registered') {
      if (registration.element === element) return;
      players.delete(registration.element);
    }
    if (!element) {
      registration = { kind: 'unregistered' };
      return;
    }
    players.set(element, { takesPageKeys });
    registration = { kind: 'registered', element };
  }
  $: register(playerElement);
  export let controlVisibility: PlayerControls = {};
  export let icons: PlayerIcons = {};
  export let recordingTimeZone: string | undefined = undefined;

  /**
   * Saves the events the player holds, including any appended since it
   * loaded, as a JSON file.
   */
  function downloadRecording() {
    if (downloads.kind !== 'enabled' || downloads.json.kind !== 'on') return;
    const fileName = downloadFileName(
      downloads.json.fileName,
      replayer.getMetaData().startTime,
    );
    const doc = playerElement?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    const url = view.URL.createObjectURL(
      new view.Blob([JSON.stringify(replayer.events)], {
        type: 'application/json',
      }),
    );
    const link = doc.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    // Let the browser start the download before the URL goes away.
    view.setTimeout(() => view.URL.revokeObjectURL(url), 0);
  }
  const dispatch = createEventDispatcher();

  export let replayer: Replayer;
  export let showCaptions = true;
  const updateTimeline = createTimelineIndex();
  let inactiveThreshold = replayer.config.inactivePeriodThreshold;
  let timeline = updateTimeline(replayer.events, inactiveThreshold);
  export let captionText: string | undefined = undefined;
  let activeCaptionText: string | undefined;
  let showMarkers = true;
  let timelineMarkerDismissalVersion = 0;
  function dismissTimelineMarkersOnEscape(event: KeyboardEvent) {
    if (event.key === 'Escape') timelineMarkerDismissalVersion += 1;
  }
  $: captionText = showCaptions ? activeCaptionText : undefined;
  // Index changes and seeks reconcile state; playback updates come from annotation events.
  $: activeCaptionText = resolveCaption(timeline);

  let captionUpdatePending = false;

  // Before playback starts the Replayer has no clock (a negative time).
  type ReplayClock = { kind: 'unpositioned' } | { kind: 'positioned'; time: number };
  function replayClock(): ReplayClock {
    const time = replayer.getCurrentTime();
    return time >= 0 ? { kind: 'positioned', time } : { kind: 'unpositioned' };
  }

  // Before the playback clock starts, the cached offset is relative to meta.startTime.
  function playhead() {
    const clock = replayClock();
    if (clock.kind === 'positioned') return clock.time;
    if (compression.kind === 'off') return currentTime;
    // Events that arrived before the first one move the start earlier. The
    // cached time catches up on the next update; until then, shift it here.
    const { startTime } = replayer.getMetaData();
    return currentTime + Math.max(0, meta.startTime - startTime);
  }

  function resolveCaption(index: ReturnType<typeof updateTimeline>) {
    captionUpdatePending = false;
    return getActiveCaption(index.captions, Math.max(0, playhead()))?.text;
  }

  function restoreCaption(index: ReturnType<typeof updateTimeline>) {
    activeCaptionText = resolveCaption(index);
  }

  // Whether the recording has captions. A streamed caption can be cast
  // before it is in the events, so a cast one counts.
  let castCaption: 'not-seen' | 'seen' = 'not-seen';
  $: hasCaptions = castCaption === 'seen' || timeline.hasCaptions;
  // A streamed marker may be cast before the event list includes it.
  let streamedMarker: 'none' | 'cast' = 'none';
  $: hasNotes =
    streamedMarker === 'cast' ||
    timeline.markers.some((marker) => marker.kind === 'annotation');

  function detectAnnotation(event: unknown) {
    const annotation = parseAnnotationEvent(event);
    if (!annotation?.text) return;
    if (annotation.type === 'caption') castCaption = 'seen';
    else streamedMarker = 'cast';
  }

  function handleAnnotation(event: unknown) {
    const annotation = parseAnnotationEvent(event);
    if (annotation?.type !== 'caption' || captionUpdatePending) return;
    captionUpdatePending = true;
    void Promise.resolve().then(() => {
      if (captionUpdatePending) restoreCaption(timeline);
    });
  }

  function restoreCaptionOnSeek() {
    restoreCaption(timeline);
  }
  export let showController: boolean;
  export let autoPlay: boolean;
  export let skipInactive: boolean;
  export let speedOption: number[];
  // Classic controls show the last speed chosen there. The toolbar follows the Replayer.
  export let speed = speedOption.length ? speedOption[0] : 1;
  let replaySpeed = replayer.config.speed;
  export let fullscreen = false;
  export let tags: Record<string, string> = {};
  export let timelineMarkerColor = 'rgb(73, 80, 246)';
  export let timelineMarkers: readonly TimelineMarker[] = [];
  /** Whether a marker preview or panel covers the caption area. */
  export let captionsCovered = false;
  let markerCaptionsCovered = false;
  let trackCaptionsCovered: Record<string, boolean> = Object.create(null);
  $: captionsCovered = markerCaptionsCovered || selectionTracks.some(({ id }) => trackCaptionsCovered[id]);
  $: hasMarkerLayer = !!modules.markers && (displayMarkers.length > 0 || canCreateSelection);
  $: if (!hasMarkerLayer) {
    markerCaptionsCovered = false;
    rowsDepth = 0;
    markerAbove = 0;
  }
  export let activeTimelineMarker: ActiveMarker = { kind: 'none' };
  $: selectionMode = selectionModeOf(features?.timeline);
  $: selectionTracks = selectionMode.kind === 'tracks' ? selectionMode.tracks : [];
  $: selectionOption = selectionMode.kind === 'single' ? selectionMode.option : undefined;
  $: canUseSelectionTracks = !trackDisabled && !live;
  $: creatingTracks = canUseSelectionTracks ? selectionTracks.filter(({ onCreate }) => onCreate) : [];
  $: {
    const ids = new Set(selectionTracks.map(({ id }) => id));
    for (const id of Object.keys(trackCaptionsCovered))
      if (!ids.has(id)) delete trackCaptionsCovered[id];
  }
  $: markerSetting = markersOption(features?.timeline?.markers);
  $: onMarkerChange = markerSetting.kind === 'on' ? markerSetting.option.onMarkerChange : undefined;
  $: onRemove = markerSetting.kind === 'on' ? markerSetting.option.onRemove : undefined;
  $: chapterTitleSettings = markerSetting.kind === 'on' ? markerSetting.option.chapterTitles : undefined;

  /* Extra controller height in pixels, including space above and below the track. */
  let markerDepth = 0;
  let rowsDepth = 0;
  let markerAbove = 0;
  let trackStack: HTMLDivElement | undefined;
  let tracksDepth = 0;
  $: markerDepth = rowsDepth + markerAbove + (trackStack ? tracksDepth : 0);

  // Report whole milliseconds inside the recording and preserve a positive range length.
  function changeTimelineMarker(marker: DisplayTimelineMarker, change: TimelineMarkerChange, track?: TimelineSelectionTrack) {
    if (isLive()) return;
    const report = marker.source === 'selection' ? (track ?? selectionOption)?.onChange : onMarkerChange;
    if (change.type === 'rename') return report?.(change);
    const timeOffset = Math.round(change.timeOffset);
    if (change.endOffset === undefined) return report?.({ ...change, timeOffset });
    const endOffset = Math.round(change.endOffset);
    if (endOffset > timeOffset) report?.({ ...change, timeOffset, endOffset });
  }
  function createSelection(selection: TimelineSelection, report = selectionOption?.onCreate) {
    if (isLive()) return;
    const timeOffset = Math.round(selection.timeOffset);
    if (selection.endOffset === undefined) {
      const total = replayer.getMetaData().totalTime;
      report?.({ timeOffset: Math.max(0, Math.min(total, timeOffset)) });
      return;
    }
    const endOffset = Math.round(selection.endOffset);
    if (endOffset > timeOffset) report?.({ timeOffset, endOffset });
  }
  // M belongs to the innermost focused player that accepts viewer markers.
  function addMarkerOnKey(event: KeyboardEvent) {
    if (event.key.toLowerCase() !== 'm') return;
    const source = event.composedPath()[0];
    const onTrack = source instanceof HTMLElement && source.matches(
      '.rr-timeline-markers--track .rr-timeline-markers__rows-content[tabindex="0"]',
    );
    const route = routeOf(event);
    if (playerElement && route.owner.kind === 'unclaimed')
      route.owner = { kind: 'player', element: playerElement };
    if (
      !(route.owner.kind === 'player' && route.owner.element === playerElement) ||
      isLive() ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      // The playback slider and editable rows are known shortcut targets.
      (source !== progressSlider && !onTrack && focusOf(event) !== 'visible') ||
      event
        .composedPath()
        .some((node) => node instanceof Element && node !== progressSlider && node.matches(ARROW_KEY_WIDGETS))
    )
      return;
    const trackElement = event.composedPath().find(
      (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute('data-rr-selection-track'),
    );
    const trackId = trackElement?.getAttribute('data-rr-selection-track');
    const track = creatingTracks.find(({ id }) => id === trackId)
      ?? (creatingTracks.length === 1 ? creatingTracks[0] : undefined);
    const report = canCreateSelection ? selectionOption?.onCreate : track?.onCreate;
    if (!report) return;
    event.preventDefault();
    createSelection({ timeOffset: playhead() }, report);
  }
  $: listenForMarkerKey(playerElement);
  let markerKeyListener: { kind: 'detached' } | { kind: 'attached'; target: HTMLElement } = { kind: 'detached' };
  function listenForMarkerKey(element: HTMLElement | undefined) {
    if (markerKeyListener.kind === 'attached') {
      if (markerKeyListener.target === element) return;
      markerKeyListener.target.removeEventListener('keydown', addMarkerOnKey);
      markerKeyListener = { kind: 'detached' };
    }
    if (!element) return;
    element.addEventListener('keydown', addMarkerOnKey);
    markerKeyListener = { kind: 'attached', target: element };
  }
  onDestroy(() => listenForMarkerKey(undefined));

  let destroyed = false;
  onDestroy(() => (destroyed = true));
  function selectTimelineMarker(marker: DisplayTimelineMarker) {
    let prevented = false;
    if (marker.source !== 'selection' && markerSetting.kind === 'on') {
      const selection: TimelineMarkerSelection = {
        id: marker.id, timeOffset: marker.timeOffset, text: marker.text,
        endOffset: marker.endOffset,
        label: marker.label, color: marker.color, movable: marker.movable, removable: marker.removable,
        renamable: marker.renamable, kind: marker.kind, source: marker.source,
        get defaultPrevented() { return prevented; },
        preventDefault() { prevented = true; },
      };
      markerSetting.option.onSelect?.(selection);
    }
    // The host may have destroyed the player from its callback.
    if (destroyed) return;
    // The replayer's own length, which streamed events may have extended
    // since the timeline last updated.
    if (!prevented)
      goto(Math.max(0, Math.min(replayer.getMetaData().totalTime, marker.timeOffset)));
  }
  const NOTES = 'builtin:notes';
  const CUSTOM_EVENTS = 'builtin:custom-events';
  const hostKind = (name: string) => `host:${name}`;
  $: kinds = (markerSetting.kind === 'on' ? markerSetting.option.kinds : undefined) ?? {};
  $: markerPlacement = markerSetting.kind === 'on' ? markerSetting.option.placement : undefined;
  /** Unknown and omitted kinds both use Notes. */
  type MarkerClass =
    | { kind: 'unclassified' }
    | { kind: 'unknown-kind'; name: string }
    | { kind: 'declared'; name: string; declared: (typeof kinds)[string] };
  const classify = (marker: TimelineMarker, known: typeof kinds): MarkerClass =>
    marker.kind === undefined
      ? { kind: 'unclassified' }
      : Object.prototype.hasOwnProperty.call(known, marker.kind)
        ? { kind: 'declared', name: marker.kind, declared: known[marker.kind] }
        : { kind: 'unknown-kind', name: marker.kind };
  // Use the host's initial visibility until the viewer changes that kind.
  type KindVisibility = { kind: 'initial' | 'viewer'; shown: boolean };
  let kindVisibility = new Map<string, KindVisibility>();
  // Assigned here, so the markers shown follow a kind added later.
  $: kindVisibility = seededVisibility(kinds);
  function seededVisibility(known: typeof kinds) {
    const next = new Map(kindVisibility);
    for (const [name, kind] of Object.entries(known)) {
      const key = hostKind(name);
      if (!next.has(key)) next.set(key, { kind: 'initial', shown: !kind.hidden });
    }
    return next;
  }
  function showKind(key: string, shown: boolean) {
    kindVisibility = new Map(kindVisibility).set(key, { kind: 'viewer', shown });
  }
  const isKindShown = (key: string, visibility: typeof kindVisibility) =>
    visibility.get(key)?.shown ?? true;
  $: allMarkers = [
    ...timeline.markers.flatMap((marker) => marker.kind === 'annotation' ? [{
      kind: NOTES,
      marker: { id: marker.id, source: 'recorded', timeOffset: marker.timestamp - timeline.start, text: marker.text, placement: markerPlacement } as DisplayTimelineMarker,
    }] : []),
    ...(markerSetting.kind === 'on' ? timeline.markers : []).flatMap((marker) => marker.kind === 'custom-event' ? [{
      kind: CUSTOM_EVENTS,
      marker: {
        id: marker.id, source: 'recorded', timeOffset: marker.timestamp - timeline.start,
        label: 'Custom event', text: marker.tag, color: tags[marker.tag], placement: markerPlacement,
      } as DisplayTimelineMarker,
    }] : []),
    ...timelineMarkers.map((marker) => {
      const found = classify(marker, kinds);
      const kind = found.kind === 'declared' ? hostKind(found.name) : NOTES;
      const declared = found.kind === 'declared' ? found.declared : undefined;
      return {
        kind,
        marker: {
          ...marker,
          source: 'external',
          label: marker.label ?? declared?.label,
          color: marker.color ?? declared?.color,
          display: declared?.display,
          placement: declared?.placement ?? markerPlacement,
        } as DisplayTimelineMarker,
      };
    }),
  ];
  $: markerKinds = [
    ...Object.entries(kinds).map(([name, kind]) => ({ key: hostKind(name), label: kind.label, color: kind.color, display: kind.display, startsHidden: !!kind.hidden })),
    { key: NOTES, label: 'Notes', color: timelineMarkerColor, display: undefined, startsHidden: false },
    { key: CUSTOM_EVENTS, label: 'Custom events', color: undefined, display: undefined, startsHidden: false },
  ]
    .filter(({ key }) => allMarkers.some((entry) => entry.kind === key) || (key === NOTES && hasNotes))
    .map((entry) => ({ ...entry, shown: isKindShown(entry.key, kindVisibility) }));
  // Keep a hidden kind's switch available so the viewer can show it again.
  $: kindSwitches =
    Object.keys(kinds).length > 0 &&
    (markerKinds.length > 1 ||
      markerKinds.some((kind) => kind.startsHidden || !kind.shown) ||
      [...kindVisibility.values()].some((entry) => entry.kind === 'viewer'))
      ? ('shown' as const)
      : ('none' as const);
  $: kindShown = (key: string) => toolbar.kind === 'classic' || (showMarkers && isKindShown(key, kindVisibility));
  let showSelections = true;
  $: selectionsVisible = toolbar.kind === 'classic' || showSelections;
  $: selectionColor = selectionOption?.color ?? 'rgb(73, 80, 246)';
  function selectionMarkers(items: readonly TimelineMarker[], label: string, color: string): DisplayTimelineMarker[] {
    return items.map((item) => ({
      ...item,
      source: 'selection',
      placement: 'ranges',
      label: item.label ?? label,
      color: item.color ?? color,
    }));
  }
  $: selections = selectionMarkers(
    selectionOption?.items === undefined ? [] : modules.markers?.copyTimelineMarkers(selectionOption.items) ?? [],
    selectionOption?.label ?? 'Selection', selectionColor);
  $: namedSelections = selectionTracks.map((track) => {
    const color = track.color ?? timelineMarkerColor;
    return { track, color, markers: selectionMarkers(track.items ?? [], track.label, color) };
  });
  $: hasMarkerRows = hasMarkerLayer && (displayMarkers.some((marker) => shapeOf(marker) !== 'chapter') || canCreateSelection);
  $: displayMarkers = [
    ...allMarkers.filter((entry) => kindShown(entry.kind)).map((entry) => entry.marker),
    ...(selectionsVisible ? selections : []),
  ];
  $: removePermissions = { external: !!onRemove, selection: !!selectionOption?.onRemove };
  $: renamePermissions = { external: !!onMarkerChange && !live, selection: !!selectionOption?.onChange && !live };
  $: adjustPermissions = {
    external: renamePermissions.external && !trackDisabled,
    selection: renamePermissions.selection && !trackDisabled,
  };
  function removeItem(item: DisplayTimelineMarker) {
    const remove = item.source === 'selection' ? selectionOption?.onRemove : onRemove;
    remove?.({ id: item.id });
  }
  /** The chapter at a moment, among chapters sorted by start: the latest to
   * start at or before it that has not ended. Found by bisection, so
   * playback frames stay cheap with many chapters; a walk back to an earlier
   * chapter happens only while one of them still reaches past the moment. */
  const chapterAt = (time: number, chapters: readonly DisplayTimelineMarker[]) => {
    let low = 0;
    let high = chapters.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (chapters[mid].timeOffset <= time) low = mid + 1;
      else high = mid;
    }
    for (let index = low - 1; index >= 0 && time < reach(chapters)[index]; index -= 1)
      if (time < chapters[index].endOffset!) return chapters[index];
    return undefined;
  };
  // How far the chapters up to each one reach, the furthest end so far.
  const reaches = new WeakMap<readonly DisplayTimelineMarker[], number[]>();
  function reach(chapters: readonly DisplayTimelineMarker[]) {
    let ends = reaches.get(chapters);
    if (!ends) {
      ends = [];
      for (const chapter of chapters) ends.push(Math.max(ends[ends.length - 1] ?? -Infinity, chapter.endOffset!));
      reaches.set(chapters, ends);
    }
    return ends;
  }
  $: shownChapters = displayMarkers
    .filter((marker) => shapeOf(marker) === 'chapter')
    .sort((a, b) => a.timeOffset - b.timeOffset);
  $: chapterList = chapterTitleSettings?.toolbar === false
    ? ({ kind: 'off' } as const)
    : ({ kind: 'listed', chapters: shownChapters } as const);
  $: toolbarChapters = (chapterList.kind === 'off' ? [] : chapterList.chapters).map((marker) => ({
    key: markerKey(marker),
    text: marker.text,
    timeOffset: marker.timeOffset,
    removable: canRemove(marker, removePermissions),
  }));
  // Publish only chapter boundaries to avoid updating the toolbar on every frame.
  let currentChapter: ChapterAt = { kind: 'between-chapters' };
  function followChapter(chapter: DisplayTimelineMarker | undefined) {
    const next: ChapterAt = chapter ? { kind: 'in-chapter', key: markerKey(chapter) } : { kind: 'between-chapters' };
    const same =
      next.kind === currentChapter.kind &&
      (next.kind === 'between-chapters' || (currentChapter.kind === 'in-chapter' && currentChapter.key === next.key));
    if (!same) currentChapter = next;
  }
  $: followChapter(chapterAt(currentTime, shownChapters));
  type ChapterAt = { kind: 'between-chapters' } | { kind: 'in-chapter'; key: string };
  const titleAt = (time: number, shown: readonly DisplayTimelineMarker[]): PreviewTitle => {
    const chapter = chapterAt(time, shown);
    return chapter ? { kind: 'chapter', text: chapter.text } : { kind: 'none' };
  };
  const chapterByKey = (key: string) => shownChapters.find((marker) => markerKey(marker) === key);
  $: canCreateSelection = !!selectionOption?.onCreate && selectionsVisible;
  export let inactiveColor: string;

  $: activityOption = activityGraphOption(features?.timeline?.activityGraph);
  $: allowedLayers =
    activityOption.kind === 'on' ? activityOption.allowedLayers : [];
  // Viewer choices from the toolbar's panel, kept while the host changes the
  // option.
  let activityVisible = true;
  let layers = {
    inputs: true,
    scroll: true,
    mouse: true,
    clicks: true,
    navigation: true,
  };
  $: visibleLayers = {
    inputs: layers.inputs && allowedLayers.includes('inputs'),
    scroll: layers.scroll && allowedLayers.includes('scroll'),
    mouse: layers.mouse && allowedLayers.includes('mouse'),
    clicks: layers.clicks && allowedLayers.includes('clicks'),
    navigation: layers.navigation && allowedLayers.includes('navigation'),
  };
  let recording = { events: replayer.events };
  $: suppliedOverview = activityOption.kind === 'on' ? activityOption.overview : undefined;
  $: overviewMatches = suppliedOverview?.version === 1 &&
    suppliedOverview.startTime === meta.startTime &&
    Number.isFinite(suppliedOverview.durationMs) &&
    suppliedOverview.durationMs >= meta.totalTime;
  let overview: ActivityOverview | undefined;
  $: {
    const next = overviewMatches ? suppliedOverview : undefined;
    if (overview !== next) overview = next;
  }
  $: graphModule = modules.activityGraph;
  $: localActivity = showController && allowedLayers.length > 0 && !overview
    ? graphModule?.readReplayActivity(recording.events, meta.totalTime)
    : undefined;
  // Read the host's buckets once even when the timeline scale changes.
  $: overviewActivity = overview ? {
    buckets: new Map(overview.buckets.map(bucket => [bucket.second, bucket])),
    clicks: overview.clicks,
    navigations: overview.navigations,
  } : undefined;
  $: overviewPlot = overviewActivity && overviewScale
    ? graphModule?.plotReplayActivity(overviewActivity, overviewScale)
    : undefined;
  $: localPlot = localActivity ? graphModule?.plotReplayActivity(localActivity, scale) : undefined;
  $: activity = overviewPlot ?? localPlot;
  type Graph =
    | { kind: 'off' | 'no-allowed-layers' | 'nothing-recorded' | 'viewer-hidden' | 'layers-hidden' }
    | ({ kind: 'visible' } & ActivityPlot);
  $: graph = ((): Graph => {
    if (!graphModule || !activity) return { kind: 'off' };
    if (allowedLayers.length === 0) return { kind: 'no-allowed-layers' };
    if (!graphModule.hasReplayActivity(activity, (layer) => allowedLayers.includes(layer)))
      return { kind: 'nothing-recorded' };
    if (!activityVisible) return { kind: 'viewer-hidden' };
    if (!graphModule.hasReplayActivity(activity, (layer) => visibleLayers[layer]))
      return { kind: 'layers-hidden' };
    return { ...activity, kind: 'visible' };
  })();

  let timelineEntries: { time: number; end?: number; text: string }[] = [];
  $: timelineEntries = showController ? [
    ...timeline.captions.flatMap((caption) => caption.action === 'set'
      ? [{ time: caption.start, text: `Caption: ${caption.text}` }] : []),
    ...displayMarkers.map((marker) => ({
      time: marker.timeOffset,
      end: marker.endOffset,
      text: `${markerLabel(marker)}: ${marker.text}`,
    })),
    ...(graph.kind === 'visible' && graphModule
      ? graphModule.activityEntries(graph, scale, visibleLayers) : []),
    ...timeline.periods.map(([start, end]) => ({
      time: start - timeline.start,
      end: end - timeline.start,
      text: 'Inactive period',
    })),
  ].sort((a, b) => a.time - b.time) : [];

  $: activityPanel =
    graph.kind !== 'off' && graph.kind !== 'no-allowed-layers' && graph.kind !== 'nothing-recorded';
  let currentTime = 0;
  // What the controls show. Playback updates it about 30 times a second.
  let displayedTime = 0;
  let displayedAt = 0;
  $: {
    dispatch('ui-update-current-time', { payload: displayedTime });
  }
  let timer: number | null = null;
  let isAdvancing = false;
  let playingInUI = false;
  $: {
    dispatch('ui-update-player-state', {
      payload: playingInUI ? 'playing' : 'paused',
    });
  }
  let speedState: 'normal' | 'skipping';
  let progress: HTMLElement;
  let progressSlider: HTMLElement;
  let finished: boolean;

  let pauseAt: number | false = false;
  let onPauseHook: (() => unknown) | null = null;
  let loop: {
    start: number;
    end: number;
  } | null = null;

  let meta: playerMetaData = replayer.getMetaData();
  $: duration = overview?.durationMs ?? meta.totalTime;
  $: accessibleTime = Math.max(0, Math.min(duration, Math.floor(displayedTime / 1000) * 1000));
  // Set before the reactive statements run: the playhead reads it as soon as
  // the first caption resolves.
  let compression = compressionOption(features?.timeline?.compressInactive);
  $: compression = compressionOption(features?.timeline?.compressInactive);
  $: compressing = compression.kind === 'on';
  $: seekPreviewMode = seekPreviewOption(features?.timeline?.seekPreview);
  $: seekPreview = seekPreviewMode !== 'off';
  // Keep the compression threshold and the threshold used to build the index in sync.
  function indexFor(current: typeof timeline, threshold: number, useSamples: boolean) {
    const index = updateTimeline(replayer.events, threshold, useSamples);
    if (index !== current) timeline = index;
    return index;
  }
  $: localTimeline = indexFor(timeline, inactiveThreshold, compressing);
  $: overviewIdleShare = compression.kind === 'on' ? compression.maxIdleShare : 1;
  $: overviewScale = overview
    ? createReplayTimelineScale(
        overview.durationMs,
        overview.idlePeriods ?? [],
        overviewIdleShare,
      )
    : undefined;
  $: scale = overviewScale ?? scaleForTimelineIndex(localTimeline, inactiveThreshold, compression);
  function position(startTime: number, endTime: number, tagTime: number) {
    const sessionDuration = endTime - startTime;
    if (sessionDuration <= 0) return '0.00';
    const eventDuration = endTime - tagTime;
    const eventPosition = 100 - (eventDuration / sessionDuration) * 100;
    return eventPosition.toFixed(2);
  }

  $: inactivePeriods = (overview
    ? overview.idlePeriods ?? []
    : timeline.periods.map(([start, end]) => [start - timeline.start, end - timeline.start])
  ).map(([start, end]) => ({
    left: `${position(0, duration, start)}%`,
    width: duration > 0 ? `${(((end - start) / duration) * 100).toFixed(2)}%` : '0.00%',
  }));
  let percentage: string;
  $: {
    const percent = duration > 0 ? Math.min(1, displayedTime / duration) : 0;
    percentage = compressing
      ? `${100 * scale.timeToPosition(displayedTime)}%`
      : `${100 * percent}%`;
    dispatch('ui-update-progress', { payload: percent });
  }
  type CustomEvent = {
    name: string;
    background: string;
    position: string;
  };

  function linearMarkerPosition(duration: number) {
    return (time: number) => duration > 0 ? time / duration * 100 : 0;
  }
  $: markerDuration = meta.totalTime;
  $: linearPosition = linearMarkerPosition(markerDuration);
  // A viewer's drag on a marker ends when the mapping changes, so the
  // markers get a new one only when its inputs do. Bound values from the
  // marker layer and a host's $set re-run this with equal inputs.
  let compressedMapping: { inputs: readonly unknown[]; position: (time: number) => number } | undefined;
  function compressedPosition(inputs: readonly unknown[], current: typeof scale) {
    if (!compressedMapping || inputs.some((input, index) => input !== compressedMapping!.inputs[index]))
      compressedMapping = { inputs, position: (time: number) => current.timeToPosition(time) * 100 };
    return compressedMapping.position;
  }
  $: markerPosition = compressing
    ? compressedPosition([
        // What the scale reads from the index, which grows in place as events
        // arrive.
        overviewScale, timeline, timeline.start, timeline.end, timeline.periods.length, timeline.periods[timeline.periods.length - 1]?.[1],
        activeSince(timeline),
        inactiveThreshold, compression.kind === 'on' && compression.maxIdleShare,
      ], scale)
    : linearPosition;
  // The other way round: the moment a point on the timeline stands for.
  $: markerTime = (percent: number) =>
    compressing ? scale.positionToTime(percent / 100) : (percent / 100) * meta.totalTime;
  $: customEvents = timeline.markers.flatMap((marker): CustomEvent[] => marker.kind !== 'custom-event' ? [] : [{
    name: marker.tag,
    background: tags[marker.tag] || 'rgb(73, 80, 246)',
    position: compressing
      ? `${scale.timeToPosition(marker.timestamp - timeline.start) * 100}%`
      : `${position(0, duration, marker.timestamp - timeline.start)}%`,
  }]);

  const loopTimer = () => {
    stopTimer();

    function update(now: number) {
      currentTime = replayer.getCurrentTime();
      if (now - displayedAt >= 30) {
        displayedTime = currentTime;
        displayedAt = now;
      }

      if (pauseAt && currentTime >= pauseAt) {
        if (loop) {
          playRange(loop.start, loop.end, true, undefined);
        } else {
          replayer.pause();
          if (onPauseHook) {
            onPauseHook();
            onPauseHook = null;
          }
        }
      }

      if (currentTime < replayer.getMetaData().totalTime) {
        timer = requestAnimationFrame(update);
      } else {
        // Show the end before the replayer reports that it finished.
        displayedTime = currentTime;
      }
    }

    timer = requestAnimationFrame(update);
  };

  const stopTimer = () => {
    if (timer) {
      cancelAnimationFrame(timer);
      timer = null;
    }
    displayedTime = currentTime;
  };

  export function focusPlayControl() {
    controls?.querySelector<HTMLButtonElement>('[data-rr-play]')?.focus({ preventScroll: true });
  }

  export const toggle = () => {
    if (playingInUI) {
      pause();
    } else {
      play();
    }
  };

  export const play = () => {
    if (playingInUI) {
      return;
    }
    if (finished) {
      replayer.play();
      finished = false;
    } else {
      replayer.play(compressing ? playhead() : currentTime);
    }
  };

  export const pause = () => {
    if (!playingInUI) {
      return;
    }
    replayer.pause();
    pauseAt = false;
  };

  export const goto = (timeOffset: number, play?: boolean) => {
    currentTime = displayedTime = timeOffset;
    pauseAt = false;
    finished = false;
    const resumePlaying =
      typeof play === 'boolean' ? play : playingInUI;
    if (resumePlaying) {
      replayer.play(timeOffset);
    } else {
      replayer.pause(timeOffset);
    }
  };

  export const playRange = (
    timeOffset: number,
    endTimeOffset: number,
    startLooping = false,
    afterHook: undefined | (() => void) = undefined,
  ) => {
    if (startLooping) {
      loop = {
        start: timeOffset,
        end: endTimeOffset,
      };
    } else {
      loop = null;
    }
    currentTime = displayedTime = timeOffset;
    pauseAt = endTimeOffset;
    onPauseHook = afterHook || null;
    replayer.play(timeOffset);
  };

  let controls: HTMLElement | undefined;
  const ARROW_KEY_WIDGETS = [
    'input',
    'textarea',
    'select',
    'video',
    'audio',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="slider"]',
    '[role="spinbutton"]',
    '[role="listbox"]',
    '[role="menu"]',
    '[role="menubar"]',
    '[role="radiogroup"]',
    '[role="tablist"]',
    '[role="tree"]',
    '[role="treegrid"]',
    '[role="grid"]',
    '[role="toolbar"]',
    '[role="combobox"]',
    'dialog',
    '[role="dialog"]',
    '[role="alertdialog"]',
  ].join(', ');
  const FOCUSABLE =
    'a[href], area[href], button, input, select, textarea, summary, iframe, [contenteditable]:not([contenteditable="false"])';
  // Native elements that can host a shadow root, besides custom elements.
  const SHADOW_HOSTS =
    'article, aside, blockquote, div, footer, h1, h2, h3, h4, h5, h6, header, main, nav, p, section, span';
  const SPACE_KEY_WIDGETS = [
    ARROW_KEY_WIDGETS,
    'button',
    'a[href]',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="tab"]',
  ].join(', ');

  // Live playback has no seek position. A stalled replay can resume from a new offset.
  const isLive = () =>
    replayer.service.state.matches('live') || replayer.config.liveMode;
  let live = false;

  /**
   * `seconds` lets the player pass the jump length it holds: a prop set with
   * `$set` reaches this component only on Svelte's next update.
   */
  export function jump(
    direction: -1 | 1,
    source: JumpEvent['source'] = 'button',
    seconds = jumpSettings(features?.jump).interval.seconds,
  ) {
    live = isLive();
    if (live) return;
    // Appending events updates metadata on the next frame.
    const totalTime = overview?.durationMs ?? replayer.getMetaData().totalTime;
    const now = Math.max(0, Math.min(totalTime, playhead()));
    const toMs = Math.max(
      0,
      Math.min(totalTime, now + direction * seconds * 1000),
    );
    // A jump clamped to where the replay already is leaves it alone, so a
    // finished replay still restarts on Play.
    if (toMs !== now) goto(toMs);
    dispatch('ui-jump', { fromMs: now, toMs, source } satisfies JumpEvent);
  }

  function isVisiblePlayer(element: Element, viewport: Window) {
    if (!isShown(element)) return false;
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.top < viewport.innerHeight &&
      rect.right > 0 &&
      rect.left < viewport.innerWidth
    );
  }

  function isShown(element: Element) {
    if (element.checkVisibility)
      return element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
    const view = element.ownerDocument.defaultView;
    // Visibility is inherited, so the element's own value is enough.
    const visibility = view?.getComputedStyle(element).visibility;
    if (visibility === 'hidden' || visibility === 'collapse') return false;
    for (
      let node: Element | null = element;
      node;
      node = node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null
    ) {
      const style = view?.getComputedStyle(node);
      if (style?.display === 'none' || style?.opacity === '0') return false;
    }
    return true;
  }

  // A native dialog opened with show() is not modal and leaves the page's
  // keyboard alone; one opened with showModal() owns it. The other dialogs
  // checked here are marked aria-modal.
  function modalityOf(element: Element): 'modal' | 'nonmodal' | 'unknown' {
    if (element.localName !== 'dialog') return 'modal';
    try {
      return element.matches(':modal') ? 'modal' : 'nonmodal';
    } catch {
      return 'unknown';
    }
  }

  // Root capture sees keys that a closed shadow root hides from the window. Rebind before the next key enters the new root.
  type RootBinding =
    | { kind: 'unbound' }
    | { kind: 'document'; root: Document }
    | { kind: 'shadow'; root: ShadowRoot };
  let rootBinding: RootBinding = { kind: 'unbound' };
  const self = {};

  function bindRoot(node: HTMLElement | undefined) {
    const root = node?.getRootNode();
    const next: RootBinding = !root
      ? { kind: 'unbound' }
      : 'host' in root
        ? { kind: 'shadow', root: root as ShadowRoot }
        : root.nodeType === Node.DOCUMENT_NODE
          ? { kind: 'document', root: root as Document }
          : { kind: 'unbound' };
    if (
      next.kind === rootBinding.kind &&
      (next.kind === 'unbound' ||
        next.root === (rootBinding as typeof next).root)
    )
      return;
    unbindRoot();
    if (next.kind === 'shadow')
      next.root.addEventListener('keydown', handleRootKeydown as EventListener);
    rootBinding = next;
  }

  function unbindRoot() {
    if (rootBinding.kind === 'shadow')
      rootBinding.root.removeEventListener(
        'keydown',
        handleRootKeydown as EventListener,
      );
    rootBinding = { kind: 'unbound' };
  }

  function handleRootKeydown(event: KeyboardEvent) {
    const route = routeOf(event);
    route.visitedRoots.add(self);
    // Only this root sees a widget inside it, so mark the key for players
    // outside even when this one takes no arrows.
    if (onWidget(event)) route.widget = 'seen';
    if (route.owner.kind === 'unclaimed') {
      const nearest = event
        .composedPath()
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement && players.has(node),
        );
      if (nearest) route.owner = { kind: 'player', element: nearest };
    }
    handlePageKeydown(event);
  }

  function onWidget(event: KeyboardEvent) {
    const widgets = event.key === ' ' ? SPACE_KEY_WIDGETS : ARROW_KEY_WIDGETS;
    return event
      .composedPath()
      .some((node) => node instanceof Element && node.matches(widgets));
  }

  // Each dispatch of a key starts with a fresh route, even when a page
  // dispatches the same event again. Rebinding here, before the key reaches
  // any shadow root, lets a root the player just moved into see it.
  function startKeyDispatch(event: KeyboardEvent) {
    routes.delete(event);
    bindRoot(playerElement);
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    const route = routeOf(event);
    if (route.visitedRoots.has(self)) return;
    if (route.widget === 'seen') return;
    if (
      rootBinding.kind === 'shadow' &&
      event.composedPath().includes(rootBinding.root.host)
    )
      return;
    handlePageKeydown(event);
  }

  // A closed shadow host can hide a focused input. Leave its keys to the root listener
  // that can see the input.
  function focusOf(event: KeyboardEvent): 'visible' | 'hidden' | 'opaque' {
    const origin = event.composedPath()[0];
    if (!(origin instanceof Element)) return 'visible';
    const root = origin.getRootNode() as Document | ShadowRoot;
    const doc = origin.ownerDocument;
    if (
      origin !== root.activeElement ||
      origin === doc.body ||
      origin === doc.documentElement
    )
      return 'visible';
    if (!origin.hasAttribute('tabindex') && !origin.matches(FOCUSABLE))
      return 'hidden';
    // An open root shows its focused control in the composed path, so its
    // host is the focused control here.
    return (origin.localName.includes('-') || origin.matches(SHADOW_HOSTS)) &&
      !origin.shadowRoot &&
      !(origin instanceof HTMLElement && players.has(origin))
      ? 'opaque'
      : 'visible';
  }

  function claimedOutOfSight(event: KeyboardEvent) {
    const { owner, widget } = routeOf(event);
    return (
      (widget === 'seen' && !onWidget(event)) ||
      (owner.kind === 'player' && !event.composedPath().includes(owner.element))
    );
  }

  function toggleWithSpace(event: KeyboardEvent) {
    event.preventDefault();
    if (event.repeat) return;
    toggle();
    highlightShortcut(controls?.querySelector<HTMLElement>('[data-rr-play]'));
  }

  function handlePageKeydown(event: KeyboardEvent) {
    if (
      claimedOutOfSight(event) ||
      focusOf(event) !== 'visible' ||
      !showController ||
      !controls ||
      isLive() ||
      jumpOptions.keyboard === 'off' ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.key !== 'ArrowLeft' &&
        event.key !== 'ArrowRight' &&
        event.key !== ' ')
    ) {
      return;
    }

    const doc = controls.ownerDocument;
    const player = playerElement;
    if (onWidget(event)) {
      routeOf(event).widget = 'seen';
      return;
    }
    const path = event
      .composedPath()
      .filter((node): node is Element => node instanceof Element);
    const nearest = path.find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && players.has(element),
    );
    if (nearest && nearest !== player) return;
    if (!player || !path.includes(player)) {
      if (jumpOptions.keyboard === 'player') return;
      if (
        doc.designMode === 'on' ||
        doc.body.isContentEditable ||
        doc.documentElement.isContentEditable
      ) {
        return;
      }
      const modals = doc.querySelectorAll(
        'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
      );
      // A dialog of unknown modality may own the keyboard, so it does too.
      if (
        Array.from(modals).some(
          (modal) => modalityOf(modal) !== 'nonmodal' && isShown(modal),
        )
      )
        return;
      const viewport = doc.defaultView;
      if (!player || !viewport || !isVisiblePlayer(player, viewport)) return;
      for (const [otherPlayer, other] of players) {
        if (
          otherPlayer !== player &&
          other.takesPageKeys() &&
          otherPlayer.ownerDocument === doc &&
          isVisiblePlayer(otherPlayer, viewport)
        ) {
          return;
        }
      }
    }
    if (event.key === ' ') {
      toggleWithSpace(event);
      return;
    }
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    jump(direction, 'keyboard');
    highlightShortcut(controls.querySelector<HTMLElement>(`[data-rr-jump="${direction}"]`));
  }

  // Keep the seek preview consistent with the position the track accepts.
  $: trackDisabled = speedState === 'skipping';

  // Keep screen coordinates so a changed time mapping or a marker moving under the pointer
  // updates the preview.
  type TrackPointer =
    | { kind: 'outside' | 'awaiting-move' }
    | { kind: 'on-marker'; x: number; y: number }
    | { kind: 'on-track'; position: number; x: number; y: number; owner: 'track' | 'graph' };
  let pointer: TrackPointer = { kind: 'outside' };
  // A time chosen with the keyboard on the activity graph, as a timestamp,
  // so earlier events arriving leave it on the same moment. It wins over
  // the pointer, so the track and the graph never preview two times.
  let choice: { kind: 'none' } | { kind: 'chosen'; timestamp: number } = { kind: 'none' };
  $: if ((trackDisabled || live) && choice.kind === 'chosen') choice = { kind: 'none' };
  type Preview =
    | {
        kind: 'hidden';
        reason: 'off' | 'track-disabled' | 'outside' | 'on-marker' | 'awaiting-move';
      }
    | { kind: 'pointer'; position: number }
    | { kind: 'keyboard'; time: number };
  type PointerTime = { kind: 'away' } | { kind: 'over-track'; time: number };
  // Chapters thicken under the pointer whether or not the seek preview is
  // drawn, so the pointer is followed for either.
  $: tracksPointer = seekPreview || shownChapters.length > 0;
  const previewOf = (
    on: boolean,
    disabled: boolean,
    at: TrackPointer | RowsPointer,
    chosen: typeof choice,
    start: number,
  ): Preview =>
    disabled
      ? { kind: 'hidden', reason: 'track-disabled' }
      : chosen.kind === 'chosen'
        ? { kind: 'keyboard', time: chosen.timestamp - start }
        : !on
          ? { kind: 'hidden', reason: 'off' }
          : at.kind === 'on-track'
            ? { kind: 'pointer', position: at.position }
            : { kind: 'hidden', reason: at.kind };
  // A change of mapping moves the markers under a still pointer: once they
  // are drawn, look again at what is under it.
  let mapping = compression.kind === 'on' ? compression.maxIdleShare : 'linear';
  function mappingChanged(next: typeof compression) {
    const key = next.kind === 'on' ? next.maxIdleShare : 'linear';
    if (key === mapping) return;
    mapping = key;
    if (pointer.kind === 'on-track' || pointer.kind === 'on-marker')
      void tick().then(lookAgain);
  }
  function lookAgain() {
    if ((pointer.kind !== 'on-track' && pointer.kind !== 'on-marker') || !progress) return;
    const { x, y } = pointer;
    const element = progress.ownerDocument.elementFromPoint(x, y);
    // A point the document cannot hit-test keeps what was seen last.
    if (!element || !progress.contains(element)) return;
    if (markerAt(element)) pointer = { kind: 'on-marker', x, y };
    else {
      const rect = progress.getBoundingClientRect();
      if (rect.width)
        pointer = {
          kind: 'on-track',
          x,
          y,
          owner: graphAt(element) ? 'graph' : 'track',
          position: Math.max(0, Math.min(1, (x - rect.left) / rect.width)),
        };
    }
  }
  $: mappingChanged(compression);
  $: aimed = seekPreview && rowsPointer.kind === 'on-track' ? rowsPointer : pointer;
  $: preview = previewOf(tracksPointer, trackDisabled, aimed, choice, timeline.start);
  $: graphInteraction = ((): TimelineInteraction => {
    if (preview.kind === 'keyboard') return preview;
    if (preview.kind === 'pointer' && seekPreview && !live)
      return { kind: 'pointer', time: scale.positionToTime(preview.position) };
    return { kind: 'none' };
  })();
  $: pointerTime = ((): PointerTime =>
    preview.kind === 'pointer'
      ? { kind: 'over-track', time: scale.positionToTime(preview.position) }
      : { kind: 'away' })();
  // The pointer over the named selection rows, apart from the track's own.
  type RowsPointer = { kind: 'outside' } | { kind: 'on-track'; position: number };
  let rowsPointer: RowsPointer = { kind: 'outside' };
  $: if (!trackStack) rowsPointer = { kind: 'outside' };
  // The line runs on through the rows. How far they are below the track
  // depends on the layout, so it is measured while the line shows. Offsets
  // ignore any scale the host gives the player.
  let seekLineDepth = '10px';
  afterUpdate(() => {
    if (!trackStack) seekLineDepth = '10px';
    else if (seekPreview && preview.kind === 'pointer')
      seekLineDepth = `${
        trackStack.offsetTop + trackStack.offsetHeight -
        (progress.offsetTop + progress.clientTop + progress.clientHeight)
      }px`;
  });
  function previewOverRows(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    const { left, right, width } = progress.getBoundingClientRect();
    const x = event.clientX;
    rowsPointer =
      !width || x < left || x > right || rowsHidePreview(event)
        ? { kind: 'outside' }
        : { kind: 'on-track', position: (x - left) / width };
  }
  // A click seeks to the time the line shows.
  $: rowsSeek = seekPreview && preview.kind === 'pointer' && rowsPointer.kind === 'on-track';
  function seekFromRows(event: MouseEvent) {
    if (rowsSeek && rowsPointer.kind === 'on-track' && !rowsHandleClick(event))
      seekTo(rowsPointer.position);
  }
  function leaveRows() {
    rowsPointer = { kind: 'outside' };
  }
  function previewSeek(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    if (choice.kind === 'chosen') return;
    // The graph reports its own pointer moves, which bubble here.
    if (graphHandles(event)) return;
    const x = event.clientX;
    const y = event.clientY;
    if (markersHandle(event)) {
      pointer = { kind: 'on-marker', x, y };
      return;
    }
    const rect = progress.getBoundingClientRect();
    if (!rect.width) return;
    pointer = {
      kind: 'on-track',
      x,
      y,
      owner: 'track',
      position: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    };
  }

  // Only players with the seek preview or chapters listen for pointer
  // movement. A
  // resized track puts a different moment under the pointer, so the preview
  // waits for the next movement. The observer's first report is the size
  // the track already had, not a resize.
  type TrackSize =
    | { kind: 'awaiting-initial-size' }
    | { kind: 'measured'; width: number; height: number };
  type PreviewListener =
    | { kind: 'off' }
    | { kind: 'on'; resize: 'unsupported' | { observer: ResizeObserver; size: TrackSize } };
  function listenForPreview(node: HTMLElement, on: boolean) {
    const leave = () => {
      pointer = { kind: 'outside' };
    };
    let listener: PreviewListener = { kind: 'off' };
    const resized = () => {
      if (listener.kind !== 'on' || listener.resize === 'unsupported') return;
      const { width, height } = node.getBoundingClientRect();
      const { size } = listener.resize;
      if (size.kind === 'measured' && (size.width !== width || size.height !== height)) {
        pointer = { kind: 'awaiting-move' };
        rowsPointer = { kind: 'outside' };
      }
      listener.resize.size = { kind: 'measured', width, height };
    };
    const set = (next: boolean) => {
      if (next === (listener.kind === 'on')) return;
      const method = next ? 'addEventListener' : 'removeEventListener';
      node[method]('pointermove', previewSeek as EventListener);
      node[method]('pointerleave', leave);
      if (listener.kind === 'on' && listener.resize !== 'unsupported')
        listener.resize.observer.disconnect();
      if (!next) {
        listener = { kind: 'off' };
        pointer = { kind: 'outside' };
        return;
      }
      if (typeof ResizeObserver === 'undefined') {
        listener = { kind: 'on', resize: 'unsupported' };
        return;
      }
      const observer = new ResizeObserver(resized);
      listener = { kind: 'on', resize: { observer, size: { kind: 'awaiting-initial-size' } } };
      observer.observe(node);
    };
    set(on);
    return {
      update: set,
      destroy() {
        set(false);
        pointer = { kind: 'outside' };
      },
    };
  }

  /** Seeks to a point on the track, from 0 to 1. */
  function seekTo(fraction: number) {
    if (trackDisabled) return;
    progressSlider.focus();
    goto(scale.positionToTime(Math.max(0, Math.min(1, fraction))));
  }
  const handleProgressClick = (event: MouseEvent) => {
    if (markersHandle(event)) return;
    const progressRect = progress.getBoundingClientRect();
    seekTo((event.clientX - progressRect.left) / progressRect.width);
  };

  const handleProgressKeydown = (event: KeyboardEvent) => { 
    // Ignore marker keys and the slider event bubbling to the progress wrapper.
    if (event.target !== event.currentTarget) return;
    if (event.key === ' ') {
      if (jumpOptions.keyboard !== 'off' && !isLive() && !event.defaultPrevented &&
        !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey)
        toggleWithSpace(event);
      return;
    }
    if (trackDisabled) {
      return;
    }
    let timeOffset: number;
    // Appending events updates metadata on the next frame.
    const totalTime = overview?.durationMs ?? replayer.getMetaData().totalTime;
    const now = compressing ? playhead() : currentTime;
    switch (event.key) {
      case 'ArrowLeft':
        timeOffset = now - 5000;
        break;
      case 'ArrowRight':
        timeOffset = now + 5000;
        break;
      case 'Home':
        timeOffset = 0;
        break;
      case 'End':
        timeOffset = totalTime;
        break;
      default:
        return;
    }
    event.preventDefault();
    goto(Math.max(0, Math.min(totalTime, timeOffset)));
  };

  export const setSpeed = (newSpeed: number) => {
    let needFreeze = playingInUI;
    speed = newSpeed;
    if (needFreeze) {
      replayer.pause();
    }
    replayer.setConfig({ speed });
    if (needFreeze) {
      replayer.play(currentTime);
    }
  };

  export const toggleSkipInactive = () => {
    skipInactive = !skipInactive;
  };

  const updateMeta = () => {
    const nextMeta = replayer.getMetaData();
    // Prepending events changes the origin of offsets. Only the cached pre-playback time
    // needs rebasing.
    if (compressing && nextMeta.startTime !== meta.startTime) {
      const clock = replayClock();
      currentTime = displayedTime =
        clock.kind === 'positioned'
          ? clock.time
          : Math.max(0, currentTime + meta.startTime - nextMeta.startTime);
    }
    meta = nextMeta;
    recording = { events: replayer.events };
    timeline = updateTimeline(replayer.events, inactiveThreshold, compressing);
  };

  // Listens on the player's root even while the controls are hidden, so a
  // player inside a closed root still claims the keys pressed in it.
  $: bindRoot(playerElement);
  onDestroy(unbindRoot);

  // A liveMode-only update can leave the machine state unchanged. Refresh jump availability after the update.
  const setConfig = replayer.setConfig;
  const observedSetConfig: Replayer['setConfig'] = (config) => {
    setConfig.call(replayer, config);
    inactiveThreshold = replayer.config.inactivePeriodThreshold;
    live = isLive();
  };
  replayer.setConfig = observedSetConfig;
  onDestroy(() => {
    if (replayer.setConfig === observedSetConfig) replayer.setConfig = setConfig;
  });

  // The replay announces a recorded focus just before it moves focus, and
  // moves it only with triggerFocus on and a target that can take it.
  let replayFocusMoving = false;
  provideReplayFocus(() => replayFocusMoving);
  function noteReplayFocus(payload: unknown) {
    const { type, target } = payload as { type: MouseInteractions; target: Node };
    if (
      type !== MouseInteractions.Focus ||
      !replayer.config.triggerFocus ||
      typeof (target as HTMLElement).focus !== 'function'
    )
      return;
    replayFocusMoving = true;
    queueMicrotask(() => (replayFocusMoving = false));
  }

  onMount(() => {
    replayer.on('mouse-interaction', noteReplayFocus);
    replayer.on('annotation', handleAnnotation);
    replayer.on('event-cast', detectAnnotation);
    replayer.on('start', restoreCaptionOnSeek);
    isAdvancing = replayer.isPlaying() && !replayer.isStalled();
    playingInUI = replayer.isPlaying();
    speedState = replayer.speedService.state.value;
    live = isLive();
    replayer.on(
      'state-change',
      (states) => {
        live = isLive();
        replaySpeed = replayer.config.speed;
        playingInUI = replayer.isPlaying();
        const advancing = playingInUI && !replayer.isStalled();
        if (advancing !== isAdvancing) {
          isAdvancing = advancing;
          if (advancing) {
            loopTimer();
          } else {
            stopTimer();
          }
        }
        const { speed } = states as { speed?: SpeedMachineState };
        if (speed?.value && speedState !== speed.value) {
          speedState = speed.value;
        }
      },
    );
    replayer.on('finish', () => {
      finished = true;
      if (onPauseHook) {
        onPauseHook();
        onPauseHook = null;
      }
    });
    replayer.on('events-updated', updateMeta);

    if (autoPlay) replayer.play();
  });

  afterUpdate(() => {
    if (skipInactive !== replayer.config.skipInactive) {
      replayer.setConfig({ skipInactive });
    }
  });

  onDestroy(() => {
    replayer.off('mouse-interaction', noteReplayFocus);
    register(undefined);
  });

  onDestroy(() => {
    captionUpdatePending = false;
    replayer.off('annotation', handleAnnotation);
    replayer.off('start', restoreCaptionOnSeek);
    replayer.off('events-updated', updateMeta);
    replayer.off('event-cast', detectAnnotation);
    replayer.pause();
    stopTimer();
  });
</script>

<svelte:window
  on:keydown|capture={startKeyDispatch}
  on:keydown={handleWindowKeydown}
  on:keydown={dismissTimelineMarkersOnEscape}
/>

<style>
  .rr-controller.rr-controller--toolbar {
    background: var(--rr-surface);
    color: var(--rr-text);
  }
  .rr-controller--toolbar .rr-progress {
    background: color-mix(in srgb, var(--rr-text) 24%, var(--rr-surface));
    border-color: var(--rr-surface);
  }
  .rr-controller--toolbar .rr-inactive-period {
    color: color-mix(in srgb, var(--rr-text) 45%, var(--rr-surface));
  }
  .rr-controller--toolbar .rr-progress__step {
    background: color-mix(in srgb, var(--rr-accent) 55%, var(--rr-surface));
  }
  .rr-controller--toolbar .rr-progress__handler {
    background: var(--rr-accent);
  }
  .rr-controller--toolbar .rr-progress__slider:focus-visible {
    outline-color: var(--rr-focus);
  }

  .rr-controller {
    width: 100%;
    height: var(--rr-controller-height);
    background: #fff;
    display: flex;
    flex-direction: column;
    justify-content: space-around;
    align-items: center;
    border-radius: 0 0 5px 5px;
  }

  .rr-inactive-period {
    position: absolute;
    height: 50%;
    top: 25%;
    pointer-events: none;
    background: repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 5px);
  }
  .rr-timeline.rr-timeline--toolbar {
    --rr-timeline-inset: 12px;
    width: 100%;
    box-sizing: border-box;
    padding: 0 var(--rr-timeline-inset);
  }
  .rr-timeline {
    width: 80%;
    display: flex;
    align-items: center;
  }

  .rr-timeline.rr-timeline--markers {
    padding-bottom: calc(16px + var(--rr-marker-rows-depth, 0px));
  }
  .rr-timeline--tracks {
    --rr-selection-label-width: 76px;
    --rr-selection-plot-column: 2;
    display: grid;
    grid-template-columns: var(--rr-selection-label-width) minmax(0, 1fr);
    align-items: start;
  }
  .rr-timeline--tracks:not(.rr-timeline--toolbar) {
    --rr-selection-plot-column: 3;
    grid-template-columns: min(100px, 17%) var(--rr-selection-label-width) minmax(0, 1fr) min(100px, 17%);
  }
  .rr-timeline--tracks.rr-timeline--markers { padding-bottom: 0; }
  .rr-timeline--tracks .rr-progress {
    grid-column: var(--rr-selection-plot-column);
    grid-row: 1;
  }
  .rr-timeline--tracks .rr-timeline__time {
    grid-row: 1;
    width: auto;
  }
  .rr-timeline--tracks .rr-timeline__time:first-child { grid-column: 1; }
  .rr-timeline--tracks .rr-timeline__time:last-child { grid-column: 4; }
  .rr-timeline__selection-tracks {
    grid-column: var(--rr-selection-plot-column);
    grid-row: 2;
    position: relative;
    padding-top: 3px;
  }
  .rr-timeline--markers .rr-timeline__selection-tracks {
    margin-top: calc(16px + var(--rr-marker-rows-depth, 0px));
  }
  .rr-timeline__selection-tracks--seek :global(.rr-timeline-markers--track .rr-timeline-markers__rows-content:not(.rr-timeline-markers__rows-content--creatable)) {
    cursor: pointer;
  }
  .rr-timeline__selection-track {
    position: relative;
  }
  .rr-timeline__selection-label {
    position: absolute;
    right: 100%;
    width: var(--rr-selection-label-width);
    box-sizing: border-box;
    padding-right: 6px;
    overflow: hidden;
    color: var(--rr-muted, #6b6b80);
    font: 11px/18px system-ui, sans-serif;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .rr-timeline__selection-track,
  .rr-timeline__selection-label {
    box-shadow: 0 -1px var(--rr-subtle, #ededf0);
  }
  /* A row item's panel opens where the line's time would be. */
  .rr-timeline:has(.rr-timeline__selection-tracks :global(.rr-custom-event-container:hover)) .rr-progress > :global(.rr-seek-preview > .rr-seek-preview__box) {
    visibility: hidden;
  }
  .rr-timeline__selection-playhead {
    position: absolute;
    inset-block: 0;
    width: 1px;
    background: var(--rr-accent, rgb(73, 80, 246));
    pointer-events: none;
    z-index: 1;
  }
  @container (max-width: 440px) {
    .rr-timeline--tracks { --rr-selection-label-width: 64px; }
  }
  /* Chapter titles and markers above the track, chapters alone included. */
  .rr-timeline.rr-timeline--raised { padding-top: var(--rr-marker-above, 0px); }

  .rr-timeline__time {
    display: inline-block;
    width: 100px;
    text-align: center;
    color: #11103e;
  }

  .rr-timeline__entries {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    margin: 0;
  }

  .rr-progress {
    flex: 1;
    height: 12px;
    background: #eee;
    position: relative;
    border-radius: 3px;
    cursor: pointer;
    box-sizing: border-box;
    border-top: solid 4px #fff;
    border-bottom: solid 4px #fff;
  }

  /* The activity graph covers markers placed above the track while it
     shows, so it takes the clicks meant for seeking on it. The playhead and
     the seek preview stay over it. */
  .rr-progress :global(.rr-activity) {
    z-index: 2;
  }
  .rr-progress__handler {
    z-index: 3;
  }

  .rr-progress__slider {
    position: absolute;
    inset: -4px 0;
    pointer-events: none;
    border-radius: 3px;
  }
  .rr-progress__slider:focus-visible {
    outline: 2px solid rgb(73, 80, 246);
    outline-offset: 2px;
  }
  .rr-progress.disabled {
    cursor: not-allowed;
  }

  /* With the seek preview, a taller invisible band around the thin track takes
     hover and clicks, so the preview is easy to bring up. */
  .rr-progress--preview::before {
    content: '';
    position: absolute;
    inset: -10px 0;
  }
  /* The transparent target lets a click beside a marker seek at the playhead. */
  .rr-progress__handler--markers {
    pointer-events: none;
  }
  .rr-progress__handler-target {
    position: absolute;
    top: 2px;
    width: 20px;
    height: 20px;
    border-radius: 10px;
    transform: translate(-50%, -50%);
  }
  .rr-progress__step {
    height: 100%;
    position: absolute;
    left: 0;
    top: 0;
    background: #e0e1fe;
  }

  .rr-progress__handler {
    width: 20px;
    height: 20px;
    border-radius: 10px;
    position: absolute;
    top: 2px;
    transform: translate(-50%, -50%);
    background: rgb(73, 80, 246);
  }

  .rr-controller__btns {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
  }

  .rr-controller__btns button {
    width: 32px;
    height: 32px;
    display: flex;
    padding: 0;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 50%;
    cursor: pointer;
  }

  /* Jump labels such as "+3600s" are wider than an icon button. */
  .rr-controller__btns button.rr-controller__jump {
    width: auto;
    min-width: 32px;
    padding: 0 6px;
    border-radius: 16px;
  }

  .rr-controller__btns button:active {
    background: #e0e1fe;
  }

  .rr-controller__btns button.active {
    color: #fff;
    background: rgb(73, 80, 246);
  }

  .rr-controller__btns button:disabled {
    cursor: not-allowed;
  }
</style>

{#if showController}
  <div class="rr-controller" class:rr-controller--toolbar={toolbar.kind === 'compact'} style:--rr-controller-height={controllerHeight + 'px'} bind:this={controls} style:--rr-marker-depth={hasMarkerLayer || selectionMode.kind === 'tracks' ? `${markerDepth}px` : undefined} style:--rr-marker-rows-depth={hasMarkerLayer ? `${rowsDepth}px` : undefined} style:--rr-marker-above={hasMarkerLayer ? `${markerAbove}px` : undefined}>
    <div
      class="rr-timeline"
      role="group"
      aria-label="Replay timeline"
      class:rr-timeline--toolbar={toolbar.kind === 'compact'}
      class:rr-timeline--markers={hasMarkerRows}
      class:rr-timeline--tracks={selectionMode.kind === 'tracks'}
      class:rr-timeline--raised={hasMarkerLayer && markerAbove > 0}
    >
      {#if toolbar.kind === 'classic'}
        <span class="rr-timeline__time">{formatTime(displayedTime)}</span>
      {/if}
      <div
        class="rr-progress"
        class:disabled={trackDisabled}
        bind:this={progress}
        on:click={handleProgressClick}
        on:keydown={handleProgressKeydown}
        class:rr-progress--preview={seekPreview}
        use:listenForPreview={tracksPointer}
      >
        <div
          class="rr-progress__slider"
          bind:this={progressSlider}
          role="slider"
          tabindex="0"
          aria-label="Playback position"
          aria-keyshortcuts={jumpOptions.keyboard !== 'off' && !live ? 'Space' : undefined}
          aria-valuemin="0"
          aria-valuemax={Math.floor(duration / 1000) * 1000}
          aria-valuenow={accessibleTime}
          aria-valuetext={`${formatTime(accessibleTime)} of ${formatTime(duration)}`}
          aria-disabled={trackDisabled}
          on:keydown={handleProgressKeydown}
        />
        {#if timelineEntries.length}
          <ol class="rr-timeline__entries" aria-label="Timeline entries">
            {#each timelineEntries as entry}
              <li>
                {formatTime(entry.time)}{entry.end === undefined ? '' : ` to ${formatTime(entry.end)}`} · {entry.text}
              </li>
            {/each}
          </ol>
        {/if}
        <div
          class="rr-progress__step"
          style="width: {percentage}"
        />
        {#if seekPreview && preview.kind === 'pointer'}
          <SeekPreview
            time={scale.positionToTime(preview.position)}
            position={preview.position}
            below={seekLineDepth}
            showTime={seekPreviewMode === 'line-and-time'}
            title={titleAt(scale.positionToTime(preview.position), shownChapters)}
          />
        {/if}
        {#if compressing}
          {#each scale.spans.filter((span) => span.idle) as span}
            <div
              title="inactive period"
              class="rr-inactive-period"
              style:left={`${span.left * 100}%`}
              style:width={`${(span.right - span.left) * 100}%`}
              style:color={toolbar.kind === 'compact' ? undefined : inactiveColor}
            />
          {/each}
        {:else}
          {#each inactivePeriods as period}
            <div
              title="inactive period"
              style="width: {period.width};height: 4px;position: absolute;background: {inactiveColor};left:
              {period.left};"
            />
          {/each}
        {/if}
        {#if graph.kind === 'visible' && graphModule}
          <svelte:component this={graphModule.Component}
            {scale}
            samples={graph.samples}
            marks={graph.marks}
            navigationMarks={graph.navigationMarks}
            icons={toolbar.kind === 'compact' ? icons : {}}
            layers={visibleLayers}
            currentTime={displayedTime}
            container={playerElement}
            hoverEnabled={showController}
            seekable={!trackDisabled && !live}
            preview={seekPreview}
            interaction={graphInteraction}
            on:seek={(event) => goto(event.detail)}
            on:preview={({ detail }) => {
              // The graph clears only a preview it reported itself.
              if (detail.kind === 'at')
                pointer = { kind: 'on-track', position: detail.position, x: detail.x, y: detail.y, owner: 'graph' };
              else if (pointer.kind === 'on-track' && pointer.owner === 'graph')
                pointer = { kind: 'outside' };
            }}
            on:choose={({ detail }) => {
              if (detail.kind === 'chosen') {
                choice = { kind: 'chosen', timestamp: timeline.start + detail.time };
                pointer = { kind: 'outside' };
              } else {
                choice = { kind: 'none' };
                if (detail.reason === 'escape') progressSlider.focus();
              }
            }}
          />
        {/if}
        {#each markerSetting.kind === 'on' ? [] : customEvents as event}
          <div
            title={event.name}
            style="width: 10px;height: 5px;position: absolute;top:
            2px;transform: translate(-50%, -50%);background: {event.background};left:
            {event.position};"
          />
        {/each}
        {#if !modules.markers}
          {#each displayMarkers as marker}
            <CustomEventMarker
              dismissalVersion={timelineMarkerDismissalVersion}
              name={markerLabel(marker)}
              text={marker.text}
              background={timelineMarkerColor}
              position={`${markerPosition(marker.timeOffset)}%`}
              disabled={trackDisabled}
              on:seek={() => goto(marker.timeOffset)}
              on:focus-timeline={() => progressSlider.focus()}
            />
          {/each}
        {/if}
        {#if modules.markers && hasMarkerLayer}
          <div class="rr-progress__handler-target" style="left: {percentage}" aria-hidden="true" />
          <svelte:component this={modules.markers.Component}
            bind:coversCaptions={markerCaptionsCovered}
            bind:depth={rowsDepth}
            bind:above={markerAbove}
            chapterTitles={chapterTitleSettings?.timeline !== false}
            {currentChapter}
            markers={displayMarkers}
            positionOf={markerPosition}
            timeOf={markerTime}
            creatable={canCreateSelection && !trackDisabled && !live}
            adjustable={adjustPermissions}
            active={activeTimelineMarker}
            {selectionColor}
            defaultColor={timelineMarkerColor}
            hoverTime={pointerTime}
            on:select={({ detail }) => selectTimelineMarker(detail)}
            removable={removePermissions}
            renamable={renamePermissions}
            on:change={({ detail }) => changeTimelineMarker(detail.marker, detail.change)}
            on:create={({ detail }) => createSelection(detail)}
            on:remove={({ detail }) => removeItem(detail)}
            on:focus-timeline={() => progressSlider.focus()}
          />
        {/if}
        <div class="rr-progress__handler" class:rr-progress__handler--markers={hasMarkerLayer} style="left: {percentage}" />
      </div>
      {#if modules.markers && namedSelections.length}
        <div class="rr-timeline__selection-tracks" class:rr-timeline__selection-tracks--seek={rowsSeek} role="presentation" on:click={seekFromRows} bind:this={trackStack} bind:clientHeight={tracksDepth} on:pointermove={previewOverRows} on:pointerleave={leaveRows}>
          <div class="rr-timeline__selection-playhead" style:left={percentage} aria-hidden="true" />
          {#each namedSelections as { track, color, markers } (track.id)}
            {@const onCreate = creatingTracks.includes(track) ? track.onCreate : undefined}
            {@const canEdit = !!track.onChange && !live}
            <div class="rr-timeline__selection-track" data-rr-selection-track={track.id}>
              <span class="rr-timeline__selection-label" aria-hidden="true" title={track.label}>{track.label}</span>
              <svelte:component this={modules.markers.Component}
                trackLabel={track.label}
                bind:coversCaptions={trackCaptionsCovered[track.id]}
                {markers}
                positionOf={markerPosition}
                timeOf={markerTime}
                creatable={!!onCreate}
                adjustable={{ external: false, selection: canEdit && canUseSelectionTracks }}
                renamable={{ external: false, selection: canEdit }}
                removable={{ external: false, selection: !!track.onRemove }}
                active={{ kind: 'none' }}
                defaultColor={color}
                selectionColor={color}
                hoverTime={{ kind: 'away' }}
                on:select={({ detail }) => selectTimelineMarker(detail)}
                on:change={({ detail }) => changeTimelineMarker(detail.marker, detail.change, track)}
                on:create={({ detail }) => createSelection(detail, onCreate)}
                on:remove={({ detail }) => track.onRemove?.({ id: detail.id })}
                on:focus-timeline={() => progressSlider.focus()}
              />
            </div>
          {/each}
        </div>
      {/if}
      {#if toolbar.kind === 'classic'}
        <span class="rr-timeline__time">{formatTime(duration)}</span>
      {/if}
    </div>
    {#if toolbar.kind === 'compact' && modules.toolbar}
      <svelte:component this={modules.toolbar}
        bind:visible={toolbarVisible}
        recordingStartTime={toolbar.recordingStartTime}
        jumpButtons={jumpOptions.buttons}
        jumpShortcuts={jumpOptions.keyboard !== 'off' && !live}
        download={downloads}
        startedAt={meta.startTime}
        {recordingTimeZone}
        controls={controlVisibility}
        {icons}
        {seconds}
        {fullscreen}
        container={playerElement}
        currentTime={displayedTime}
        totalTime={duration}
        playing={playingInUI}
        canJump={!live}
        hasActivity={activityPanel}
        bind:activityVisible
        bind:layers
        {allowedLayers}
        {hasCaptions}
        {markerKinds}
        selectionLabel={selectionOption ? selectionOption.label ?? 'Selection' : undefined}
        selections={showSelections}
        on:selections={(event) => (showSelections = event.detail)}
        {kindSwitches}
        chapters={toolbarChapters}
        {currentChapter}
        speed={replaySpeed}
        {speedOption}
        captions={showCaptions}
        markers={showMarkers}
        bind:skipInactive
        on:toggle={toggle}
        on:fullscreen={() => dispatch('fullscreen')}
        on:download={downloadRecording}
        on:speed={(event) => setSpeed(event.detail)}
        on:captions={(event) => (showCaptions = event.detail)}
        on:markers={(event) => (showMarkers = event.detail)}
        on:kind={(event) => showKind(event.detail.key, event.detail.shown)}
        on:chapter={(event) => { const chapter = chapterByKey(event.detail); if (chapter) selectTimelineMarker(chapter); }}
        on:focus-timeline={() => progressSlider.focus()}
        on:remove-chapter={(event) => { const chapter = chapterByKey(event.detail); if (chapter) onRemove?.({ id: chapter.id }); }}
        on:jump={(event) => jump(event.detail < 0 ? -1 : 1)}
      />
    {:else}
    <div class="rr-controller__btns">
      <button type="button" data-rr-play aria-label={playingInUI ? 'Pause' : 'Play'}
        aria-keyshortcuts="Space" on:click={toggle}>
        {#if playingInUI}
          <svg
            class="icon"
            viewBox="0 0 1024 1024"
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            xmlns:xlink="http://www.w3.org/1999/xlink"
            width="16"
            height="16"
          >
            <path d={pauseBars + pauseCutouts} />
          </svg>
        {:else}
          <svg
            class="icon"
            viewBox="0 0 1024 1024"
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            xmlns:xlink="http://www.w3.org/1999/xlink"
            width="16"
            height="16"
          >
            <path
              d="M170.65984 896l0-768 640 384zM644.66944
              512l-388.66944-233.32864 0 466.65728z"
            />
          </svg>
        {/if}
      </button>
      {#if jumpOptions.buttons === 'on'}
      <button
        type="button"
        class="rr-controller__jump"
        data-rr-jump="-1"
        aria-label={`Back ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`}
        aria-keyshortcuts={jumpOptions.keyboard !== 'off' && !live ? 'ArrowLeft' : undefined}
        title={`Back ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`}
        disabled={live}
        on:click={() => jump(-1)}
      >−{seconds}s</button>
      <button
        type="button"
        class="rr-controller__jump"
        data-rr-jump="1"
        aria-label={`Forward ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`}
        aria-keyshortcuts={jumpOptions.keyboard !== 'off' && !live ? 'ArrowRight' : undefined}
        title={`Forward ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`}
        disabled={live}
        on:click={() => jump(1)}
      >+{seconds}s</button>
      {/if}
      {#each speedOption as s}
        <button
          class:active={s === speed && speedState !== 'skipping'}
          on:click={() => setSpeed(s)}
          disabled={speedState === 'skipping'}
        >
          {s}x
        </button>
      {/each}
      {#if timeline.hasCaptions}
        <button
          type="button"
          class:active={showCaptions}
          aria-label="CC captions"
          aria-pressed={showCaptions}
          title={showCaptions ? 'Hide captions' : 'Show captions'}
          on:click={() => (showCaptions = !showCaptions)}
        >
          CC
        </button>
      {/if}
      <Switch
        id="skip"
        bind:checked={skipInactive}
        disabled={speedState === 'skipping'}
        label="skip inactive"
      />
      <button on:click={() => dispatch('fullscreen')}>
        <svg
          class="icon"
          viewBox="0 0 1024 1024"
          version="1.1"
          xmlns="http://www.w3.org/2000/svg"
          xmlns:xlink="http://www.w3.org/1999/xlink"
          width="16"
          height="16"
        >
          <defs>
            <style type="text/css">
            </style>
          </defs>
          <path
            d="M916 380c-26.4 0-48-21.6-48-48L868 223.2 613.6 477.6c-18.4
            18.4-48.8 18.4-68 0-18.4-18.4-18.4-48.8 0-68L800 156 692 156c-26.4
            0-48-21.6-48-48 0-26.4 21.6-48 48-48l224 0c26.4 0 48 21.6 48 48l0
            224C964 358.4 942.4 380 916 380zM231.2 860l108.8 0c26.4 0 48 21.6 48
            48s-21.6 48-48 48l-224 0c-26.4 0-48-21.6-48-48l0-224c0-26.4 21.6-48
            48-48 26.4 0 48 21.6 48 48L164 792l253.6-253.6c18.4-18.4 48.8-18.4
            68 0 18.4 18.4 18.4 48.8 0 68L231.2 860z"
          />
        </svg>
      </button>
    </div>
    {/if}
  </div>
{/if}
