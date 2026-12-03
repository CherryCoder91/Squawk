/** Content that can occupy one of the room's two areas. */
export type Panel = 'screen' | 'video' | 'chat' | 'people';

/** Highest priority first. Edit this to change what wins the big area. */
export const PANEL_PRIORITY: readonly Panel[] = ['screen', 'video', 'chat', 'people'];

export const PANEL_NAMES: Record<Panel, string> = {
  screen: 'screen share',
  video: 'video',
  chat: 'messages',
  people: 'room pane',
};

/**
 * Picks what to show: the highest-priority available panel goes in the large left area and the
 * next one in the smaller right area. Lower-priority panels are hidden until they rank top two.
 */
export function roomLayout(available: Iterable<Panel>): Panel[] {
  const have = new Set(available);
  return PANEL_PRIORITY.filter((p) => have.has(p)).slice(0, 2);
}
