/**
 * What the v1 API throws, and the one place a response becomes an error.
 */

// The code to report when a refused request carried no code of its own. The
// status is all there is to go on at that point.
const CODE_BY_STATUS = {
  401: 'unauthorized',
  403: 'forbidden',
  429: 'rate_limit',
  503: 'service_unavailable',
};

// Waiting can cure these, and only these. `quota_exceeded` and
// `concurrency_limit` are 429s that waiting on its own does not cure, which is
// why the status decides nothing. The server says so itself in `retryable`
// when it sends a body; this list is for a refusal that carried only a code.
const RETRYABLE_CODES = ['rate_limit', 'capacity_exceeded', 'service_unavailable'];
// The codes an open session ends with when nothing went wrong but time.
export const SESSION_ENDED_CODES = Object.freeze(['session_duration_exceeded', 'input_idle_timeout', 'session_closed']);

// What a server-ended socket's close code says, when no `error` event came
// before it: the 44xx close codes are the HTTP status plus 4000.
const STATUS_BY_CLOSE_CODE = { 4401: 401, 4403: 403, 4408: 408, 4429: 429, 4503: 503 };

/**
 * A request the API refused, with everything it said about why.
 *
 * `message` is `"<code>: <the API's words> (request <requestId>)"`, so a log
 * that prints only the error still says what it was and which request;
 * `apiMessage` is the API's words alone. `requestId` is the one to quote when
 * asking about a specific failure. `retryable` says whether trying again can
 * work at all — a rate limit or a busy service can, a spent allowance or a
 * malformed request cannot — and `retryAfter`, when the API sent one, is how
 * many seconds to wait first. `closeCode` is set when the API ended an open
 * session, and nothing here reconnects for you.
 */
export class APIError extends Error {
  /**
   * @param {Record<string, any>} error
   * @param {{ status?: number | null, retryAfter?: number | null, closeCode?: number | null }} [options]
   */
  constructor(error, options = {}) {
    const code = error?.code ?? null;
    const apiMessage = String(error?.message || 'Accelvoice API error');
    const requestId = error?.request_id ?? null;
    const said = code ? `${code}: ${apiMessage}` : apiMessage;
    super(requestId ? `${said} (request ${requestId})` : said);
    this.name = 'APIError';
    this.error = { ...(error || {}) };
    this.status = options.status ?? error?.status ?? null;
    this.type = error?.type ?? null;
    this.code = code;
    this.apiMessage = apiMessage;
    this.param = error?.param ?? null;
    this.requestId = requestId;
    this.retryAfter = options.retryAfter ?? null;
    this.closeCode = options.closeCode ?? null;
    this.retryable = typeof error?.retryable === 'boolean'
      ? error.retryable
      : RETRYABLE_CODES.includes(code);
  }

  /**
   * Whether the API ended an open session the way sessions end.
   *
   * It ran its full length, heard no audio for too long, or was closed with
   * no reason given. The call it served may well go on, in a new session;
   * nothing went wrong that waiting or retrying would change.
   */
  get sessionEnded() {
    return this.closeCode !== null && SESSION_ENDED_CODES.includes(this.code);
  }
}

/**
 * Nothing arrived in the time allowed.
 *
 * Thrown by every wait this SDK makes — `recv` and `events` — so one
 * `catch` covers them all, as Node has no built-in to share. The Python SDK
 * raises the built-in `TimeoutError` for the same conditions.
 */
export class TimeoutError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

function retryAfterSeconds(value) {
  if (!value) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** `fetch` gives a Headers; a refused WebSocket upgrade gives a plain object. */
function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name] ?? null;
}

/**
 * Build the error for a refused response, however little it said.
 *
 * Every route and the WebSocket handshake go through here, so a 429 reports
 * the same code and the same `retryAfter` whichever one refused.
 *
 * @param {number} status
 * @param {{ get(name: string): string | null } | Record<string, string | undefined> | null} headers
 * @param {unknown} [body] parsed JSON body, when there was one
 * @param {{ message?: string, defaultCode?: string }} [options]
 */
export function apiError(status, headers, body = null, options = {}) {
  const { message, defaultCode = 'http_error' } = options;
  const fromBody = body && typeof body === 'object' && typeof (/** @type {any} */ (body).error) === 'object' && body.error
    ? { .../** @type {any} */ (body).error }
    : {};
  const error = { ...fromBody };
  // A socket handshake carries no body, so the same words come as headers.
  if (!error.request_id) error.request_id = headerValue(headers, 'x-request-id');
  if (!error.code) {
    error.code = headerValue(headers, 'x-accelvoice-error-code') || CODE_BY_STATUS[status] || defaultCode;
  }
  if (!error.message) {
    error.message = headerValue(headers, 'x-accelvoice-error-message') || `${message ?? 'Refused'}: HTTP ${status}`;
  }
  return new APIError(error, {
    status,
    retryAfter: retryAfterSeconds(headerValue(headers, 'retry-after')),
  });
}

/**
 * The error for a session the API ended, from the `error` event it sent first.
 *
 * @param {number} closeCode
 * @param {Record<string, any> | null} lastError
 */
export function closedError(closeCode, lastError) {
  const error = { ...(lastError || {}) };
  const status = error.status ?? STATUS_BY_CLOSE_CODE[closeCode] ?? null;
  if (!error.code) error.code = CODE_BY_STATUS[status] || 'session_closed';
  if (!error.message) error.message = `The API closed the session (close code ${closeCode}).`;
  return new APIError(error, { status, closeCode });
}
