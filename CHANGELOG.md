# Changelog

## 1.2.0

The first release. Earlier versions were withdrawn before anyone relied on
them.

### What this covers

The realtime API: one socket that takes a caller's audio and returns a
transcript, the answers to questions you write, and whether the caller has
finished their turn. Barge-in is here too: `turn_detection.interruption_duration_ms`
and `setPlayback` set how much sustained speech opens a turn while your own
audio is playing.

### The API

- `client.connectRealtime(...)` opens a `/v1/realtime` session and resolves
  once the session configuration is in force, so the first frame of audio is
  never sent against a session the server has not acknowledged.
- A connection pings every 20 seconds (`heartbeatMs`), which keeps an idle
  socket alive and fails the connection when the server stops answering.
- Full TypeScript definitions with no dependency on `@types/node`.
  `RealtimeServerEvent` is a union you narrow on `type`; every event the API
  sends has its own type. `schema/realtime-session.schema.json` is the API's
  own definition of a session, and the tests hold the types and the README
  to it.
- Audio is mono PCM16 at 8, 16 or 24 kHz, set in `audio.input.format.rate`.
  `conn.sampleRate` is the session's rate, and `sendPcm16` frames and paces
  by it. `PCM_SAMPLE_RATES` lists the three rates and `PCM_SAMPLE_RATE` is the
  default.
- `transcription.interim_results` streams the turn's text while the caller
  speaks. Every transcript event carries `language`: the one set in
  `transcription.language`, or the one detected when it is `"auto"` or left
  out.
- The decisions change during a call: `await updateSession({ decisions: ... })`
  sends new questions, the conversation as it now stands, or both. A change
  sent within a second of the last waits for its turn.
- `APIError` carries `code`, `apiMessage`, `requestId`, `retryable`,
  `retryAfter` and `closeCode`. A session the API ends itself yields its
  `error` event and then throws; `sessionEnded` says it ended the way
  sessions end, so the call can go on in a new one. Nothing reconnects for
  you.
- Every wait throws `TimeoutError`: `recv` and `events`.

### Known limits

- Audio settings are fixed once the first audio is sent; the decisions are
  the part of a session that changes during a call.
- Node 18.18 or newer, with `ws`, which is a dependency.
