# rrweb-player

## Overview

Use this package to get a feature-rich playback UI out of the box; if you want to build your own UI use the [@rrweb/replay](../../packages/replay/README.md) package.

This is the same replayer used in the [cloud dashboard](https://app.rrweb.com/), if you want to try out a replay of your website, you can sign up and make a quick recording using the 'Test record any webpage' bookmarklet.

## How is this different from `new Replayer()`?

`new Replayer()` is from the more foundational [@rrweb/replay](../../packages/replay/README.md) package, which renders and rebuilds an rrweb event stream within an iframe. This package builds on that to provide UI in the form of play/pause controls and a timeline using the [Svelte](https://svelte.dev/) UI framework. The similar naming is unfortunate, and we aim to fix that in a future major version.

## Installation

### 1) Bundler / npm (Recommended)

```shell
npm install rrweb-player
```

```js
import rrwebPlayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';
```

Import the compact toolbar from `rrweb-player/toolbar` and pass it in
`modules` when you enable `features.toolbar` or use the download menu.

```js
import { toolbar } from 'rrweb-player/toolbar';

new rrwebPlayer({
  target: document.body,
  modules: { toolbar },
  props: { events, features: { toolbar: true } },
});
```

The browser builds below include the toolbar, activity graph and markers.

Import the activity graph separately and pass it in `modules` when you
enable `features.timeline.activityGraph`.

```js
import { activityGraph } from 'rrweb-player/activity-graph';

new rrwebPlayer({
  target: document.body,
  modules: { activityGraph },
  props: { events, features: { timeline: { activityGraph: true } } },
});
```

Import markers separately and pass them in `modules` when you enable
`features.timeline.markers`, `selection` or `selectionTracks`.

```js
import { markers } from 'rrweb-player/markers';

new rrwebPlayer({
  target: document.body,
  modules: { markers },
  props: {
    events,
    features: {
      timeline: {
        markers: { items: [{ id: 'a', timeOffset: 4200, text: 'Checkout' }] },
      },
    },
  },
});
```

Captions and recorded timeline markers are built into the player. With the
markers import, recorded markers that sit close together share a stack.

### 2) Browser Without Bundler (ESM)

```html
<link
  rel="stylesheet"
  href="https://cdn.rrweb.com/rrweb-player/current/style.css"
/>
<script type="module">
  import rrwebPlayer from 'https://cdn.rrweb.com/rrweb-player/current/rrweb-player.js';
</script>
```

Use `current` for the latest stable release, or pin an exact version such as
`https://cdn.rrweb.com/rrweb-player/2.0.0/rrweb-player.js` for immutable
production URLs. See the [CDN assets docs](https://rrweb.com/docs/cloud/cdn-assets)
for the full URL shape and catalog.

### 3) Legacy Direct `<script>` Include (UMD fallback)

Use this only for compatibility with non-module environments.

```html
<link
  rel="stylesheet"
  href="https://cdn.rrweb.com/rrweb-player/current/style.css"
/>
<script src="https://cdn.rrweb.com/rrweb-player/current/rrweb-player.umd.cjs"></script>
```

## Usage

```js
new rrwebPlayer({
  target: document.body, // customizable root element
  props: {
    events,
  },
});
```

## Options

| key                 | default          | description                                                                                                       |
| ------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| events              | []               | the events for replaying                                                                                          |
| width               | 1024             | the width of the replayer                                                                                         |
| height              | 576              | the height of the replayer                                                                                        |
| maxScale            | 1                | the maximum scale of the replayer (1 = 100%), set to 0 for unlimited                                              |
| autoPlay            | true             | whether to autoplay                                                                                               |
| clickToPlay         | false            | whether a click on the replay plays or pauses it                                                                  |
| showPlayOverlay     | false            | whether the replay shows centered playback controls on hover                                                      |
| speed               | 1                | The default speed to play at                                                                                      |
| speedOption         | [1, 2, 4, 8]     | speed options in UI                                                                                               |
| showCaptions        | true             | display timed captions from annotation events; viewers can toggle them with CC                                    |
| showController      | true             | whether to show the controller UI                                                                                 |
| timelineMarkerColor | rgb(73, 80, 246) | color of timeline markers when `features.timeline.markers.color` is unset                                         |
| tags                | {}               | customize the custom events style with a key-value map                                                            |
| inactiveColor       | #D4D4D4          | Customize the color of inactive periods indicator in the progress bar with a valid CSS color string.              |
| ...                 | -                | all the [rrweb Replayer options](https://github.com/rrweb-io/rrweb/blob/main/guide.md#options-1) will be bypassed |

## Playback controls

These features are off unless you turn them on, so upgrading changes nothing
for an existing player.

- `features.jump` adds back and forward buttons that jump by `seconds`
  (default 10). Its `keyboard` option lets the left and right arrows jump and
  Space play or pause: `'player'` while focus is in the player, or `'page'`
  from anywhere on the page when this is the only visible player with page
  shortcuts. Inputs, sliders, dialogs and other players keep their arrow keys,
  and buttons, links and other controls keep Space. These keys need the
  controller.
- The `clickToPlay` prop lets a click on the replay play or pause it, with or
  without the controller. A drag does not count as a click.
- The `showPlayOverlay` prop shows Play over a paused replay on hover or on a
  touch screen. During playback it shows Pause when the controller's playback
  button is hidden.

```js
const player = new rrwebPlayer({
  target: document.body,
  props: { events, features: { jump: { seconds: 5, keyboard: 'player' } } },
});

const unsubscribe = player.addEventListener(
  'ui-jump',
  ({ fromMs, toMs, source }) => {
    console.log(fromMs, toMs, source);
  },
);
player.jump('forward');
player.$set({ features: { jump: { seconds: 15 } } });
unsubscribe();
```

`player.jump()` works whether or not the buttons are shown. Jump events give
replay offsets in milliseconds and name the source: `'button'`,
`'keyboard'` or `'api'`. Jumps are ignored during live replay. While the
replay is stalled, a jump moves the position it resumes from.

### Timeline

`features.timeline` groups the timeline options. Each one is off unless you
set it.

`compressInactive` shrinks inactive periods so that together they take at
most `maxIdleShare` of the timeline's width. The share defaults to `0.2` and
accepts `0.001` to `1`; `true` uses the default. Without it the timeline stays
linear.

```js
new rrwebPlayer({
  target: document.body,
  props: {
    events,
    features: {
      timeline: { compressInactive: { maxIdleShare: 0.25 }, seekPreview: true },
    },
  },
});
```

The timeline draws compressed periods as hatched bands in `inactiveColor`, or
in a shade of the toolbar's text color with the toolbar. That includes the
inactivity after the last interaction. Markers, the playhead and seeking use
the same mapping, while playback time, progress events and `goto()` stay in
recording time. When no part of the recording counts as active, the timeline
stays linear.

`seekPreview: true` shows a dashed line and the time a click would seek to,
while a mouse or pen is over the timeline. It follows the same mapping as the
timeline, compression included. `seekPreview: { time: false }` shows the line
without the time, for embeds where the recording's timing is beside the point.
The line also follows the pointer over named selection tracks. A click there
seeks too, except on an item or on a track where it marks a point.

### Toolbar

`features.toolbar: true` replaces the classic button row with a compact
toolbar. It is off unless you turn it on.

- Play or pause, the jump buttons when `features.jump` is set, and the
  current and total time.
- A speed panel with a slider over the `speedOption` range and a button for
  each `speedOption` value.
- A settings panel with Skip inactive and, when the recording has captions,
  a Captions switch that starts in the state `showCaptions` gives it.
- A Timeline activity panel, shown when there is an activity graph or
  markers. It has the activity graph switches and a Timeline markers switch,
  with a switch for each kind of marker under it when there are several (see
  Kinds of markers).
- Fullscreen.

The panels open on hover and stay open on click. They keep keyboard focus,
including inside a shadow root, and close with Escape.

Four CSS custom properties on the mounting element set the toolbar's colors:
`--rrweb-player-surface`, `--rrweb-player-text`, `--rrweb-player-accent` and
`--rrweb-player-focus-ring`. The player background, borders, the timeline
track, pill backgrounds and muted text are mixed from the surface and text
colors, and the playhead, progress and switches use the accent. A dark surface
with light text therefore gives a fully dark toolbar.

```css
.customer-replay {
  --rrweb-player-accent: #0b7a75;
  --rrweb-player-focus-ring: #f2a900;
}
```

Hovering or focusing the time shows when the recording started in the
viewer's local time. Set `recordingTimeZone` to the recorded user's IANA time
zone, such as `'America/New_York'`, to show their local time as well. Pass
`features: { toolbar: { recordingStartTime: false } }` to leave this popup
out. The time then stays a plain readout that keyboard focus skips.

`features.download` adds a Download menu to the toolbar. Its rrweb events
(JSON) item saves the events the player holds, including any appended since it
loaded, as `rrweb-<start time>.json`. Pass `{ fileName }` to name the file, or
`{ json: false }` to leave the item out.

Add your own downloads, such as a video or a screenshot your server renders,
with `links`. Each link has a `label`, an `href` and an optional `description`,
and opens in a new tab. The menu lists only `http`, `https` and `blob` URLs.
The Download button appears when the menu has at least one item.

```js
features: {
  toolbar: true,
  download: {
    links: [
      { label: 'Video (MP4)', href: 'https://example.com/recording.mp4' },
    ],
  },
},
```

Two props adjust the toolbar. Neither does anything without it.

- `controls` leaves out the controls set to `false`: `play`, `jump`, `time`,
  `speed`, `activityGraph`, `settings`, `download` and `fullscreen`.
  The time control also includes the chapter picker. The toolbar row collapses
  when all its controls are hidden.
- `icons` replaces built-in icons. Each entry is a function that receives
  `{ name, seconds, document }` and returns an SVG element. The names are
  `play`, `pause`, `jump-back`, `jump-forward`, `speed`, `activityGraph`,
  `settings`, `download`, `enter-fullscreen` and `exit-fullscreen`, plus
  `click` and `navigation` for the activity graph's marks. Create the SVG with
  `document`, which may be the player's own, and give it a size: the built-in
  icons are 16 pixels.

```js
new rrwebPlayer({
  target: document.body,
  props: {
    events,
    features: { toolbar: true, jump: {} },
    controls: { settings: false },
    icons: {
      play: ({ document }) => {
        const svg = document.createElementNS(
          'http://www.w3.org/2000/svg',
          'svg',
        );
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.innerHTML = '<path d="M8 5v14l11-7z" />';
        return svg;
      },
    },
  },
});
```

Both can be changed later with `player.$set`.

The built-in toolbar icons come from [Lucide](https://lucide.dev) (ISC
license, see `LICENSE-lucide`).

### Activity graph

`features.timeline.activityGraph` draws an activity graph over the timeline.
It is off unless you set it; `true` offers every layer.

```js
new rrwebPlayer({
  target: document.body,
  props: {
    events,
    features: {
      toolbar: true,
      timeline: { activityGraph: { layers: ['clicks', 'inputs'] } },
    },
  },
});
```

The graph appears while the pointer is over the timeline or the controls. Three
stacked bands show input events, scroll distance and pointer movement, each
scaled to its own peak, and a lane marks each click with a dot and each page
load at a new URL with a hollow dot. A page load is a Meta event whose URL differs from the one
before it. rrweb records periodic checkouts the same way, so a reload that
keeps the URL is not marked. A single-page app changes its URL without a Meta
event, so its route changes show at the next checkout, if at all. A click on the graph
seeks the replay, and so do the arrow keys followed by Enter. With
`timeline.seekPreview`, the seek preview runs across the graph. The graph
uses the same scale as the timeline, compression included.

`layers` limits the layers to `inputs`, `scroll`, `mouse`, `clicks` and
`navigation`, all five by default. With `features.toolbar`, a Timeline
activity panel lets the viewer hide the graph or any recorded layer.
`controls: { activityGraph: false }` leaves that panel out, and
`icons.activityGraph` replaces its icon. With the toolbar, `icons.click` and
`icons.navigation` replace the click and navigation dots on the graph and in
the panel, for example with a pointer or a page icon. Marks close together
share one icon. An icon of about 12 pixels fits the lane.

#### Show activity while replay events load

When you pass a complete recording, set `activityGraph: true` to build the
graph from its events. If you load events in chunks, use the named export
`createActivityOverview(events)` from `rrweb-player/activity-graph` to build a JSON overview from the complete
recording in timestamp order. Serve the overview with the first chunk.

```js
const player = new rrwebPlayer({
  target: document.body,
  props: {
    events: firstChunk,
    autoPlay: false,
    features: { timeline: { activityGraph: { overview } } },
  },
});

player.getReplayer().addStallController(stallController);
```

Include the recording's original first event in `firstChunk` so the overview
and the replay use the same time origin. The overview sets the full duration
and activity graph from the start. If you enable inactivity compression, the
overview's idle periods set the compressed scale. Provide a new overview object
when its activity changes.

Use your source's stall controller to load the replay data when a viewer
seeks into an unloaded range. Add the events with `player.addEvent(event)`
and call `player.getReplayer().clearStall()` once that range can play.

## Captions and timeline markers

Use `record.addAnnotation()` to add captions and timeline markers. Captions are
shown by default; set `showCaptions: false` to hide them initially. Viewers can
toggle them with CC.

```js
record.addAnnotation({ type: 'caption', text: 'Click Save.' });
record.addAnnotation({
  type: 'timelineMarker',
  text: 'Saving also creates a default workspace.',
});
record.addAnnotation({ type: 'caption', text: '' });
```

Captions persist until replaced or cleared with `''` or `false`.
`features.timeline.markers.color`, or the older `timelineMarkerColor` prop,
sets annotation marker colors independently of custom event `tags`. Text is
plain text; HTML is not interpreted.

Tab to the playback position slider to seek with the arrow keys in five-second
steps, or use Home/End to jump to the start/end.

See the [annotation recipe](../../docs/recipes/annotations.md)
for replay callbacks, keyboard interactions, seeking, and TypeScript usage.

## Your own timeline markers

`features.timeline.markers` adds point markers without changing the recording.
They use the same panels, grouping and selection behavior as recorded
`timelineMarker` annotations. Captions and custom-event tags remain independent.

```ts
import rrwebPlayer, { type TimelineMarker } from 'rrweb-player';
import { markers } from 'rrweb-player/markers';

let items: TimelineMarker[] = [
  {
    id: 'action:42',
    timeOffset: 4200,
    label: 'Step 2',
    text: 'Opened the settings panel',
    color: '#f59e0b',
  },
];
const player = new rrwebPlayer({
  target: document.getElementById('replay')!,
  modules: { markers },
  props: {
    events,
    features: {
      timeline: {
        markers: {
          color: '#4950f6',
          items,
          active: null,
          onSelect(selection) {
            if (selection.source !== 'external') return;
            selection.preventDefault();
            // The application can also select evidence or update its sidebar here.
            player.goto(Math.max(0, selection.timeOffset - 300), true);
          },
        },
      },
    },
  },
});

// Replace the external collection whenever analysis arrives or is regenerated.
player.setTimelineMarkers(items);
player.setActiveTimelineMarker('action:42'); // highlight only; does not seek
player.setActiveTimelineMarker(null);
player.setTimelineMarkers([]); // recorded annotations remain visible
```

`TimelineMarker` has `id`, `timeOffset`, and `text`, with optional `label` and
`color`. Offsets are **milliseconds from the recording start**, the same origin
as `goto()` and `getMetaData().startTime`. They are not absolute timestamps or
seconds. Negative and nonfinite offsets are rejected. Positions and default
seeks clamp to the recording boundaries, including zero-duration recordings;
the selection payload retains the original offset. Markers past the current end
remain stored, so their positions update if more recorded events arrive.

IDs must be nonempty strings unique within one player's external collection.
Reusing an ID updates that marker; omitting an ID removes it. The setter replaces
the whole collection, validates it before applying changes, and copies its
values. Duplicate IDs or invalid fields throw `TypeError` without changing the
current collection. Mutating an input object later has no effect. Use another
replacement to add, update, or remove markers. The public player's
`$set()` with a new `features.timeline.markers` object follows the same
synchronous validation and copying, and resets the active marker to that
object's `active`. Passing the same object again keeps what the setters
changed since. Removing the active marker clears its highlight. An unknown active ID has no visible effect. Applications with
multiple marker producers should combine their lists and namespace their IDs.

`label` defaults to "Timeline marker" and names the button/panel. `text` is the
panel content. Both are plain text. `color` is a CSS color and falls back to
`markers.color`, then `timelineMarkerColor`. An active external marker stands taller than the others and gets
`aria-current`. The application decides which ID is
active, including any narration lead-in, using its existing playback listeners.

`onSelect` receives a `TimelineMarkerSelection`: the marker fields,
`source` (`'recorded'` or `'external'`), `defaultPrevented`, and `preventDefault()`.
Recorded IDs are opaque and scoped separately from external IDs; they remain
stable for each occurrence of the same recorded event object during this player's
lifetime. Repeated event references remain separate markers. Treat
`(source, id)` as the identity. Selection runs synchronously before seeking.
Without cancellation, selecting either source seeks to its exact offset and
preserves play/pause state. Call `preventDefault()` synchronously to replace
that action; returning a value or a Promise does not cancel it.

The player groups points less than 9 pixels from the first point of each group,
recalculating on resize. Markers follow the timeline's mapping, so with
`compressInactive` they sit where the compressed timeline draws their time.
The toolbar's Timeline markers switch hides every marker, and the switches
under it hide one kind each; its Captions switch hides captions only. With `features.timeline.markers` set, recorded custom events show as
markers too, labelled with their tag and colored by `tags`; without it they
stay small bars. Markers hang just below the track, clear of the activity
graph and its click marks above it. A stack of up to three shows each as a thin tick
side by side, in its own color; a larger stack shows two and counts the rest,
as in "+3". The active marker is always among the ticks shown and stands
taller. Hovering a stack shows its list, with a button for every member and the
current one labelled Current, so the pointer can move up and pick one. Keyboard
focus on a stack shows a summary; Enter or a click opens the list with focus on
its first member. Picking one closes the list and returns focus to the stack; a
single marker plays at once. Tab navigates the buttons, Enter/Space selects,
and Escape dismisses the panel and returns focus to the tick. Long lists scroll, and so does a long preview: with a marker focused, the up
and down arrows, Page Up, Page Down, Home and End scroll its preview. Recorded and external markers can share groups,
but replacing external markers never removes recorded annotations or alters the
recording's event order or evidence indexes. The player does not turn markers
into captions, infer narration steps, or store application evidence links.

The `--rrweb-player-tooltip` custom property on the mounting element sets the
marker panel's background, #242936 by default. A translucent color, such as
`rgba(36, 41, 54, 0.8)`, shows the page blurred behind the panel. The text
stays white, so keep the color dark.

### Range markers, and viewers adding markers

A marker with an `endOffset` covers a section of the recording instead of a
point: a bar from `timeOffset` to `endOffset`, in rows below the point markers,
with its `text` along the bar. Each range takes the first row it fits in, so
ranges that overlap sit in rows of their own, and the controls grow by a row
each time one is needed, up to four rows; further rows scroll. Clicking a range selects it like a point marker.

Set `onMarkerChange` to let viewers adjust your markers:

- Dragging either end of one of your range markers moves that end, and
  dragging its bar slides the whole range with the pointer. On a compressed
  timeline its duration then follows the stretch it covers.
- The edit button in one of your markers' panels, above the trash can, or F2
  on the focused marker, turns its text into a field. The checkmark that takes
  the edit button's place, Enter or leaving the field reports a `rename`
  change with the new text, and Escape keeps the old one.

The player only reports the change: an `adjust` change carries the new ends
in whole milliseconds, and a `rename` change the new `text`. Update the
marker yourself:

```ts
onMarkerChange(change) {
  items = items.map((marker) =>
    marker.id !== change.id
      ? marker
      : change.type === 'rename'
        ? { ...marker, text: change.text }
        : { ...marker, timeOffset: change.timeOffset, endOffset: change.endOffset },
  );
  player.setTimelineMarkers(items);
},
```

While a drag lasts, the bar itself follows the pointer, and a line from each
end runs up through the track with the time it stands for.

One of your markers can opt out of each edit: `movable: false` keeps viewers
from moving or resizing it, `renamable: false` from renaming it, and
`removable: false` from removing it with `onRemove`. They can still select it.
Range markers themselves are reachable and selectable by keyboard like point
markers.

### Selection

`features.timeline.selection` lets viewers select points and sections of the
recording, for example to tag where a user struggled. It works on its own,
with or without `markers`:

- A click in the lane below the track adds a point there, and M adds
  one at the playhead while focus is in the player.
- Dragging in the lane selects a section.

A selection lane shows below the track even before anything is selected.
Hovering it tints it, and its tooltip says what a drag or a click
there does. Use the scrubber to seek. The
player reports each selection to `onCreate` in whole milliseconds. A point
has no `endOffset`. Give it an ID and text and pass it back in `selection.items`.
Selections have their own IDs, color, label and toolbar switch.

```ts
let items: TimelineMarker[] = [];
const selection = {
  label: 'Friction',
  color: '#f5a524',
  onCreate({ timeOffset, endOffset }: TimelineSelection) {
    items = [
      ...items,
      { id: crypto.randomUUID(), text: 'Friction', timeOffset, endOffset },
    ];
    player.$set({
      features: { timeline: { selection: { ...selection, items } } },
    });
  },
};
const player = new rrwebPlayer({
  target: document.body,
  modules: { markers },
  props: { events, features: { timeline: { selection } } },
});
```

Hiding selections also turns off creation. To display saved selections without
allowing new ones, pass `selection.items` and omit `onCreate`. Use
`selection.onChange` for adjustments and renames, and `selection.onRemove`
for removals. Apply those edits to your saved items. Marker callbacks apply
only to markers.

### Named selection tracks

Set `features.timeline.selectionTracks` to show separate rows for your data.
The array sets the row order, and each track requires a `label`. A nonempty
array automatically adds a left-hand column for the labels. The labels stay
visible while the tracks are shown. All rows share the scrubber's time scale.
Offsets are milliseconds from recording start.

```ts
features: {
  toolbar: true,
  timeline: {
    selectionTracks: [
      {
        id: 'pages',
        label: 'Page views',
        items: [{ id: 'cart', text: 'Cart', timeOffset: 2000, endOffset: 6000 }],
      },
      {
        id: 'errors',
        label: 'Errors',
        items: [{ id: 'timeout', text: 'Payment timed out', timeOffset: 5000 }],
      },
      {
        id: 'notes',
        label: 'Notes',
        items: notes,
        onCreate: createNote,
        onChange: updateNote,
        onRemove: removeNote,
      },
    ],
  },
}
```

In this example, `notes` and the three callbacks belong to your application.
Apply each change to your saved items and pass the updated tracks to the
player. Viewers can click Page views and Errors to seek. The callbacks enable
creation, editing, and removal in Notes. Click to add a point in Notes, or drag to select a range. When a track has
`onChange`, drag a point to move it or drag one of its handles to stretch it
into a range. Press M to add a point at the playhead in the
focused track with `onCreate`. When only one track has `onCreate`, M can target
that track from the scrubber.

Track IDs must be unique within the player. Item IDs must be unique within
their track. If you also pass `selection`, `selectionTracks` takes precedence.
An empty array hides the tracks and their label column.

### Kinds of markers

Give your markers a `kind` and describe each kind in `markers.kinds`. Each kind
gets its own switch under Timeline markers in the toolbar's Timeline activity
panel, with a swatch in its color and shape, and its label and color apply to
its markers unless they set their own:

```ts
features: {
  toolbar: true,
  timeline: {
    markers: {
      kinds: {
        chapter: { label: 'Chapters', display: 'chapter' },
        pageview: { label: 'Page views', color: '#378add', display: 'dot' },
        error: { label: 'Errors', color: '#e24b4a', hidden: true },
      },
      items: [
        { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 40000, text: 'Browse' },
        { id: 'p1', kind: 'pageview', timeOffset: 1200, text: '/pricing' },
        { id: 'e1', kind: 'error', timeOffset: 18000, text: 'TypeError' },
      ],
    },
  },
},
```

`display` sets how a kind's markers are drawn:

- `tick`, the default: a thin tick below the track.
- `dot`: a small circle, so the kind reads apart from ticks by shape.
- `chapter`: the kind's range markers part the track into segments, each
  titled above its segment. A title is cut short to its segment and left out
  when the segment is too narrow to read it, and the current chapter's title
  is bold. The segment under the pointer thickens, and the seek
  preview names it. With `seekPreview: { time: false }`, the seek preview shows
  the chapter name alone. With `features.toolbar`, the name of the chapter being
  played shows beside the time; it opens a list of the chapters, and picking
  one goes to its start (through `onSelect`, like any marker), playing or
  paused as before. With `onRemove`, Delete or the trash can in that list
  removes a chapter. Viewers cannot drag chapters. Segments take the track's
  own colors, so a chapter kind's `color` shows only in its switch.

`features.timeline.markers.chapterTitles` turns either place a chapter's name
shows off on its own: `{ toolbar: false }` leaves the name out of the toolbar,
and `{ timeline: false }` leaves the titles off the timeline.

`placement` sets where a kind's point markers sit: `below` the track (the
default), on the `track`, centered on its line, `above` it, or in the first row
of range markers (`ranges`), for example to keep the points and sections a viewer
tags together. Markers above the track share that space with the activity
graph and the seek preview, which cover them while they show. Markers stack
only with others in the same place. A point in the first range row keeps its
spot there, and a range that would cover it takes a row below.

`features.timeline.markers.placement` takes the same values and places every
point marker whose kind sets no `placement`, including Notes and Custom events.

`hidden: true` starts a kind switched off in the toolbar; without the toolbar
every kind shows. Markers without a known kind, and recorded notes, are Notes,
and recorded custom events are Custom events. The switches for each kind show
when there is more than one kind. Markers of
different kinds less than 9 pixels apart still share a stack.

### Removing markers

Set `onRemove` to let viewers remove your markers. A viewer presses Delete or
Backspace on a focused marker, or clicks Remove in its panel. Recorded markers
always stay. The player reports the marker's ID; drop the marker
yourself:

```ts
onRemove({ id }) {
  items = items.filter((marker) => marker.id !== id);
  player.setTimelineMarkers(items);
},
```

## Methods on the rrwebPlayer component

```ts
addEventListener(event: string, handler: (params: any) => unknown): () => void;
```

```ts
addEvent(event: eventWithTime): void;
```

```ts
getMetaData() => {
    startTime: number;
    endTime: number;
    totalTime: number;
}
```

```ts
getReplayer() => Replayer;
```

```ts
getMirror() => Mirror;
```

Toggles between play/pause

```ts
toggle();
```

Sets speed of player

```ts
setSpeed(speed: number)
```

Turns on/off skip inactive

```ts
toggleSkipInactive();
```

Triggers resize, do this whenever you change width/height

```ts
triggerResize();
```

Plays replay

```ts
play();
```

Pauses replay

```ts
pause();
```

Go to a point in time and pause or play from then

```ts
goto(timeOffset: number, play?: boolean)
```

Plays from a time to a time and (optionally) loop

```ts
playRange(
    timeOffset: number,
    endTimeOffset: number,
    startLooping: boolean = false,
    afterHook: undefined | (() => void) = undefined,
  )
```

## Sponsors

[Become a sponsor](https://opencollective.com/rrweb#sponsor) and get your logo on our README on Github with a link to your site.

### Gold Sponsors 🥇

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/0/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/1/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/2/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/3/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/4/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/5/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/gold-sponsor/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/gold-sponsor/6/avatar.svg?requireActive=false&avatarHeight=225" alt="sponsor"></a>

</div>

### Silver Sponsors 🥈

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/0/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/1/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/2/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/3/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/4/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/5/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/silver-sponsor/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/silver-sponsor/6/avatar.svg?requireActive=false&avatarHeight=158" alt="sponsor"></a>

</div>

### Bronze Sponsors 🥉

<div dir="auto">

<a href="https://opencollective.com/rrweb/tiers/sponsors/0/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/0/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/1/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/1/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/2/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/2/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/3/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/3/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/4/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/4/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/5/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/5/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/6/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/6/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/7/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/7/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>
<a href="https://opencollective.com/rrweb/tiers/sponsors/8/website?requireActive=false" target="_blank"><img src="https://opencollective.com/rrweb/tiers/sponsors/8/avatar.svg?requireActive=false&avatarHeight=70" alt="sponsor"></a>

</div>

### Backers

<a href="https://opencollective.com/rrweb#sponsor" rel="nofollow"><img src="https://opencollective.com/rrweb/tiers/backers.svg?avatarHeight=36"></a>

## Core Team Members

<table>
  <tr>
    <td align="center">
      <a href="https://github.com/Yuyz0112">
        <img
          src="https://avatars.githubusercontent.com/u/13651389?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>Yuyz0112</b></sub>
        <br /><br />
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/YunFeng0817">
        <img
          src="https://avatars.githubusercontent.com/u/27533910?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>Yun Feng</b></sub>
        <br /><br />
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/eoghanmurray">
        <img
          src="https://avatars.githubusercontent.com/u/156780?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>eoghanmurray</b></sub>
        <br /><br />
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/Juice10">
        <img
          src="https://avatars.githubusercontent.com/u/4106?s=100"
          width="100px;"
          alt=""
        />
        <br /><sub><b>Juice10</b></sub>
        <br /><sub>open for rrweb consulting</sub>
      </a>
    </td>
  </tr>
</table>

## Who's using rrweb?

<table>
  <tr>
    <td align="center">
      <a href="http://www.smartx.com/" target="_blank">
        <img width="195px" src="https://raw.githubusercontent.com/rrweb-io/web/HEAD/static/logos/smartx.png" alt="SmartX">
      </a>
    </td>
    <td align="center">
      <a href="https://posthog.com?utm_source=rrweb&utm_medium=sponsorship&utm_campaign=open-source-sponsorship" target="_blank">
        <img width="195px" src="https://rrweb.com/posthog.png" alt="PostHog">
      </a>
    </td>
    <td align="center">
      <a href="https://statcounter.com/session-replay/" target="_blank">
        <img width="195px" src="https://statcounter.com/images/logo-statcounter-arc-blue.svg">
      </a>
    </td>
    <td align="center">
      <a href="https://recordonce.com/" target="_blank">
        <img width="195px" alt="Smart screen recording for SaaS" src="https://uploads-ssl.webflow.com/5f3d133183156245630d4446/5f3d1940abe8db8612c23521_Record-Once-logo-554x80px.svg">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://sentry.io" target="_blank">
        <img width="195px" src="https://rrweb.com/sentry.png" alt="Sentry">
      </a>
    </td>
    <td align="center">
      <a href="https://www.pendo.io" target="_blank">
        <img width="195px" src="https://rrweb.com/pendo.png" alt="Pendo">
      </a>
    </td>
    <td align="center">
      <a href="https://mixpanel.com" target="_blank">
        <img width="195px" src="https://rrweb.com/mixpanel.png" alt="Mixpanel">
      </a>
    </td>
    <td align="center">
      <a href="https://www.datadoghq.com" target="_blank">
        <img width="195px" src="https://rrweb.com/datadog.png" alt="Datadog">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://amplitude.com" target="_blank">
        <img width="195px" src="https://rrweb.com/amplitude.png" alt="Amplitude">
      </a>
    </td>
    <td align="center">
      <a href="https://newrelic.com" target="_blank">
        <img width="195px" src="https://rrweb.com/new%20relic.png" alt="New Relic">
      </a>
    </td>
    <td align="center">
      <a href="https://cux.io" target="_blank">
        <img style="padding: 8px" alt="The first ever UX automation tool" width="195px" src="https://cux.io/cux-logo.svg">
      </a>
    </td>
    <td align="center">
      <a href="https://remsupp.com" target="_blank">
        <img style="padding: 8px" alt="Remote Access & Co-Browsing" width="195px" src="https://remsupp.com/images/logo.png">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://highlight.io" target="_blank">
        <img style="padding: 8px" alt="The open source, fullstack Monitoring Platform." width="195px" src="https://github.com/highlight/highlight/raw/main/highlight.io/public/images/logo.png">
      </a>
    </td>
    <td align="center">
      <a href="https://analyzee.io" target="_blank">
        <img style="padding: 8px" alt="Comprehensive data analytics platform that empowers businesses to gain valuable insights and make data-driven decisions." width="195px" src="https://analyzee.io/img/analyzee-main-logo.webp">
      </a>
    </td>
    <td align="center">
      <a href="https://requestly.io" target="_blank">
        <img style="padding: 8px" alt="Intercept, Modify, Record & Replay HTTP Requests." width="195px" src="https://github.com/requestly/requestly/assets/16779465/652552db-c867-44cb-9bb5-94a2026e04ca">
      </a>
    </td>
    <td align="center">
      <a href="https://gleap.io" target="_blank">
        <img style="padding: 8px" alt="In-app bug reporting & customer feedback platform." width="195px" src="https://assets-global.website-files.com/6506f3f29c68b1724807619d/6506f56010237164c6306591_GleapLogo.svg">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="https://uxwizz.com" target="_blank">
        <img style="padding: 8px" alt="Self-hosted website analytics with heatmaps and session recordings." width="195px" src="https://github.com/UXWizz/public-files/raw/main/assets/logo.png">
      </a>
    </td>
    <td align="center">
      <a href="https://www.howdygo.com" target="_blank">
        <img style="padding: 8px" alt="Interactive product demos for small marketing teams" width="195px" src="https://assets-global.website-files.com/650afb446f1dd5bd410f00cc/650b2cec6188ff54dd9b01e1_Logo.svg">
      </a>
    </td>
  </tr>
</table>
