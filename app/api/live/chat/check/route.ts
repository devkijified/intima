/**
 * Legacy alias: /api/live/chat/check was the gate check clients
 * called before publishing their own chat packets. Chat is
 * server-authoritative now, so the check path simply runs the
 * send handler (which validates, records, and broadcasts). Kept
 * for one release so an older client build degrades into the new
 * path instead of a 404.
 */
export { POST } from '../send/route';
