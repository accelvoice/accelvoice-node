import { createRequire } from 'node:module';
import { RealtimeConnection } from './realtime.js';

export const DEFAULT_BASE_URL = 'https://api.accelvoice.io';

// package.json is the one place the version is written down; a second copy in
// here is a copy that disagrees with the published package one day.
export const SDK_VERSION = createRequire(import.meta.url)('../package.json').version;

export const USER_AGENT = `accelvoice-node/${SDK_VERSION}`;

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

// The base URL, refused when it would carry the key unencrypted.
function checkedBaseUrl(baseUrl) {
  const { protocol, hostname } = new URL(baseUrl);
  if (protocol === 'https:' || (protocol === 'http:' && LOCAL_HOSTS.includes(hostname))) {
    return baseUrl.replace(/\/+$/, '');
  }
  throw new TypeError(
    'baseUrl must be https: the API key travels with every connection. '
    + 'Plain http is accepted only for localhost.',
  );
}

/**
 * Node.js client for the Accelvoice v1 realtime API.
 */
export class AccelvoiceClient {
  // Private, so that logging or serialising the client never prints the key.
  #apiKey;

  /**
   * @param {{ apiKey?: string, baseUrl?: string }} [options]
   */
  constructor(options = {}) {
    const resolvedKey = options.apiKey !== undefined
      ? options.apiKey
      : process.env.ACCELVOICE_API_KEY;
    this.#apiKey = resolvedKey || null;
    this.baseUrl = checkedBaseUrl(options.baseUrl || DEFAULT_BASE_URL);
  }

  // --- Realtime WebSocket ---

  connectRealtime(options = {}) {
    const headers = { 'User-Agent': USER_AGENT };
    if (this.#apiKey) headers.Authorization = `Bearer ${this.#apiKey}`;
    return RealtimeConnection.connect(this.baseUrl, headers, options);
  }
}
