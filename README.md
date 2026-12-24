# Accelvoice Node.js SDK (`accelvoice`)

Documentation: [accelvoice.io/docs/node](https://accelvoice.io/docs/node)

Official Node.js 18.18+ SDK for the **Accelvoice v1 realtime API**, with TypeScript definitions.

One socket carries a caller's audio in and three things out, while they are
still speaking: a transcript, the answer to questions you author, and whether
they have finished their turn.

## Installation

```bash
npm install accelvoice
```

## Quickstart

Audio goes in as mono PCM16 at 8, 16 or 24 kHz. Readings come back several
times a second.

```js
import { AccelvoiceClient } from 'accelvoice';

const SESSION = {
  // Three features, each off until it is named.
  audio: {
    input: {
      // 8000, 16000 or 24000: the rate your audio was captured at.
      format: { type: 'audio/pcm', rate: 24000 },
      // Add language: 'fr' when you know it, or "auto" to detect it. Leave it out for no transcript.
      transcription: {},
      // A pause closes the turn only when the caller sounds finished.
      // Leave it out and nothing is reported about turns.
      turn_detection: { type: 'semantic_vad' },
    },
  },
  decisions: {
    questions: [{
      id: 'cancel',
      question: 'Does the caller want to cancel?',
      options: [{ id: 'yes', text: 'Yes' }, { id: 'no', text: 'No' }],
    }],
  },
};

// Reads ACCELVOICE_API_KEY from the environment by default
const client = new AccelvoiceClient();
const conn = await client.connectRealtime({ session: SESSION });

await conn.sendPcm16(pcm24kHzBuffer, { chunkMs: 100, pace: true });
conn.finishSession();

for await (const event of conn.events()) {
  if (event.type === 'accelvoice.decision.updated' && event.status === 'ready') {
    for (const result of event.results) {
      const best = result.options.reduce((a, b) => (b.probability > a.probability ? b : a));
      console.log(`${result.id}: ${best.id} (${best.probability.toFixed(2)})`);
    }
  } else if (event.type === 'accelvoice.end_of_turn.updated' && event.status === 'eot') {
    console.log('the caller has finished');
  } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
    console.log('transcript:', event.transcript);
  }
}
```

Set `rate` to the rate the audio was captured at, and send it as it is:
telephone audio is 8 kHz, and resampling it first adds nothing. Headerless
PCM carries no rate, so the SDK cannot check it: audio at a rate other than
the session's is heard at the wrong pitch *and* paced at the wrong speed, so
a 16 kHz buffer in a 24 kHz session streams 1.5x fast and every reading lands
at the wrong point in the sentence. `conn.sampleRate` is the rate
`sendPcm16` paces by.

Each transcript event — `accelvoice.transcript.updated` and
`conversation.item.input_audio_transcription.completed` — carries
`language`, the two-letter code it was transcribed in, and
`language_confidence`, from 0 to 1. With `transcription.language` set to a
language, that is the language you set. Set to `"auto"`, or left out, it is
the one detected, which can change as the caller goes on. The language in
force is echoed in `session.updated` as `transcription.language`: the two
letters you set, or `"auto"`.

Every event shape and everything a session can ask for is typed in
[`src/index.d.ts`](./src/index.d.ts). `RealtimeServerEvent` is a union you
narrow on `type`.

## Questions

A question is answered from the audio, not from a transcript of it. So it can
be about **what** was said — what the caller wants — or about **how** it was
said: whether they sound hesitant, hurried or upset. The wording of the
question and of its options is the whole specification.

Limits the API enforces:

| | |
| --- | --- |
| Questions on a session | up to 10 |
| Question and option text | 3000 characters in all, across every question on the session |
| Options on a question | 2 to 26 |
| Ids | a question's `id` is unique in the session, an option's within its question; none starts with `__accelvoice` |
| `decisions.window_ms` | 2000 to 60000, 30000 by default |
| `decisions.messages` | up to 6, and 2000 characters in all |
| `decisions.interval_ms` | 250 to 1000, 250 by default |
| `decisions.reset_each_turn` | `true` or `false`, false by default; needs `turn_detection` |
| `turn_detection.silence_duration_ms` (`server_vad`) | 800 to 5000, 800 by default |
| `turn_detection.threshold` (`server_vad`) | 0 to 1, 0.5 by default |
| `turn_detection.prefix_padding_ms` (`server_vad`) | 0 to 2000, 320 by default |
| `turn_detection.interruption_duration_ms` | 160 to 480 in steps of 80, 320 by default |
| One audio frame | at most 2000 ms |

A value outside a limit is refused, not clamped.

### During the call

After the first audio, only the decisions change: new questions, the
conversation as it now stands, or both, in one `updateSession`. The list of
messages you send replaces the last one, so send the whole conversation each
time, its last six turns at most. Nothing of the conversation is sent unless
you send it.

```js
await conn.updateSession({ decisions: {
  questions,
  messages: [
    { role: 'assistant', content: 'Would you like to cancel?' },
    { role: 'user', content: 'Yes' },
  ],
} });
```

The API takes one such change a second; a second call sooner waits for its
turn, and the promise resolves once it is sent. Any other field is refused
with `session_already_started`.

## Turns

`turn_detection` is the one place that decides what closes a turn:

- Left out, or `null` — off. The transcript and decisions you asked for still stream, but
  nothing is reported about turns: no `speech_started` / `speech_stopped`
  and no end-of-turn reading.
- `{ type: 'server_vad' }` — silence closes the turn, finished or not.
  `silence_duration_ms` is how much: 800 to 5000, 800 by default.
- `{ type: 'semantic_vad' }` — a pause closes the turn only when the caller
  sounds finished. A pause in mid-thought is held open, and speech that
  resumes continues the same turn and the same transcript.
  `accelvoice.end_of_turn.updated` reports the reading (`eot` or `hold`).
  `eagerness` sets how quickly a pause closes: `high` holds a pause up to
  1.5 s, `medium` 2.5 s, `low` 4 s and needs more certainty; `auto`, the
  default, is `medium`.

The end-of-turn reading, and `features.end_of_turn` in
`accelvoice.session.finished`, come only with `semantic_vad`.

A decision reads the last `decisions.window_ms` of audio, whatever turns that
covers, so an answer given in one turn can still be read in the next. Set
`decisions.reset_each_turn` and every turn's readings start with no memory of
the audio before it. It needs `turn_detection` to know where a turn starts.

## Barge-in

If your application plays audio to the caller, say when:

```js
conn.setPlayback(true);    // your reply starts
conn.setPlayback(false);   // it ends
```

While audio is playing, a turn opens only after `turn_detection.interruption_duration_ms`
(320 by default) of sustained speech, so a cough does not interrupt the
reply. A burst that falls short arrives as `accelvoice.interruption.rejected`.

## The connection

`connectRealtime` resolves once the session is configured, so the first frame
of audio is never sent against a session the server has not acknowledged. It
pings every 20 seconds (`heartbeatMs`), which keeps an idle socket alive and
fails the connection when the server stops answering. Close it with
`await conn.close()`.

## Errors and timeouts

A connection the API refuses throws `APIError`, which carries the `code`, the
`requestId` to quote when asking about it, and `retryable` — whether trying
again can work at all. Any wait that runs out throws `TimeoutError`.

```js
import { APIError, TimeoutError } from 'accelvoice';

try {
  const conn = await client.connectRealtime({ session: SESSION });
} catch (failed) {
  if (failed instanceof APIError && failed.retryable) {
    await new Promise((r) => setTimeout(r, (failed.retryAfter ?? 1) * 1000));
  } else {
    throw failed;
  }
}
```

An `error` event on the socket is not fatal — one refused event reports there
and the session carries on. Its `error.code` says what kind of thing was
wrong (`unknown_field`, `out_of_range`, `too_many_items`, `duplicate_id`, …)
and `error.param` says where. Pass `events({ raiseOnError: true })` for code
that would rather stop.

A session the API ends itself — `session_duration_exceeded` when it reached
its maximum length, `input_idle_timeout` when no audio came for too long,
or an account limit — sends its `error` event and closes the socket;
`events()` then throws `APIError` with `closeCode` set (4408 for those two).
Nothing reconnects for you. `sessionEnded` is true when the session ended the
way sessions end — by time, by silence, or closed with no reason given — so
the call can go on in a new session.

`retryable` is true only for `rate_limit`, `capacity_exceeded` and
`service_unavailable`. A spent allowance (`quota_exceeded`) or too many open
sessions (`concurrency_limit`) needs something other than waiting.

**Keep your API key on your server.** It is an account credential; do not
ship it in a browser or a mobile app.

## Examples

Runnable scripts are in [`examples/`](examples/). `realtime-analysis.mjs` streams
a mono PCM16 WAV file at 8, 16 or 24 kHz to `/v1/realtime` and prints what comes back.
They are in this repository only, and are not part of the installed package.

## Running Tests

```bash
npm test
```

## License

Apache-2.0. This licence covers this client library; use of the Accelvoice API
itself is governed by the [Accelvoice terms of service](https://accelvoice.io).
