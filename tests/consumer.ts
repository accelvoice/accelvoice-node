import {
  AccelvoiceClient, APIError, TimeoutError,
  type RealtimeServerEvent, type RealtimeAudioInputConfig,
  type DecisionResult, type RealtimeSessionUpdate,
} from 'accelvoice';

// The named config types a Node developer could not reach before.
const input: RealtimeAudioInputConfig = {
  format: { type: 'audio/pcm', rate: 8000 },
  turn_detection: { type: 'semantic_vad' },
};

function read(event: RealtimeServerEvent): string {
  // Narrowing on `type` must give the shape, with no casts.
  if (event.type === 'accelvoice.decision.updated' && event.status === 'ready') {
    const results: DecisionResult[] = event.results;
    const best = results[0].options.reduce((a, b) => (b.probability > a.probability ? b : a));
    return `${results[0].id}=${best.id}:${best.probability.toFixed(2)}`;
  }
  if (event.type === 'accelvoice.end_of_turn.updated') {
    return `eot ${event.probability} >= ${event.threshold}`;
  }
  if (event.type === 'conversation.item.input_audio_transcription.completed') {
    // Each transcript names the language it was transcribed in.
    return `${event.language ?? '?'} ${event.language_confidence ?? 0} ${event.transcript}`;
  }
  if (event.type === 'accelvoice.transcript.updated') {
    return `${event.language ?? '?'} ${event.text}`;
  }
  return event.type;
}

async function main() {
  const client = new AccelvoiceClient({ apiKey: 'k' });
  const conn = await client.connectRealtime({ session: { audio: { input } }, heartbeatMs: 20000 });
  // Mid-session, only the decisions change, and the change is awaited.
  const update: RealtimeSessionUpdate = { decisions: { messages: [{ role: 'user', content: 'Yes' }] } };
  await conn.updateSession(update);
  try {
    for await (const event of conn.events()) console.log(read(event));
  } catch (failed) {
    if (failed instanceof TimeoutError) console.log('timed out');
    else if (failed instanceof APIError && failed.sessionEnded) console.log('start a new session');
    else if (failed instanceof APIError && failed.retryable) console.log(failed.requestId);
    else throw failed;
  }
}
void main();

// The events this SDK leaves open are still named, so handling one is
// checked spelling rather than a string nobody vouches for.
function handleOther(event: RealtimeServerEvent) {
  if (event.type === 'input_audio_buffer.committed') return 'committed';
  if (event.type === 'input_audio_buffer.speech_started') return `speech at ${event.audio_start_ms ?? 0} ms`;
  return '';
}
void handleOther;
