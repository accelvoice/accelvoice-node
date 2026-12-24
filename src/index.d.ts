/**
 * Official Node.js SDK for the Accelvoice v1 realtime API.
 *
 * What a session asks for is the `*Config` types; what comes back on the
 * socket is `RealtimeServerEvent`.
 */

export const DEFAULT_BASE_URL: string;
export const SDK_VERSION: string;

/** The rates the realtime interface takes, as mono PCM16. */
export type SampleRate = 8000 | 16000 | 24000;
/** 8000, 16000 and 24000. */
export const PCM_SAMPLE_RATES: readonly SampleRate[];
/** The rate a session has when its format is left out: 24 kHz. */
export const PCM_SAMPLE_RATE: 24000;
/** 48,000 — one second of {@link PCM_SAMPLE_RATE} audio. */
export const PCM_BYTES_PER_SECOND: number;
/** 96,000 — the most audio one `input_audio_buffer.append` may carry, at any rate. */
export const MAX_APPEND_PCM_BYTES: number;
/** How far apart the SDK sends changes of an open session's decisions: a second, the API's limit, and room for the network. */
export const DECISIONS_UPDATE_INTERVAL_MS: number;
/** The error codes an open session ends with when nothing went wrong but time. */
export const SESSION_ENDED_CODES: readonly string[];

// ---------------------------------------------------------------------------
// What a session asks for
// ---------------------------------------------------------------------------

/**
 * One answer a question may be given, and the words for it.
 *
 * `id` is unique within its question.
 */
export interface DecisionOption {
  id: string;
  text: string;
}

/**
 * One question, asked of the audio on every update.
 *
 * The question's wording is its whole specification — there is no tool name
 * and no schema behind it — so the wording is the lever that moves results.
 *
 * A question is answered from the audio, not from a transcript of it, so it
 * may be about what was said or about how it was said: the caller's intent,
 * or whether they sound hesitant, hurried or upset.
 *
 * `id` is unique within the session and does not start with `__accelvoice`.
 * Between 2 and 26 `options`.
 */
export interface DecisionQuestion {
  id: string;
  question: string;
  options: DecisionOption[];
}

export interface ContextMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * The questions asked of the audio, and how they are read.
 *
 * Off when left out or `null`. `questions` is required: 1 to 10 of them, and
 * 3000 characters between them, counting every question's text and every
 * option's text together.
 *
 * `messages` is the conversation so far, up to 6 of them and 2000
 * characters in all, which is what makes "yes" an answer to something. It is
 * read exactly as given: each list sent replaces the last.
 * `window_ms` is how far back in the audio a reading looks: 2000 to 60000,
 * 30000 by default.
 * `interval_ms` is how often a reading is reported: 250 to 1000, 250 by
 * default.
 *
 * A reading looks back `window_ms` whatever turns that covers, so an answer
 * given in one turn can still be read in the next. `reset_each_turn` starts
 * every turn's readings with no memory of the audio before it, false by
 * default. It needs `turn_detection`: without it there are no turns to reset
 * on, and the setting is refused.
 */
export interface DecisionsConfig {
  questions: DecisionQuestion[];
  messages?: ContextMessage[];
  window_ms?: number;
  interval_ms?: number;
  reset_each_turn?: boolean;
}

/**
 * What an open session takes after its first audio: new questions, the
 * conversation as it now stands, or both. Whichever is left out stays as it was.
 */
export interface DecisionsUpdate {
  questions?: DecisionQuestion[];
  messages?: ContextMessage[];
}

/** A `session.update` sent after the first audio. Only `decisions` may change. */
export interface RealtimeSessionUpdate {
  decisions: DecisionsUpdate;
}

