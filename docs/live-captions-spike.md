# Live captions spike

Phase 2, item 2.8. Doc only: no captions code ships in this
phase. The switch exists as the platform_settings key
`live_captions_enabled`, seeded false by migration 113, so the
feature can be turned on per rollout later without a migration.

## The question

Can a host's speech become live captions for viewers, at a cost
and a delay the product can live with? Captions matter here for
viewers watching muted (the common case on a bus or in an office)
and for viewers who are hard of hearing.

## The shape of the build, when it happens

LiveKit Agents is the natural fit: an agent joins the room like
the recording egress does, subscribes to the host's audio track
only, streams it to a hosted speech to text provider, and
publishes caption lines back as data packets on a `captions`
topic. Viewers render the latest two lines over the stage, with
a per-viewer captions toggle. No audio leaves for the viewer's
tracks, no captions are stored (the chat log stays the only
transcript-like record), and the host sees a plain "Captions on"
chip so she always knows her words are being transcribed.

## Cost and latency comparison

Every figure below is an estimate from public list pricing and
published latency behaviour, not a measured bill. Verify prices
on the day the build starts; STT pricing moves often.

| Option | How it runs | Latency to screen | Cost shape |
| --- | --- | --- | --- |
| LiveKit Agents with Deepgram streaming STT | Agent on our infra (or LiveKit's hosted agents), Deepgram nova-class model | About 1 to 2 seconds (sub-second STT partials plus packet and render time) | STT per audio minute, plus agent compute per concurrent room |
| LiveKit Agents with OpenAI realtime transcription | Same agent shape, OpenAI transcription model | About 1 to 3 seconds | Per audio minute, higher per minute than Deepgram at list price |
| LiveKit Agents with AssemblyAI streaming | Same agent shape | About 1 to 2 seconds | Per audio hour, between the two above |
| Browser Web Speech API on the host's phone | No server at all; the host's Chrome transcribes and sends lines | About 1 second when it works | Free, but Android Chrome only, no iOS Safari support, so most hosts could not use it. Not viable as the only path |

## Monthly estimate

Assumptions, stated so they can be challenged: an average live
runs with captions on for its full length; a "concurrent lives"
figure means that many rooms live at once, 8 hours a day, 30
days a month, which is 480 room-hours per concurrent room per
month at the top of the range and far above today's real usage.
STT at an estimated 0.004 to 0.008 US dollars per audio minute,
agent compute at an estimated 0.01 to 0.02 US dollars per room
hour on a small hosted instance.

| Concurrent lives | Room hours per month | Estimated monthly cost |
| --- | --- | --- |
| 20 | about 9,600 at the stated duty cycle; realistically a tenth of that today | about 250 to 700 US dollars at full duty; about 25 to 70 at today's scale |
| 100 | about 48,000 at the stated duty cycle | about 1,200 to 3,500 US dollars at full duty |

The honest reading: at Intima's current size (a handful of
concurrent lives), captions cost tens of dollars a month and the
duty cycle assumption dominates the estimate. The bill only
becomes a planning question past a few dozen concurrent lives,
by which point live revenue dwarfs it.

## Risks and open questions

- Accuracy on Nigerian English and Pidgin is the real test.
  Deepgram and AssemblyAI both handle West African accents
  better than average, but the spike's next step is a 10 minute
  recorded sample from a real host read through each provider
  before any pick. A caption line that mangles the host's words
  is worse than no line.
- Captions of a live that later gets reported: captions are not
  stored in this design, so moderation keeps working from the
  chat log and the safety recording, as today. If the team later
  wants caption evidence, that is a separate decision with its
  own consent line.
- The host must be able to turn captions off for her room; some
  conversations should not be transcribed. The agent joining is
  visible in the participant list as a named agent, never hidden.

## Recommendation

Build it on LiveKit Agents with Deepgram first, behind
`live_captions_enabled`, after the accent sample test. Keep the
provider behind one adapter (the vetting provider pattern) so
AssemblyAI can replace it on evidence, not on taste.
