# Changelog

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