/**
 * Transcription for the session: off when left out or `null`, on with `{}`.
 *
 * `language` is the caller's, as a two-letter code, when you know it: one of
 * `ar`, `de`, `el`, `en`, `es`, `fr`, `he`, `it`, `ja`, `ko`, `nl`, `pl`,
 * `pt`, `ru`, `vi`, `zh`. `'auto'`, or leaving it out, detects whichever of
 * them is spoken; the two are the same setting. `session.updated` echoes the
 * one in force, as two letters, or `'auto'` when detecting. Either way, each
 * transcript event names the language it was transcribed in.
 *
 * `interim_results` reports interim transcripts — the turn's transcript as it
 * grows, before it is final — in `accelvoice.transcript.updated`, with its
 * word timings.
 */
export interface TranscriptionConfig {
  language?: string;
  interim_results?: boolean;
}

/**
 * Mono PCM16 at 8, 16 or 24 kHz; 24 kHz when left out.
 *
 * Send audio at the rate it was captured at rather than resampling it first:
 * telephone audio is 8 kHz, and sent as it is it costs a third of the
 * bandwidth and loses nothing.
 */
export interface AudioFormatConfig {
  type: 'audio/pcm';
  rate: SampleRate;
}

/**
 * Silence closes the turn, whether or not the caller had finished.
 *
 * `silence_duration_ms` is how much of it: 800 to 5000, 800 by default.
 * `threshold` is how sure the voice detector must be that a sound is speech:
 * 0 to 1, 0.5 by default. `prefix_padding_ms` is how much audio before the
 * speech belongs to the turn: 0 to 2000, 320 by default. No end-of-turn
 * reading is reported.
 *
 * `interruption_duration_ms` is 160 to 480 in steps of 80, 320 by default:
 * the speech it takes to open a turn while your audio is playing.
 */
export interface ServerVADConfig {
  type: 'server_vad';
  threshold?: number;
  prefix_padding_ms?: number;
  silence_duration_ms?: number;
  interruption_duration_ms?: number;
}

/**
 * A pause closes the turn only when the caller sounds finished.
 *
 * When the caller goes quiet, the end-of-turn reading decides. A pause that
 * does not sound finished is held open: speech that resumes continues the
 * same turn and the same transcript. `eagerness` sets how sure the reading
 * must be and how long a pause is held at most: `high` closes soonest and
 * holds up to 1.5 s, `medium` up to 2.5 s, `low` waits for more certainty and
 * holds up to 4 s. `auto`, the default, is `medium`.
 *
 * `interruption_duration_ms` is 160 to 480 in steps of 80, 320 by default:
 * the speech it takes to open a turn while your audio is playing.
 *
 * This is the one mode that reports `accelvoice.end_of_turn.updated`.
 */
export interface SemanticVADConfig {
  type: 'semantic_vad';
  eagerness?: 'low' | 'medium' | 'high' | 'auto';
  interruption_duration_ms?: number;
}

/**
 * How input audio arrives and how turns are found in it.
 *
 * `transcription` and `turn_detection` are each off when left out or `null`.
 * With turn detection off nothing is reported about turns: no
 * `speech_started` / `speech_stopped` and no end-of-turn reading.
 */
export interface RealtimeAudioInputConfig {
  format?: AudioFormatConfig;
  transcription?: TranscriptionConfig | null;
  turn_detection?: ServerVADConfig | SemanticVADConfig | null;
}

export interface RealtimeAudioConfig {
  input?: RealtimeAudioInputConfig;
}

/**
 * A realtime session, as the API takes it.
 *
 * Three features, each off until it is named: `audio.input.transcription`,
 * `audio.input.turn_detection` and `decisions`.
 *
 * Every field is optional and the server fills the rest in, so a
 * configuration says what this code wants and stays quiet about the rest. The
 * bounds noted on these types are the server's: it refuses a value outside
 * them rather than clamping it.
 */
export interface RealtimeSessionConfig {
  /** Optional: accel1 is the only model, and what a session gets when none is named. */
  model?: 'accel1';
  audio?: RealtimeAudioConfig;
  decisions?: DecisionsConfig | null;
}

