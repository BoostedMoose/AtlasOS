// The map: one canvas that shows the whole estate, from every drive down to a single file. See api.ts for the contract.
import type { CreateMap } from './api.ts';
import { Engine } from './engine.ts';

export type { Crumb, Layer, MapEvents, MapView } from './api.ts';

export const createMap: CreateMap = (canvas, opts) => new Engine(canvas, opts);
