/**
 * Studio to room track handoff.
 *
 * The studio is setup only: when the companion taps Go live, the
 * session is created there, but publishing happens in the room
 * page (/live/<id>?host=1), the one screen she presents from.
 * Tracks the preview already started are handed over through this
 * module singleton so the camera never restarts between the two
 * pages: the room takes them once, publishes them, and owns them
 * from there. A page navigation within the same app session keeps
 * module state, so the tracks survive the router.replace.
 *
 * When the preview was never started there is nothing to hand
 * off, and the room asks for the camera inside its own tap
 * instead (which is also what iOS Safari requires).
 */
import type { LocalAudioTrack, LocalVideoTrack } from 'livekit-client'

export interface HandoffTracks {
  cam: LocalVideoTrack
  /** Null when the microphone was blocked at preview time. */
  mic: LocalAudioTrack | null
}

let pending: HandoffTracks | null = null

/** Stash the preview's tracks for the room page to take. */
export function setHandoffTracks(tracks: HandoffTracks): void {
  pending = tracks
}

/** Take the stashed tracks, clearing the stash. Null when empty. */
export function takeHandoffTracks(): HandoffTracks | null {
  const tracks = pending
  pending = null
  return tracks
}