/**
 * What `getRealtimeSession` reports about a live session.
 *
 * `session` is the configuration as the server normalized it, not as it was
 * sent.
 */
// ---------------------------------------------------------------------------
// What comes back
// ---------------------------------------------------------------------------

/**
 * One option of an authored question, with the score it was given.
 *
 * `probability` is present on every option of a `ready` reading. `text` is
 * echoed back for the options that were authored with one.
 */
export interface ScoredOption {
  id: string;
  text?: string;
  probability: number;
}

/**
 * One authored question's answer, scored across its options.
 *
 * `options` carries the score beside the option it belongs to;
 * `probabilities` is the same numbers in the order the options were authored,
 * for code that would rather index than look up. A live payload carries both,
 * with identical values in the same order — use whichever reads better, not
 * both.
 *
 * `selected_option_id` is the service's own argmax. Reading it saves computing
 * one, at the cost of trusting the service's tie-breaking rather than yours.
 */
export interface DecisionResult {
  id: string;
  options: ScoredOption[];
  probabilities?: number[];
  selected_option_id?: string;
}

/** The stretch of input audio a reading was made over. */
export interface AudioWindow {
  start_ms: number;
  end_ms: number;
}

/**
 * `ready` is the only status whose results are worth reading. `pending` is
 * the model warming up and `no_input` is silence. A reading the model could
 * not make is skipped, not reported.
 */
export type AnalysisStatus = 'ready' | 'pending' | 'no_input';

/** How each feature finished, one entry per feature that was asked for. */
export interface AnalysisFeatures {
  transcription?: string;
  /** `failed` when at least one decision in the session was lost; the session itself still completed. */
  decisions?: string;
  /** Only under `semantic_vad`. */
  end_of_turn?: string;
}

/**
 * The answer so far.
 *
 * Sent every `decisions.interval_ms` of audio while a turn is open, long before
 * the transcript is final. `results` is empty unless `status` is `ready`.
 */
export interface DecisionUpdatedEvent {
  type: 'accelvoice.decision.updated';
  status: AnalysisStatus;
  results: DecisionResult[];
  /** True on the one reading made as the turn closes, over the whole of it. */
  final?: boolean;
  window?: AudioWindow;
  item_id?: string;
  elapsed_ms?: number;
  event_id?: string;
}

/**
 * Has the caller finished speaking?
 *
 * Reported only under `semantic_vad`, where it decides when a turn closes:
 * `status` is `eot` when `probability` has reached `threshold` and `hold`
 * while a pause is held open. `threshold` is the bar `eagerness` picked: 0.5
 * for `high`, 0.6 for `medium` and `auto`, 0.75 for `low`.
 *
 * The audio is still being decoded at that moment — the last word is in
 * flight, so wait for the turn's transcript rather than acting on `eot`
 * alone.
 */
export interface EndOfTurnUpdatedEvent {
  type: 'accelvoice.end_of_turn.updated';
  status: 'eot' | 'hold';
  probability: number;
  threshold: number;
  item_id?: string;
  window?: AudioWindow;
  event_id?: string;
}

/**
 * A transcript view as it grows. Opt in with `accelvoice.transcript`.
 *
 * `status` is `provisional` until `final` is true.
 */
export interface TranscriptUpdatedEvent {
  type: 'accelvoice.transcript.updated';
  status: 'provisional' | 'completed' | 'failed';
  text: string;
  final: boolean;
  view?: string;
  segment_id?: string;
  item_id?: string;
  window?: AudioWindow;
  /**
   * The language this text was transcribed in, as a two-letter code: the one
   * set in `transcription.language`, or the one detected. Detection can
   * change its mind as the caller goes on.
   */
  language?: string;
  /** How sure the API is of `language`, 0 to 1; 1 when it was set. */
  language_confidence?: number;
  event_id?: string;
}

