import type { IWindow, listenerHandler } from '@rrweb/types';
import { patch } from '@rrweb/utils';

// Not part of TypeScript's DOM lib yet.
type GPUCanvasContextLike = {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  getCurrentTexture: () => unknown;
};
type WindowWithWebGPU = IWindow & {
  GPUCanvasContext?: { prototype: GPUCanvasContextLike };
};

// Deeper than any realistic page, see `target` below.
const TARGET_DEPTH = 256;

/**
 * Calls `onFrame` for every WebGPU canvas the page has drawn to, at the only moment its
 * image can be read: after the page's animation callbacks (and their microtasks), and
 * before the frame is presented, which expires the canvas' texture.
 */
export default function initCanvasWebGPUFrameObserver(
  win: IWindow,
  onFrame: (canvas: HTMLCanvasElement) => void,
): listenerHandler {
  const { GPUCanvasContext } = win as WindowWithWebGPU;
  if (!GPUCanvasContext) return () => undefined;

  const drawnCanvases = new Set<HTMLCanvasElement>();

  // The first notification of a ResizeObserver is delivered at exactly that moment. The
  // target isn't attached to the page, it only has to be nested deeply: a page that draws
  // from its own ResizeObserver callback leaves only deeper targets to be notified in the
  // same frame. A shallow target would miss the frame, and would make the browser report a
  // "ResizeObserver loop" error to the page.
  let target = win.document.createElement('div');
  for (let i = 0; i < TARGET_DEPTH; i++) {
    target = target.appendChild(win.document.createElement('div'));
  }
  const frameObserver = new win.ResizeObserver(() => {
    frameObserver.disconnect();
    const canvases = Array.from(drawnCanvases);
    drawnCanvases.clear();
    canvases.forEach(onFrame);
  });

  // A page has to call `getCurrentTexture` for each frame it draws. Patching the prototype
  // also covers contexts that were created before recording started.
  const restoreHandler = patch(
    GPUCanvasContext.prototype,
    'getCurrentTexture',
    function (original: GPUCanvasContextLike['getCurrentTexture']) {
      return function (this: GPUCanvasContextLike) {
        const texture = original.call(this);
        if (this.canvas instanceof win.HTMLCanvasElement) {
          drawnCanvases.add(this.canvas);
          frameObserver.observe(target);
        }
        return texture;
      };
    },
  );

  return () => {
    restoreHandler();
    frameObserver.disconnect();
    drawnCanvases.clear();
  };
}
