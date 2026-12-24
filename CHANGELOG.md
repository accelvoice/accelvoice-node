# Changelog

## Unreleased

### Added

- Every event the API sends has its own type, with its fields:
  `SpeechStartedEvent`, `SpeechStoppedEvent`, `AudioCommittedEvent`,
  `TranscriptionFailedEvent`, `InterruptionPendingEvent` and
  `InterruptionRejectedEvent` join the others, and every event declares
  `event_id`.
- `schema/realtime-session.schema.json` is the API's own definition of a
  session, and the tests hold the types and the README to it.
- The decisions change during a call: `updateSession({ decisions: ... })`
  after the first audio sends new questions, the conversation as it now
  stands, or both. A change sent within a second of the last waits for its
  turn. `RealtimeSessionUpdate` and `DecisionsUpdate` type it.
- `APIError.sessionEnded` says the API ended an open session the way
  sessions end, so the call can go on in a new one.
- Transcript events declare `language` and `language_confidence`: the
  language each transcript was transcribed in, set or detected.
- Audio at 8 kHz and 16 kHz as well as 24 kHz: set `audio.input.format.rate`,
  and send the audio at the rate it was captured at. `conn.sampleRate` is the
  session's rate, and `sendPcm16` frames and paces by it. `PCM_SAMPLE_RATES`
  lists the three; `PCM_SAMPLE_RATE` is the default. A frame still carries at
  most 96,000 bytes.

### Changed

- `AudioFormatConfig` needs both `type` and `rate`, as the API does.
- `turn_detection.threshold` and `prefix_padding_ms` are documented with
  their ranges, and every range states its default.
- `transcription.previews` is now `transcription.interim_results`, the name
  speech-to-text services commonly use.
- `updateSession` returns a promise, resolved once the update is sent.
- Hebrew and Russian are among the transcription languages listed.

### Removed

- `OtherRealtimeEvent` and `OtherRealtimeEventType`: each of those events
  has its own type now.

## 1.1.0

### Changed

- A session the API ends itself now throws. When the API closes an open
  session — it reached its maximum length (`session_duration_exceeded`), no
  audio arrived for too long (`input_idle_timeout`), or an account limit was
  reached — `events()` yields its `error` event and then throws `APIError`,
  with `closeCode` set (4408 for the first two). Before, the stream ended
  quietly. Nothing reconnects for you.
- `retryable` is true only for `rate_limit`, `capacity_exceeded` and
  `service_unavailable`. `concurrency_limit` is no longer retryable: too many
  sessions open at once is cured by closing one, not by waiting. When the API
  says whether to retry, its answer is used.
- `error.message` reads `"<code>: <message> (request <requestId>)"`, and a
  refused connection carries the API's own message and request id.

### Added

- `APIError.apiMessage`, the API's own words, and `APIError.closeCode`.

## 1.0.0

First published release.

### What this covers

The realtime API: one socket that takes a caller's audio and returns a
transcript, the answer to authored questions, and whether the caller has
finished their turn. Barge-in is here too — `turn_detection.interruption_duration_ms` and `setPlayback`
set how much sustained speech opens a turn while your own audio is playing.

### The API

- `client.connectRealtime(...)` opens a `/v1/realtime` session and resolves
  once the session configuration is in force, so the first frame of audio is
  never sent against a session the server has not acknowledged.
- A connection pings every 20 seconds (`heartbeatMs`), which keeps an idle
  socket alive and fails the connection when the server stops answering,
  rather than leaving the next read to wait out its whole timeout.
- Full TypeScript definitions with no dependency on `@types/node`.
  `RealtimeServerEvent` is a union you narrow on `type`; every event type the
  API sends is named, so a misspelled one is a compile error.
- `APIError` carries `code`, `requestId`, `retryable` and `retryAfter`.
- Every wait throws `TimeoutError`: `recv` and `events`.
- `PCM_SAMPLE_RATE`, `PCM_BYTES_PER_SECOND` and `MAX_APPEND_PCM_BYTES` state
  the one audio format the realtime interface takes.

### Known limits

- The realtime interface accepts 24 kHz mono PCM16 only; audio captured at
  another rate has to be resampled before it is sent.
- A session is configured before its first audio and not after.
- Node 18.18 or newer, with `ws`, which is a dependency.
