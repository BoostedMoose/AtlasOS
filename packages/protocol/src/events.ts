// Which events say little by themselves: every tool call and every changed file. The server leaves them out of the
// history unless asked, and the lists of the web app do the same with what arrives live.
import type { AtlasEvent } from './index.ts';

export const DETAIL_EVENTS = ['agent.tool', 'file.changed'];

export const isDetail = (e: Pick<AtlasEvent, 'type'>) => DETAIL_EVENTS.includes(e.type);
