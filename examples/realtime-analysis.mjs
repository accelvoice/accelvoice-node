/**
 * Example: stream an 8, 16 or 24 kHz mono PCM16 WAV file to Accelvoice /v1/realtime.
 *
 * Usage:
 *   export ACCELVOICE_API_KEY="av_live_..."
 *   node examples/realtime-analysis.mjs sample_24k.wav
 */
import { readFile } from 'node:fs/promises';
import { AccelvoiceClient, APIError, PCM_SAMPLE_RATES, TimeoutError } from 'accelvoice';

const wavPath = process.argv[2];
const baseUrl = process.argv[3] || 'https://api.accelvoice.io';
if (!wavPath) {
  console.error('Usage: node examples/realtime-analysis.mjs <mono-pcm16.wav> [baseUrl]');
  process.exit(1);
}

const raw = await readFile(wavPath);
// Minimal 44-byte canonical WAV header strip for demonstration.
const rate = raw.readUInt32LE(24);
if (!PCM_SAMPLE_RATES.includes(rate)) {
  console.error(`Expected a WAV at one of ${PCM_SAMPLE_RATES.join(', ')} Hz, got ${rate}`);
  process.exit(1);
}
const pcm = raw.subarray(44);

const client = new AccelvoiceClient({ baseUrl });
try {
  const conn = await client.connectRealtime({
    session: {
      audio: {
        input: {
          format: { type: 'audio/pcm', rate },
          transcription: {},
          // A pause closes the turn only when the caller sounds finished.
          turn_detection: { type: 'semantic_vad' },
        },
      },
      decisions: {
        questions: [{
          id: 'cancel_intent',
          question: 'Does the caller want to cancel?',
          options: [
            { id: 'yes', text: 'Yes' },
            { id: 'no', text: 'No' },
          ],
        }],
      },
    },
  });

  console.log('Connected:', conn.sessionId);
  const sendTask = (async () => {
    await conn.sendPcm16(pcm, { chunkMs: 100, pace: true });
    conn.finishSession();
  })();

  for await (const event of conn.events()) {
    if (event.type === 'accelvoice.decision.updated' && event.status === 'ready') {
      for (const result of event.results) {
        const best = result.options.reduce((a, b) => (b.probability > a.probability ? b : a));
        console.log(`${result.id}: ${best.id} (${best.probability.toFixed(2)})`);
      }
    } else {
      console.log(JSON.stringify(event));
    }
  }
  await sendTask;
  await conn.close();
} catch (err) {
  if (err instanceof APIError) {
    console.error(`APIError [${err.status}/${err.code}]: ${err.message}`);
    process.exit(1);
  }
  if (err instanceof TimeoutError) {
    console.error(`Nothing arrived in time: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
