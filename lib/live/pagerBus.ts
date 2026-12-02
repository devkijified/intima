/**
 * The pager bus: the tiny window-level channel between the room
 * page and the LivePager that wraps it for viewers.
 *
 * The room and the pager are separate components (the pager owns
 * the feed order and the swipe; the room owns its sheets, panels
 * and phases), so they coordinate through CustomEvents instead of
 * prop drilling through the room's very large prop surface:
 *
 * - The room reports its lock state (not fully live yet, or any
 *   sheet, panel or modal open) and the pager stands the swipe
 *   down while locked.
 * - The ended screen asks the pager to move (next room, or a
 *   specific room) instead of routing, so the viewer keeps
 *   swiping from where they landed. When no pager is mounted
 *   (the host's own screens, a bare room link), the dataset flag
 *   is absent and callers fall back to normal navigation.
 */

export const PAGER_LOCK_EVENT = 'intima:live-pager-lock';
export const PAGER_NEXT_EVENT = 'intima:live-pager-next';
export const PAGER_GOTO_EVENT = 'intima:live-pager-goto';

/** Room side: report whether the pager must stand down. */
export function setPagerLocked(locked: boolean) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(PAGER_LOCK_EVENT, { detail: { locked } })
  );
}

/** True while a LivePager is mounted around the current room. */
export function isPagerMounted(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dataset.livePager === '1';
}

/** Ended screen side: ask the pager to move to the next room. */
export function requestNextRoom() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PAGER_NEXT_EVENT));
}

/** Ended screen side: ask the pager to jump to one room. */
export function requestGotoRoom(sessionId: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(PAGER_GOTO_EVENT, { detail: { sessionId } })
  );
}
