/**
 * The four things a mock server cannot prove, against the live API.
 *
 *   ACCELVOICE_API_KEY=… npm run smoke:live -- <24khz-mono-pcm16.wav>
 *
 * What each case proves, and what has to hold before a pass means anything,
 * is in ./README.md. Exit codes are the contract: 0 every case passed, 1 a
 * case failed, 2 a case could not run (no audio, or the service is not
 * serving) — a gate that cannot reach its subject must not report success.
 */
import { readFile } from 'node:fs/promises';
import { APIError, AccelvoiceClient, TimeoutError } from '../src/index.js';

const WAV = process.argv[2] ?? process.env.SMOKE_WAV;
const results = {};

// A missing key is "could not run", not "the client is broken". Without this
// every case reports FAIL unauthorized, which is honest about the exit code
// and misleading about the cause — someone reads four FAILs and goes looking
// in the SDK for a key they forgot to export.
if (!process.env.ACCELVOICE_API_KEY) {
  console.error('ACCELVOICE_API_KEY is not set; nothing can be exercised against the live API.');
  process.exit(2);
}

// The audio is checked before any case runs, for the same reason as the key:
// a file at the wrong rate or with a non-canonical header means the operator
// supplied the wrong thing, and nothing was learned about the client. Caught
// inside a case it would be reported as FAIL and exit 1 — the code that means
// the client is broken — which is the misattribution the exit contract exists
// to prevent.
if (WAV) {
  try {
    pcmFromCanonicalWav(await readFile(WAV));
  } catch (failed) {
    console.error(`${WAV}: ${failed.message}`);
    process.exit(2);
  }
}

const SESSION = {
  audio: { input: {
    format: { type: 'audio/pcm', rate: 24000 },
    transcription: {},
    turn_detection: { type: 'semantic_vad' },
  } },
  decisions: { questions: [{
      id: 'reason',
      question: 'What is the caller calling about?',
      options: [
        { id: 'connection', text: 'a connection that keeps failing' },
        { id: 'billing', text: 'a charge they question' },
        { id: 'unclear', text: 'something else, or not yet clear' },
      ],
  }] },
};

/**
 * The audio preconditions, checked rather than trusted. A 16 kHz file is
 * accepted by the client and paced as though it were 24 kHz, so the run would
 * look like a pass with odd numbers; a WAV with extra chunks before `data`
 * would feed header bytes into the stream as audio.
 */
