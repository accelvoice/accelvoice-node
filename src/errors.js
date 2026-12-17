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

// Waiting can cure these. `quota_exceeded` is also a 429 and waiting does not
// cure it, which is why the status alone decides nothing.
const RETRYABLE_CODES = ['rate_limit', 'concurrency_limit', 'capacity_exceeded', 'service_unavailable'];

/**
 * A request the API refused, with everything it said about why.
 *
 * `requestId` is the one to quote when asking about a specific failure.
 * `retryable` says whether trying again can work at all — a rate limit or a
 * busy service can, a malformed request cannot — and `retryAfter`, when the
 * API sent one, is how long to wait.
 */
export class APIError extends Error {
  /**
   * @param {Record<string, any>} error
   * @param {{ status?: number | null, retryAfter?: number | null }} [options]
   */
  constructor(error, options = {}) {
    super(String(error?.message || 'Accelvoice API error'));
    this.name = 'APIError';
    this.error = { ...(error || {}) };
    this.status = options.status ?? error?.status ?? null;
    this.type = error?.type ?? null;
    this.code = error?.code ?? null;
    this.param = error?.param ?? null;
    this.requestId = error?.request_id ?? null;
    this.retryAfter = options.retryAfter ?? null;
    this.retryable = Boolean(error?.retryable || RETRYABLE_CODES.includes(this.code));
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
  if (!error.request_id) error.request_id = headerValue(headers, 'x-request-id');
  if (!error.code) {
    error.code = headerValue(headers, 'x-accelvoice-error-code') || CODE_BY_STATUS[status] || defaultCode;
  }
  // A refusal that said nothing in words still says what it was: a log that
  // prints only the message can tell a wrong key from a full service.
  if (!error.message) error.message = `${message ?? 'Refused'}: HTTP ${status}, ${error.code}`;
  return new APIError(error, {
    status,
    retryAfter: retryAfterSeconds(headerValue(headers, 'retry-after')),
  });
}
