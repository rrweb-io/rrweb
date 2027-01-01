import Player, { Player as NamedPlayer } from 'rrweb-player';

const player: NamedPlayer = new Player({
  target: document.createElement('div'),
  props: { events: [], autoPlay: false },
});

player.addEventListener('ui-update-progress', (event) => void event);
player.goto(100, false);
player.playRange(0, 100, true, () => {});
player.getReplayer().getCurrentTime();
player.$set({ width: 640 });
player.$on('test', (event: CustomEvent) => void event.detail)();
player.$destroy();

const totalTime: number = player.getMetaData().totalTime;
void totalTime;

// @ts-expect-error Width is a number in the published props.
player.$set({ width: '640' });
// @ts-expect-error The public seek method accepts a time in milliseconds.
player.goto('100');
