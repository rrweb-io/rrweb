import PlayerPackage = require('rrweb-player');

const player = new PlayerPackage.Player({
  target: document.createElement('div'),
  props: { events: [], autoPlay: false },
});

player.$set({ height: 360 });
player.$on('test', () => {})();
player.$destroy();
player.play();

// @ts-expect-error Height is a number in the published props.
player.$set({ height: '360' });
// @ts-expect-error The public play method takes no arguments.
player.play(100);
