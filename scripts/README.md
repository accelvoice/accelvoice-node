# Live smoke test

`npm run smoke:live` — the four things in the realtime client that a mock
server cannot prove, run against `api.accelvoice.io` with a real key.

Not part of `npm test`: it needs a key, a working service, and about twenty
seconds. It is run before every release.

Expects `ACCELVOICE_API_KEY`, and a WAV file as its argument.

## What it covers

1. **Handshake.** `connectRealtime` resolves with a `sessionId` and a
   `session.updated`. A server may write `session.created` into the same
   packet as the 101 response, so the client has to be listening before the
   socket opens; only a real server proves the ordering holds.
2. **Heartbeat.** With `heartbeatMs` set short, the connection survives
   several intervals idle and still answers afterwards. Liveness is asserted
   from the server — a `session.updated` after the idle period — and read
   from `conn.closed`.
3. **Timeout.** `heartbeatMs: 0`, no audio, `recv(2000)` throws
   `TimeoutError`. Proves a ping or a pong does not satisfy a wait for an
   event.
4. **A decision event off a live reading.** `status === 'ready'` with a
   non-empty top-level `results`. This is the proof that the shape the types
   describe is the shape the service sends. The script prints the raw JSON of
   one `accelvoice.decision.updated` and one `accelvoice.end_of_turn.updated`
   unedited.

## The audio it needs

- **24 kHz mono PCM16.** Headerless PCM carries no rate, so the client cannot
  check it and paces everything as 24 kHz: a 16 kHz file streams 1.5x fast,
  the turn arrives compressed, and the readings land at the wrong offsets.
- **A canonical 44-byte WAV header.** The script strips a fixed 44 bytes
  rather than parsing the file. A WAV carrying `LIST`, `INFO` or `fact`
  chunks pushes `data` past offset 36 and would feed header bytes into the
  stream as audio.
- **Speech that answers the question the script asks** — a caller describing
  a failing connection or a charge they question — or case 4 has nothing to
  read.

The script refuses a file that does not meet the first two before any case
runs, and exits 2: nothing was learned about the client.

## Making the audio

Python's `wave` module writes a canonical header and cannot emit extra
chunks:

```python
import soxr, wave, numpy as np

with wave.open(src, "rb") as r:                       # any mono PCM16 clip
    pcm = np.frombuffer(r.readframes(r.getnframes()), dtype="<i2")
    rate = r.getframerate()

out = soxr.resample(pcm.astype(np.float32) / 32768.0, rate, 24000)

with wave.open(dst, "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
    w.writeframes((np.clip(out, -1, 1) * 32767).astype("<i2").tobytes())
```

With `ffmpeg`, pass **`-bitexact` as an output option**:

```sh
ffmpeg -i in.wav -ar 24000 -ac 1 -c:a pcm_s16le -bitexact -f wav out.wav
```

Without it the muxer writes its own `INFO/ISFT` encoder tag, `data` lands
past offset 36, and the script refuses the file. `-fflags +bitexact` and
`-map_metadata -1` do not remove that chunk.