/**
 * The last event on the socket, answering `finishSession()`.
 *
 * `events()` stops when it arrives.
 */
export interface SessionFinishedEvent {
  type: 'accelvoice.session.finished';
  status: 'completed' | 'failed';
  request_event_id?: string;
  through_audio_ms: number;
  features: AnalysisFeatures;
  event_id?: string;
}

/** New transcript text only — not the transcript so far. */
export interface TranscriptionDeltaEvent {
  type: 'conversation.item.input_audio_transcription.delta';
  delta: string;
  item_id?: string;
  content_index?: number;
  event_id?: string;
}

/** The turn's text, once the decoder has caught up with the audio. */
export interface TranscriptionCompletedEvent {
  type: 'conversation.item.input_audio_transcription.completed';
  transcript: string;
  item_id?: string;
  content_index?: number;
  /**
   * The language the turn was transcribed in, as a two-letter code: the one
   * set in `transcription.language`, or the one detected.
   */
  language?: string;
  /** How sure the API is of `language`, 0 to 1; 1 when it was set. */
  language_confidence?: number;
  event_id?: string;
}

/** The first event, carrying the session's id. */
export interface SessionCreatedEvent {
  type: 'session.created';
  session: Record<string, unknown>;
  event_id?: string;
}

/**
 * The session as the server normalized it.
 *
 * Worth reading: the server fills in every default and this is what it chose,
 * not what was sent.
 */
export interface SessionUpdatedEvent {
  type: 'session.updated';
  session: Record<string, unknown>;
  event_id?: string;
}

/**
 * One request was refused. The session stays open.
 *
 * It is about something the client sent, and it is not fatal: the socket
 * goes on. A decision the model could not compute is not reported here; it
 * is skipped, and the next reading arrives as usual. `events({ raiseOnError: true })` turns it into an
 * {@link APIError} for code that would rather stop.
 *
 * `error.code` says what kind of thing was wrong and is the field to branch
 * on: `unknown_field`, `out_of_range`, `too_many_items`, `nothing_requested`, `duplicate_id`,
 * `unsupported_event`, `session_already_started`,
 * `input_audio_buffer_commit_empty` and the rest. `error.param` says where,
 * and `error.message` is for a person.
 *
 * Some end the session: `session_duration_exceeded` (the session reached its
 * maximum length) and `input_idle_timeout` (no audio for too long) arrive
 * with status 408 and the socket then closes with 4408; an account limit
 * closes it with 4000 plus its status. `events()` throws after them.
 */
export interface RealtimeErrorEvent {
  type: 'error';
  error: Record<string, unknown>;
  event_id?: string;
}

/** Any server event: its `type`, and the keys that event carries. */
export interface RealtimeEvent {
  type: string;
  [key: string]: unknown;
}

/** A turn opened; `audio_start_ms` is where in the session's audio the speech began. */
export interface SpeechStartedEvent {
  type: 'input_audio_buffer.speech_started';
  event_id?: string;
  item_id?: string;
  audio_start_ms?: number;
}

/** The turn's speech ended; `audio_end_ms` is where in the session's audio. */
export interface SpeechStoppedEvent {
  type: 'input_audio_buffer.speech_stopped';
  event_id?: string;
  item_id?: string;
  audio_end_ms?: number;
}

/** The audio heard so far was closed as one item. */
export interface AudioCommittedEvent {
  type: 'input_audio_buffer.committed';
  event_id?: string;
  item_id?: string;
}

/** No transcript for this item; `error` says why, in the shape of an `error` event's. */
export interface TranscriptionFailedEvent {
  type: 'conversation.item.input_audio_transcription.failed';
  event_id?: string;
  item_id?: string;
  content_index?: number;
  error?: Record<string, unknown>;
}

/**
 * The caller started speaking over your audio. Sent while playback is
 * active; the turn opens only if the speech lasts
 * `turn_detection.interruption_duration_ms`.
 */
