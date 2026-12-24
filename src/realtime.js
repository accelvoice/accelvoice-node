import { APIError, apiError, closedError, TimeoutError } from './errors.js';

// The input rates the realtime interface takes, as mono PCM16, and the one a
// session has when its format is left out. A frame carries at most 96,000
// bytes (128,000 base64 characters) whatever the rate.
export const PCM_SAMPLE_RATES = Object.freeze([8_000, 16_000, 24_000]);
export const PCM_SAMPLE_RATE = 24_000;
export const PCM_BYTES_PER_SECOND = PCM_SAMPLE_RATE * 2;
export const MAX_APPEND_PCM_BYTES = 96_000;
// An open session takes at most one change of its decisions a second,
// measured as the changes arrive. Two sent exactly a second apart can arrive
// closer than that when the first was held up on the way, and the second is
// then refused, so they are sent further apart than the API asks.
export const DECISIONS_UPDATE_INTERVAL_MS = 1_250;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toBase64Pcm(audio) {
  if (typeof audio === 'string') {
    if (audio.length > 128_000) {
      throw new RangeError('Base64 audio frame exceeds 128000 characters');
    }
    return audio;
  }
  const bytes = audio instanceof Uint8Array
    ? audio
    : Buffer.isBuffer(audio)
      ? audio
      : audio instanceof ArrayBuffer
        ? new Uint8Array(audio)
        : null;
  if (!bytes) {
    throw new TypeError('audio must be a Buffer, Uint8Array, ArrayBuffer, or base64 string');
  }
  if (bytes.byteLength % 2 !== 0) {
    throw new RangeError('PCM16 audio must have an even number of bytes');
  }
  if (bytes.byteLength > MAX_APPEND_PCM_BYTES) {
    throw new RangeError(`Audio frame exceeds ${MAX_APPEND_PCM_BYTES} bytes`);
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

async function loadWs() {
  try {
    const mod = await import('ws');
    return mod.WebSocket || mod.default;
  } catch {
    throw new Error('The "ws" package is required. Install it alongside accelvoice.');
  }
}

/**
 * One /v1/realtime session: audio in, server events out.
 */
export class RealtimeConnection {
  constructor(ws) {
    this._ws = ws;
    this._queue = [];
    this._waiters = [];
    this._closed = false;
    this._closeError = null;
    this._lastError = null;
    this._heartbeat = null;
    this._heartbeatMs = 0;
    this.sessionCreated = null;
    this.sessionUpdated = null;
    this.sessionId = null;
    this._sampleRate = PCM_SAMPLE_RATE;
    this._started = false;
    this._decisionsSentAt = null;
    this._decisionsIntervalMs = DECISIONS_UPDATE_INTERVAL_MS;
    // Decision changes go out one at a time, each after the one before it.
    this._decisionsTurn = Promise.resolve();

    const onMessage = (raw) => {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      let event;
      try {
        event = JSON.parse(text);
      } catch (err) {
        this._fail(err);
        return;
      }
      if (event?.type === 'error' && event.error && typeof event.error === 'object') {
        this._lastError = event.error;
      }
      this._push(event);
    };

    const onClose = (code) => {
      // 4400-4599: the API ended the session on purpose — an account limit,
      // a session too long or an idle socket. That is an error the caller
      // must see, not the end of a stream.
      if (code >= 4400 && code < 4600) {
        this._fail(closedError(code, this._lastError));
        return;
      }
      this._closed = true;
      this._drainWaiters();
    };

    const onError = (err) => {
      const error = err instanceof Error ? err : new Error(err?.message || 'Realtime WebSocket error');
      this._fail(error);
    };

    ws.on('message', onMessage);
    ws.on('close', onClose);
    ws.on('error', onError);
  }

  static async connect(baseUrl, headers, options = {}) {
    const {
      session = undefined,
      heartbeatMs = 20_000,
      handshakeTimeoutMs = 30_000,
    } = options;

    const wsBase = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const url = `${wsBase}/v1/realtime`;

    const Ctor = await loadWs();
    // The client does not offer compression: the frames are small JSON and
    // base64 PCM that gain little from it.
    const socket = new Ctor(url, ['realtime'], { headers, perMessageDeflate: false });

    // The connection's own listeners go on before the handshake is awaited. A
    // server is free to write session.created into the same packet as the 101
    // response, and an implementation that delivers it in the tick that opens
    // the socket drops it on the floor if nothing is listening yet.
    const conn = new RealtimeConnection(socket);

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error(`Realtime WebSocket handshake timed out after ${handshakeTimeoutMs} ms`));
          }
        }, handshakeTimeoutMs);

        const finish = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };

        if (socket.readyState === 1) {
          finish(null);
          return;
        }

        socket.once('open', () => finish(null));
        socket.once('unexpected-response', (_req, res) => {
          finish(apiError(res.statusCode ?? 0, res.headers, null, {
            message: 'Connection refused',
            defaultCode: 'handshake_failed',
          }));
        });
        socket.once('error', (err) => finish(err));
      });

      conn._startHeartbeat(heartbeatMs);

      const created = await conn._expect('session.created', handshakeTimeoutMs);
      conn.sessionCreated = created;
      conn.sessionId = created?.session?.id ?? null;
      if (session) {
        await conn.updateSession(session);
        conn.sessionUpdated = await conn._expect('session.updated', handshakeTimeoutMs);
      }
      return conn;
    } catch (err) {
      await conn.close();
      throw err;
    }
  }

  /**
   * Whether this connection is finished: closed, failed, or never opened.
   *
   * Public because the alternative is reading `_closed`, and a check written
   * against a property that does not exist — `!conn.closed` on `undefined` —
   * passes against a dead socket as happily as a live one.
   */
  get closed() {
    return this._closed || !this._ws || this._ws.readyState >= 2;
  }

  /** The ping interval running, in milliseconds; 0 when the heartbeat is off. */
  get heartbeatMs() {
    return this._heartbeat ? this._heartbeatMs : 0;
  }

  /**
   * Ping on an interval, and fail the connection when a ping goes unanswered.
   *
   * A socket that nothing is saying anything on looks idle to everything
   * between here and the server, and a session is meant to sit quiet while
   * nobody is speaking. The pong also makes a server that has gone away say
   * so, instead of the next `recv` waiting out its whole timeout.
   */
  _startHeartbeat(intervalMs) {
    if (!intervalMs) return;
    this._heartbeatMs = intervalMs;
    let awaitingPong = false;
    this._ws.on('pong', () => { awaitingPong = false; });
    this._heartbeat = setInterval(() => {
      if (this._closed) return;
      if (awaitingPong) {
        this._fail(new Error(`Realtime server did not answer a ping within ${intervalMs} ms`));
        try { this._ws.terminate(); } catch { /* already gone */ }
        return;
      }
      awaitingPong = true;
      try { this._ws.ping(); } catch { /* the close handler takes it from here */ }
    }, intervalMs);
    // Node should not stay alive for the heartbeat of a connection nobody is
    // reading from.
    this._heartbeat.unref?.();
  }

  _stopHeartbeat() {
    if (this._heartbeat) {
      clearInterval(this._heartbeat);
      this._heartbeat = null;
    }
  }

  _push(event) {
    if (this._waiters.length > 0) {
      const waiter = this._waiters.shift();
      waiter.resolve(event);
    } else {
      this._queue.push(event);
    }
  }

  _fail(error) {
    this._closed = true;
    this._closeError = error;
    this._stopHeartbeat();
    while (this._waiters.length > 0) {
      const waiter = this._waiters.shift();
      waiter.reject(error);
    }
  }

  _drainWaiters() {
    this._stopHeartbeat();
    while (this._waiters.length > 0) {
      const waiter = this._waiters.shift();
      waiter.resolve(null);
    }
  }

  async _expect(expectedType, timeoutMs) {
    const event = await this.recv(timeoutMs);
    if (!event) {
      throw new Error(`Realtime stream closed before ${expectedType}`);
    }
    if (event.type === 'error') {
      throw new APIError(event.error || {});
    }
    if (event.type !== expectedType) {
      throw new Error(`Expected ${expectedType}, received ${String(event.type)}`);
    }
    return event;
  }

  sendEvent(event) {
    if (this._closed || this._ws.readyState !== 1) {
      throw new Error('RealtimeConnection is not open');
    }
    this._ws.send(JSON.stringify(event));
  }

  /**
   * The rate this session's audio is sent at: what `audio.input.format.rate`
   * was set to, or PCM_SAMPLE_RATE. sendPcm16 frames and paces by it.
   */
  get sampleRate() {
    return this._sampleRate;
  }

  /**
   * Configure the session, or change its decisions once it has started.
   *
   * Before the first audio, anything may be set. After it, only
   * `decisions.questions` and `decisions.messages` may change; any other
   * field is refused with `session_already_started`.
   *
   * The API takes at most one change of the decisions a second, so a second
   * one sent sooner waits here for its turn rather than being refused. The
   * `session.updated` that follows echoes what was applied.
   */
  async updateSession(session, eventId) {
    const payload = { type: 'session.update', session };
    if (eventId !== undefined) payload.event_id = eventId;
    const rate = session?.audio?.input?.format?.rate;
    if (rate !== undefined && !this._started) this._sampleRate = rate;
    if (!session?.decisions) {
      this.sendEvent(payload);
      return;
    }
    const turn = this._decisionsTurn.then(async () => {
      if (this._started && this._decisionsSentAt !== null) {
        const wait = this._decisionsSentAt + this._decisionsIntervalMs - Date.now();
        if (wait > 0) await sleep(wait);
      }
      this.sendEvent(payload);
      this._decisionsSentAt = Date.now();
    });
    // A refused send fails its own caller, not the changes queued after it.
    this._decisionsTurn = turn.catch(() => {});
    return turn;
  }

  appendAudio(audio, eventId) {
    const payload = { type: 'input_audio_buffer.append', audio: toBase64Pcm(audio) };
    if (eventId !== undefined) payload.event_id = eventId;
    this.sendEvent(payload);
    this._started = true;
  }

  async sendPcm16(pcm, { chunkMs = 100, pace = true } = {}) {
    const bytes = pcm instanceof Uint8Array
      ? pcm
      : Buffer.isBuffer(pcm)
        ? pcm
        : pcm instanceof ArrayBuffer
          ? new Uint8Array(pcm)
          : null;
    if (!bytes) throw new TypeError('pcm must be a Buffer, Uint8Array, or ArrayBuffer');
    if (bytes.byteLength % 2 !== 0) throw new RangeError('PCM16 audio must have an even number of bytes');
    if (!Number.isFinite(chunkMs) || chunkMs < 10 || chunkMs > 2000) {
      throw new RangeError('chunkMs must be between 10 and 2000');
    }
    const bytesPerSecond = this._sampleRate * 2;
    const frameBytes = Math.min(
      MAX_APPEND_PCM_BYTES,
      Math.max(2, Math.floor((chunkMs * (bytesPerSecond / 1000)) / 2) * 2),
    );
    let deadline = Date.now();
    for (let offset = 0; offset < bytes.byteLength; offset += frameBytes) {
      const chunk = bytes.subarray(offset, Math.min(offset + frameBytes, bytes.byteLength));
      this.appendAudio(chunk);
      if (pace) {
        deadline = Math.max(deadline, Date.now()) + (chunk.byteLength / bytesPerSecond) * 1000;
        const delay = deadline - Date.now();
        if (delay > 0) await sleep(delay);
      }
    }
  }

  commitAudio(eventId) {
    const payload = { type: 'input_audio_buffer.commit' };
    if (eventId !== undefined) payload.event_id = eventId;
    this.sendEvent(payload);
  }

  finishSession(eventId) {
    const payload = { type: 'accelvoice.session.finish' };
    if (eventId !== undefined) payload.event_id = eventId;
    this.sendEvent(payload);
  }

  setPlayback(active, eventId) {
    const payload = { type: 'accelvoice.playback', active: Boolean(active) };
    if (eventId !== undefined) payload.event_id = eventId;
    this.sendEvent(payload);
  }

  /**
   * The next server event, or null once the socket has closed.
   *
   * Throws {@link TimeoutError} if nothing arrives in time. The API is quiet
   * when the caller is: a long silence is not a fault, so a timeout here is
   * worth far more than the default on a session that is meant to idle.
   *
   * @param {number} [timeoutMs]
   * @returns {Promise<import('./index.js').RealtimeServerEvent | null>}
   */
  async recv(timeoutMs = 120_000) {
    if (this._queue.length > 0) {
      return this._queue.shift();
    }
    if (this._closeError) {
      throw this._closeError;
    }
    if (this._closed) {
      return null;
    }
    return await new Promise((resolve, reject) => {
      const waiter = {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const idx = this._waiters.indexOf(waiter);
        if (idx >= 0) this._waiters.splice(idx, 1);
        reject(new TimeoutError(`No realtime event within ${timeoutMs} ms`));
      }, timeoutMs);
      this._waiters.push(waiter);
    });
  }

  /**
   * Every server event, until the socket closes or the session finishes.
   *
   * Stops on `accelvoice.session.finished`, which is the last event of a
   * session finished on purpose.
   *
   * An `error` event is yielded like any other, because it is not fatal: one
   * rejected event or one reading that failed reports there and the session
   * carries on. Pass `raiseOnError: true` to get an {@link APIError} instead,
   * for code that would rather stop than read past a failure.
   *
   * When the API ends the session itself — an account limit, the session's
   * maximum length (`session_duration_exceeded`) or no audio for too long
   * (`input_idle_timeout`) — its `error` event is yielded, and then an
   * {@link APIError} is thrown with `closeCode` set. Nothing reconnects: a
   * new session is the caller's decision.
   *
   * @param {{ timeoutMs?: number, raiseOnError?: boolean }} [options]
   */
  async *events({ timeoutMs = 120_000, raiseOnError = false } = {}) {
    while (true) {
      const event = await this.recv(timeoutMs);
      if (event === null) return;
      if (raiseOnError && event.type === 'error') {
        throw new APIError(event.error || {});
      }
      yield event;
      if (event.type === 'accelvoice.session.finished') return;
    }
  }

  [Symbol.asyncIterator]() {
    return this.events();
  }

  /** Close the socket. Safe to call twice; a session already finished is already closed. */
  async close() {
    this._closed = true;
    this._drainWaiters();
    if (this._ws && this._ws.readyState < 2) {
      this._ws.close();
    }
  }
}
