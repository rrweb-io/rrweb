import Control from './components/ZoomControl.svelte';
import { createZoomCamera as createCamera } from './cursor-camera';

export const zoom: {
  Control: typeof Control;
  createCamera: typeof createCamera;
} = { Control, createCamera };