export interface InterruptionPendingEvent {
  type: 'accelvoice.interruption.pending';
  event_id?: string;
  item_id?: string;
  audio_start_ms?: number;
}

/** Speech over your audio that did not open a turn; `reason` says why it fell short. */
export interface InterruptionRejectedEvent {
  type: 'accelvoice.interruption.rejected';
  event_id?: string;
  item_id?: string;
  reason?: string;
}

/**
 * Anything the socket sends. Narrow on `type` to get one of the shapes above.
 *
 * Every event type the API sends today is in this union, each with its
 * fields. An event added to the API after this release still arrives at
 * runtime; cast it to {@link RealtimeEvent} to read it.
 */
export type RealtimeServerEvent =
  | DecisionUpdatedEvent
  | EndOfTurnUpdatedEvent
  | TranscriptUpdatedEvent
  | SessionFinishedEvent
  | TranscriptionDeltaEvent
  | TranscriptionCompletedEvent
  | SessionCreatedEvent
  | SessionUpdatedEvent
  | RealtimeErrorEvent
  | SpeechStartedEvent
  | SpeechStoppedEvent
  | AudioCommittedEvent
  | TranscriptionFailedEvent
  | InterruptionPendingEvent
  | InterruptionRejectedEvent;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * A request the API refused, with everything it said about why.
 *
 * `requestId` is the one to quote when asking about a specific failure.
 * `retryable` says whether trying again can work at all.
 */
export class APIError extends Error {
  readonly error: Record<string, unknown>;
  readonly status: number | null;
  readonly type: string | null;
  readonly code: string | null;
  readonly param: string | null;
  readonly requestId: string | null;
  /** The API's own words; `message` is `"<code>: <apiMessage> (request <requestId>)"`. */
  readonly apiMessage: string;
  /** Seconds to wait before trying again, when the API sent them. */
  readonly retryAfter: number | null;
  /** True only for `rate_limit`, `capacity_exceeded` and `service_unavailable`, unless the API said otherwise. */
  readonly retryable: boolean;
  /** Set when the API ended an open session: 4000 plus the status, such as 4408. */
  readonly closeCode: number | null;
  /**
   * Whether the API ended an open session the way sessions end: it ran its
   * full length, heard no audio for too long, or was closed with no reason
   * given. The call it served may well go on, in a new session.
   */
  readonly sessionEnded: boolean;

  constructor(
    error: Record<string, unknown>,
    options?: { status?: number | null; retryAfter?: number | null; closeCode?: number | null },
  );
}

/**
 * Nothing arrived in the time allowed.
 *
 * Thrown by every wait this SDK makes — `recv` and `events` — so one
 * `catch` covers them all.
 */
export class TimeoutError extends Error {
  constructor(message: string);
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface AccelvoiceClientOptions {
  /**
   * Defaults to `process.env.ACCELVOICE_API_KEY`.
   *
   * An account credential: keep it on a server, never in a browser or an app.
   */
  apiKey?: string;
  /** `https` only, except for localhost: the key travels with every connection. */
  baseUrl?: string;
}

export interface ConnectRealtimeOptions {
  /**
   * The session to open with. Sent as `session.update` the moment the socket
   * opens, and the connection waits for the server's `session.updated` before
   * resolving, so the configuration is in force before the first frame.
   */
  session?: RealtimeSessionConfig;
  /**
   * Milliseconds between pings. Keeps an idle socket alive through anything
   * counting idle time, and fails the connection when the server stops
   * answering. 0 turns it off.
   */
  heartbeatMs?: number;
  /** How long to wait for the socket, then for each session event. */
  handshakeTimeoutMs?: number;
}

/** One `/v1/realtime` session: audio in, server events out. */
export class RealtimeConnection implements AsyncIterable<RealtimeServerEvent> {
  readonly sessionCreated: SessionCreatedEvent | null;
  /** The session as the server normalized it, from the opening handshake. */
  readonly sessionUpdated: SessionUpdatedEvent | null;
  readonly sessionId: string | null;
  /**
   * Whether this connection is finished: closed, failed, or never opened.
   *
   * Use this rather than reaching for a private field — a liveness check
   * written against a name that does not exist passes against a dead socket
   * as happily as a live one.
   */
  readonly closed: boolean;
  /** The ping interval running, in milliseconds; 0 when the heartbeat is off. */
  readonly heartbeatMs: number;
  /**
   * The rate this session's audio is sent at: what `audio.input.format.rate`
   * was set to before the first audio, or {@link PCM_SAMPLE_RATE}.
   * {@link sendPcm16} frames and paces by it.
   */
  readonly sampleRate: SampleRate;