function pcmFromCanonicalWav(raw) {
  const header = raw.subarray(0, 44);
  if (header.subarray(0, 4).toString() !== 'RIFF' || header.subarray(8, 12).toString() !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  if (header.subarray(12, 16).toString() !== 'fmt ' || header.subarray(36, 40).toString() !== 'data') {
    throw new Error('not a canonical 44-byte header (extra chunks before `data`); re-encode it');
  }
  const channels = header.readUInt16LE(22);
  const rate = header.readUInt32LE(24);
  const bits = header.readUInt16LE(34);
  if (rate !== 24000 || channels !== 1 || bits !== 16) {
    throw new Error(`need 24 kHz mono PCM16, got ${rate} Hz, ${channels} ch, ${bits}-bit`);
  }
  return raw.subarray(44);
}

// ACCELVOICE_BASE_URL points the run at another API endpoint.
const client = new AccelvoiceClient({ baseUrl: process.env.ACCELVOICE_BASE_URL });

async function run(name, fn) {
  process.stdout.write(`\n=== ${name} ===\n`);
  const started = Date.now();
  try {
    results[name] = (await fn()) ?? 'PASS';
  } catch (failed) {
    const detail = failed instanceof APIError ? `${failed.message} (code ${failed.code})` : failed.message;
    results[name] = `FAIL ${failed.constructor.name}: ${detail}`;
    console.log(`  threw ${failed.constructor.name}: ${detail}`);
  }
  console.log(`  (${Date.now() - started} ms) → ${results[name]}`);
}

// 1. Handshake: URL, Bearer auth, subprotocol, and the listener-before-open fix.
await run('handshake', async () => {
  const conn = await client.connectRealtime({ session: SESSION });
  console.log('  sessionId:', conn.sessionId);
  console.log('  sessionUpdated.type:', conn.sessionUpdated?.type);
  console.log('  server-normalized session keys:', Object.keys(conn.sessionUpdated?.session ?? {}).join(', '));
  const ok = typeof conn.sessionId === 'string' && conn.sessionUpdated?.type === 'session.updated';
  await conn.close();
  return ok ? 'PASS' : 'FAIL no session.updated on connect';
});

// 2. Heartbeat: survive several idle intervals, and have the server say so.
await run('heartbeat', async () => {
  const conn = await client.connectRealtime({ session: SESSION, heartbeatMs: 3000 });
  // The heartbeat needs a transport that can ping; a browser's cannot, and
  // there the case would exercise nothing. `heartbeatMs` reports the interval
  // actually running, so this asks rather than assumes.
  const armed = conn.heartbeatMs > 0;
  console.log('  heartbeat running at:', conn.heartbeatMs, 'ms');
  if (!armed) {
    await conn.close();
    return 'SKIP heartbeat never armed on this transport — nothing was exercised';
  }
  await new Promise((resolve) => setTimeout(resolve, 12_000));   // four intervals, idle
  console.log('  after 12 s idle, closed:', conn.closed, '(typeof', typeof conn.closed + ')');
  if (conn.closed !== false) {
    await conn.close();
    return 'FAIL the client closed a healthy connection, or `closed` is not a boolean';
  }
  // The far end must answer: a local flag cannot tell us the server is alive.
  await conn.updateSession(SESSION);
  const echoed = await conn.recv(5000);
  console.log('  server answered after the idle period:', echoed?.type);
  if (echoed?.type !== 'session.updated') {
    await conn.close();
    // An `error` event carries why. Reporting only its type would hand
    // someone the fact of a failure and none of the reason, which is an hour
    // of their evening.
    if (echoed?.type === 'error') {
      return `FAIL the server refused the exchange: ${echoed.error?.message ?? 'error event'}`
        + (echoed.error?.code ? ` (code ${echoed.error.code})` : '');
    }
    return `FAIL the server answered ${echoed?.type ?? 'nothing'} rather than session.updated`;
  }
  await conn.close();
  return echoed?.type === 'session.updated' ? 'PASS' : 'FAIL no answer after the idle period';
});

// 3. A wait for an event is not satisfied by a ping, a pong, or a failed head.
await run('timeout', async () => {
  const conn = await client.connectRealtime({ session: SESSION, heartbeatMs: 0 });
  try {
    const event = await conn.recv(2000);
    console.log('  recv resolved instead of throwing:', JSON.stringify(event).slice(0, 200));
    return 'FAIL recv resolved on an idle socket';
  } catch (failed) {
    console.log(`  threw ${failed.constructor.name}: ${failed.message}`);
    return failed instanceof TimeoutError ? 'PASS' : `FAIL wrong error type ${failed.constructor.name}`;
  } finally {
    await conn.close();
  }
});

// 4. A decision event off a live reading. The bytes are the evidence.
await run('decision', async () => {
  if (!WAV) return 'SKIP no audio given: pass a 24 kHz mono PCM16 WAV as the first argument';
  const pcm = pcmFromCanonicalWav(await readFile(WAV));
  const conn = await client.connectRealtime({ session: SESSION, heartbeatMs: 0 });
  const seen = { decision: null, eot: null, failures: [] };
  const reader = (async () => {
    for await (const event of conn.events({ timeoutMs: 30_000 })) {
      if (event.type === 'accelvoice.decision.updated') {
        if (event.status === 'ready' && !seen.decision) seen.decision = event;
        else if (event.status === 'failed') seen.failures.push(event.error?.message ?? 'decision failed');
      } else if (event.type === 'accelvoice.end_of_turn.updated' && !seen.eot) {
        seen.eot = event;
      } else if (event.type === 'conversation.item.input_audio_transcription.failed') {
        seen.failures.push(event.error?.message ?? 'transcription failed');
      } else if (event.type === 'accelvoice.session.finished') {
        break;
      }
    }
  })();
  await conn.sendPcm16(pcm, { chunkMs: 100, pace: true });
  // The heads advance on audio, not on time: without frames after the last
  // word there is nothing for the end-of-turn head to decide on.
  await conn.sendPcm16(Buffer.alloc(24_000 * 2 * 2), { chunkMs: 100, pace: true });
  conn.finishSession();
  await Promise.race([reader, new Promise((resolve) => setTimeout(resolve, 32_000))]);
  await conn.close();

  if (!seen.decision) {
    console.log('  no ready decision. the service said:', seen.failures.join('; ') || 'nothing');
    return seen.failures.length
      ? `SKIP the service is not serving: ${seen.failures.join('; ')}`
      : 'FAIL no decision and no reason given';
  }
  const event = seen.decision;
  console.log('  RAW accelvoice.decision.updated:\n' + JSON.stringify(event, null, 2));
  if (seen.eot) console.log('  RAW accelvoice.end_of_turn.updated:\n' + JSON.stringify(seen.eot, null, 2));
  const first = event.results?.[0];
  console.log('  top-level results:', Array.isArray(event.results), '· length', event.results?.length);
  console.log('  results[0].id:', first?.id, '· positional probabilities[]:', Array.isArray(first?.probabilities));
  const numeric = (first?.options ?? []).every((option) => typeof option.probability === 'number');
  console.log('  every options[].probability numeric:', numeric);
  if (!Array.isArray(event.results) || event.results.length === 0) {
    return 'FAIL results is not a non-empty array at the top level';
  }
  return numeric ? 'PASS' : 'FAIL an options[].probability is not a number';
});

console.log('\n=== results ===');
for (const [name, verdict] of Object.entries(results)) console.log(`  ${name.padEnd(10)} ${verdict}`);
const verdicts = Object.values(results).map(String);
if (verdicts.some((verdict) => verdict.startsWith('FAIL'))) process.exit(1);
if (verdicts.some((verdict) => verdict.startsWith('SKIP'))) {
  console.log('\n  A case that could not run is not a case that passed; this gate has not cleared.');
  process.exit(2);
}
