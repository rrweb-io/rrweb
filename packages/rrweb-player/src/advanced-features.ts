import { markers } from './markers';
import { markerEditing } from './marker-editing';
import { toolbar } from './toolbar';
import type { PlayerModules } from './types';

const modules: PlayerModules = { toolbar, markers, markerEditing };
export default modules;
