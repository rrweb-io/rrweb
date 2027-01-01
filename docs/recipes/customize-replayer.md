# Customize the Replayer

When `Replayer` and the [rrweb-player](../../packages/rrweb-player/) UI do not fit your need, you can customize your replayer UI.

There are several ways to do this:

1. Use [rrweb-player](../../packages/rrweb-player/), and customize its CSS.
2. Use [rrweb-player](../../packages/rrweb-player/), and set `showController: false` to hide the controller UI. With this config, you can implement your controller UI.
3. Use the `insertStyleRules` options to inject some CSS into the replay iframe.
4. Develop a new replayer UI with `Replayer`.

## Customize the CSS

Load your stylesheet after `rrweb-player/dist/style.css`, and start your selectors with a class of your own container:

```css
.my-player .rr-controller {
  background: #f5f5f5;
}
```

Some of the player's class names are generic, such as `.switch` and `.label`. If your page has rules for the same names, scope those rules so they do not also match the player's controls.

## Implement Your Controller UI

When using rrweb-player, you can hide its controller UI:

```js
import rrwebPlayer from 'rrweb-player';

new rrwebPlayer({
  target: document.body,
  props: {
    events,
    showController: false,
  },
});
```

When you are implementing a controller UI, you may need to interact with rrweb-player.

The follwing APIs show some common use case of a controller UI:

```js
// toggle between play and pause
rrwebPlayer.toggle();
// play
rrwebPlayer.play();
// pause
rrwebPlayer.pause();
// update the dimension
rrwebPlayer.$set({
  width: NEW_WIDTH,
  height: NEW_HEIGHT,
});
rrwebPlayer.triggerResize();
// toggle whether to skip the inactive time
rrwebPlayer.toggleSkipInactive();
// set replay speed
rrwebPlayer.setSpeed(2);
// go to some timing
rrwebPlayer.goto(3000);
```

And there are some ways to listen rrweb-player's state:

```js
// get current timing
rrwebPlayer.addEventListener('ui-update-current-time', (event) => {
  console.log(event.payload);
});

// get current state
rrwebPlayer.addEventListener('ui-update-player-state', (event) => {
  console.log(event.payload);
});

// get current progress
rrwebPlayer.addEventListener('ui-update-progress', (event) => {
  console.log(event.payload);
});
```

During playback, the current time and progress events are emitted about 30 times a second. To draw something on every frame, read the exact time from the underlying `Replayer` instead:

```js
rrwebPlayer.getReplayer().getCurrentTime();
```

## Develop a new replayer UI with `Replayer`.

Please refer [rrweb-player](../../packages/rrweb-player/).

## Render annotations

Use the [annotation replay callback](./annotations.md#replay-callbacks) to render
captions or timeline markers in your own UI. The recipe also explains restoring
persistent caption state when seeking.
