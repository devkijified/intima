'use client';

import { useEffect, useState } from 'react';

/**
 * Gift sounds (Phase 2, item 2.5), client only.
 *
 * One soft sound per gift animation tier (float, burst, stage,
 * takeover), played through a plain HTMLAudioElement from the
 * small AAC files in public/sounds (each a few KB, generated
 * tones, kept subtle). OFF by default: the setting lives in
 * localStorage and is shared by the two toggles (the room's
 * Stream controls and the gift panel) through a window event,
 * so flipping either one flips both.
 *
 * Playback unlocks on the first pointer gesture anywhere (the
 * browser's autoplay rule), and every failure is swallowed:
 * audio must never block or break the room. The device silent
 * switch wins on iOS by platform rule, which is what viewers
 * expect.
 */

export type GiftSoundTier = 'float' | 'burst' | 'stage' | 'takeover';

const STORAGE_KEY = 'intima_gift_sounds';
const CHANGE_EVENT = 'intima:gift-sounds';

const FILES: Record<GiftSoundTier, string> = {
  float: '/sounds/gift-float.m4a',
  burst: '/sounds/gift-burst.m4a',
  stage: '/sounds/gift-stage.m4a',
  takeover: '/sounds/gift-takeover.m4a',
};

const cache = new Map<GiftSoundTier, HTMLAudioElement>();
let unlocked = false;
let unlockArmed = false;

export function giftSoundsEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setGiftSoundsEnabled(on: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* storage unavailable; the event still syncs this tab */
  }
  window.dispatchEvent(new CustomEvent<boolean>(CHANGE_EVENT, { detail: on }));
  if (on) armUnlock();
}

function armUnlock(): void {
  if (unlocked || unlockArmed || typeof window === 'undefined') return;
  unlockArmed = true;
  const onGesture = () => {
    unlocked = true;
    window.removeEventListener('pointerdown', onGesture);
  };
  window.addEventListener('pointerdown', onGesture);
}

/** React state for the setting, kept in step across toggles. */
export function useGiftSounds(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : giftSoundsEnabled()
  );
  useEffect(() => {
    setOn(giftSoundsEnabled());
    if (giftSoundsEnabled()) armUnlock();
    const onChange = (e: Event) => {
      setOn(!!(e as CustomEvent<boolean>).detail);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setOn(giftSoundsEnabled());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return [on, setGiftSoundsEnabled];
}

/**
 * Play the sound for a tier, if the setting is on and a gesture
 * has unlocked audio. Never throws, never blocks.
 */
export function playGiftSound(tier: GiftSoundTier): void {
  try {
    if (!giftSoundsEnabled()) return;
    armUnlock();
    if (!unlocked) return;
    let el = cache.get(tier);
    if (!el) {
      el = new Audio(FILES[tier]);
      el.preload = 'auto';
      cache.set(tier, el);
    }
    el.currentTime = 0;
    const p = el.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* audio is decoration; silence is always acceptable */
  }
}
