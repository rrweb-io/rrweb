import Player, { Player as NamedPlayer } from 'rrweb-player';

const player: NamedPlayer = new Player({
  target: document.createElement('div'),
  props: { events: [], autoPlay: false },
});

player.$set({ width: 640 });
player.$on('test', (event: CustomEvent) => void event.detail)();
player.$destroy();
player.goto(100, false);
player.getReplayer().getCurrentTime();

// @ts-expect-error Width is a number in the published props.
player.$set({ width: '640' });
// @ts-expect-error The public seek method accepts a time in milliseconds.
player.goto('100');