  /** Send a client event the SDK has no method for. */
  sendEvent(event: Record<string, unknown>): void;
  /**
   * Configure the session, or change its decisions once it has started.
   *
   * Before the first audio, anything may be set. After it, only
   * `decisions.questions` and `decisions.messages` may change; any other
   * field is refused with `session_already_started`.
   *
   * The API takes at most one change of the decisions a second, so one sent
   * sooner waits for its turn rather than being refused; the promise
   * resolves once it is sent.
   */
  updateSession(session: RealtimeSessionConfig | RealtimeSessionUpdate, eventId?: string): Promise<void>;
  /** One frame of mono PCM16 at {@link sampleRate}, at most {@link MAX_APPEND_PCM_BYTES}. */
  appendAudio(audio: Uint8Array | ArrayBuffer | string, eventId?: string): void;
  /**
   * Stream PCM16 as a series of frames.
   *
   * `pace: true` sends it in real time, as a live caller would; false sends it
   * as fast as the socket takes it, which is what a test or a file wants.
   *
   * **The audio must be at the session's {@link sampleRate}.** Headerless PCM
   * carries no rate, so nothing here can check it, and a buffer at another
   * rate fails silently twice over: the service hears it at the wrong pitch,
   * and it is framed and paced at the wrong speed — 16 kHz audio sent to a
   * 24 kHz session streams 1.5x faster than real time. The decision and end-of-turn readings
   * advance on audio, so the whole turn arrives compressed, readings land at
   * the wrong offsets against the words, and any latency measured from it is
   * meaningless. Set `audio.input.format.rate` to the rate the audio was
   * captured at.
   */
  sendPcm16(
    pcm: Uint8Array | ArrayBuffer,
    options?: { chunkMs?: number; pace?: boolean },
  ): Promise<void>;
  /**
   * Close the audio heard so far: its transcript completes and its decisions
   * give a final reading. Rarely needed; turn detection does this for you.
   */
  commitAudio(eventId?: string): void;
  /** Finish the session; answered by `accelvoice.session.finished`, then close. */
  finishSession(eventId?: string): void;
  /**
   * Say whether your own audio is playing to the caller. While it is, a turn
   * opens only once `turn_detection.interruption_duration_ms` of sustained speech has been
   * heard; a burst that falls short is `accelvoice.interruption.rejected`.
   */
  setPlayback(active: boolean, eventId?: string): void;
  /** @throws {TimeoutError} */
  recv(timeoutMs?: number): Promise<RealtimeServerEvent | null>;
  events(options?: {
    timeoutMs?: number;
    raiseOnError?: boolean;
  }): AsyncGenerator<RealtimeServerEvent>;
  [Symbol.asyncIterator](): AsyncGenerator<RealtimeServerEvent>;
  close(): Promise<void>;
}

export class AccelvoiceClient {
  readonly baseUrl: string;

  constructor(options?: AccelvoiceClientOptions);

  /** Open a `/v1/realtime` session. */
  connectRealtime(options?: ConnectRealtimeOptions): Promise<RealtimeConnection>;
}
