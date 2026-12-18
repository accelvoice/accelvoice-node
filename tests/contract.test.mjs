/**
 * The promises this SDK makes that the Python one makes too.
 *
 * Two SDKs for one API diverge quietly: a default on one side only, an error
 * type that differs, a required field one of them lets through. Each test
 * here is one of those, and the Python suite has its counterpart.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import crypto from 'node:crypto';
import test from 'node:test';
import { AccelvoiceClient, APIError, TimeoutError } from '../src/index.js';

function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

/**
 * A server that completes the handshake and then says nothing at all.
 *
 * An upgraded socket is detached from the HTTP server, so `close()` waits for
 * a socket nobody will ever close. They are tracked here and destroyed by
 * `stop`, or the suite hangs on its own teardown.
 */
async function silentServer({ greet = true, answerPings = false } = {}) {
  const sockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const accept = crypto
      .createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: realtime\r\n\r\n`,
    );
    if (greet) {
      socket.write(encodeWsText(JSON.stringify({
        type: 'session.created',
        session: { id: 'sess_quiet' },
      })));
    }
    if (answerPings) {
      socket.on('data', (chunk) => {
        // Opcode 9 is a ping; answer it with a pong carrying no payload.
        if ((chunk[0] & 0x0f) === 0x09) socket.write(Buffer.from([0x8a, 0x00]));
      });
    } else {
      socket.resume();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('the key is not readable off an open connection', async (t) => {
  const { inspect } = await import('node:util');
  const { baseUrl, stop } = await silentServer({ answerPings: true });
  t.after(stop);

  const client = new AccelvoiceClient({ apiKey: 'av_live_secret', baseUrl });
  const conn = await client.connectRealtime({ heartbeatMs: 0 });
  t.after(() => conn.close());

  assert.ok(!inspect(conn, { depth: null, showHidden: true }).includes('av_live_secret'));
});

test('a wait that runs out throws TimeoutError', async (t) => {
  const { baseUrl, stop } = await silentServer({ answerPings: true });
  t.after(stop);

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl });
  const conn = await client.connectRealtime({ heartbeatMs: 0 });
  t.after(() => conn.close());

  await assert.rejects(() => conn.recv(30), (err) => {
    assert.ok(err instanceof TimeoutError, `expected TimeoutError, got ${err.name}`);
    return true;
  });
});

test('the handshake does not hang when the server greets nobody', async (t) => {
  const { baseUrl, stop } = await silentServer({ greet: false });
  t.after(stop);

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl });
  await assert.rejects(
    () => client.connectRealtime({ handshakeTimeoutMs: 50, heartbeatMs: 0 }),
    (err) => /No realtime event within/.test(err.message) || err instanceof TimeoutError,
  );
});

test('an unanswered ping fails the connection instead of waiting out the read', async (t) => {
  // This server never answers a ping, which is what a server whose process
  // has gone looks like from here: the socket is open and nothing is behind
  // it. Without the heartbeat the next read waits out its whole timeout.
  const { baseUrl, stop } = await silentServer();
  t.after(stop);

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl });
  const conn = await client.connectRealtime({ heartbeatMs: 30 });
  t.after(() => conn.close());

  await assert.rejects(() => conn.recv(5_000), (err) => /did not answer a ping/.test(err.message));
});

test('a refused handshake reports a code, and how long to wait', async () => {
  const { apiError } = await import('../src/errors.js');
  // No body, no error code: the status is all there is to go on.
  const limited = apiError(429, {});
  assert.ok(limited instanceof APIError);
  assert.equal(limited.code, 'rate_limit');
  assert.equal(limited.retryable, true);
  // Retry-After travels with it.
  const busy = apiError(503, { 'retry-after': '12', 'x-request-id': 'req_7' });
  assert.equal(busy.retryAfter, 12);
  assert.equal(busy.code, 'service_unavailable');
  assert.equal(busy.requestId, 'req_7');
  assert.equal(apiError(400, {}).retryable, false);
  assert.equal(
    apiError(503, { 'x-accelvoice-error-code': 'capacity_exceeded', 'x-request-id': 'req_9' }, null, { message: 'Connection refused' }).message,
    'capacity_exceeded: Connection refused: HTTP 503 (request req_9)',
  );
  assert.equal(apiError(429, { 'x-accelvoice-error-code': 'quota_exceeded' }).retryable, false);
});

test('the reported version is the package version, not a copy of it', async () => {
  const { SDK_VERSION } = await import('../src/index.js');
  // Read, not imported with an attribute: `with { type: 'json' }` needs Node
  // 18.20, and this package supports 18.18.
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(SDK_VERSION, pkg.version);
  const { USER_AGENT } = await import('../src/client.js');
  assert.equal(USER_AGENT, `accelvoice-node/${pkg.version}`);
});

test('the key is not readable off the client', async () => {
  const { inspect } = await import('node:util');
  const client = new AccelvoiceClient({ apiKey: 'av_live_secret' });
  assert.ok(!inspect(client, { depth: null, showHidden: true }).includes('av_live_secret'));
  assert.ok(!JSON.stringify(client).includes('av_live_secret'));
  assert.equal(client.apiKey, undefined);
});

test('a base URL that would send the key unencrypted is refused', () => {
  assert.throws(() => new AccelvoiceClient({ apiKey: 'k', baseUrl: 'http://api.example.com' }), TypeError);
  assert.throws(() => new AccelvoiceClient({ apiKey: 'k', baseUrl: 'ws://api.example.com' }), TypeError);
  for (const baseUrl of ['https://api.example.com', 'http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
    new AccelvoiceClient({ apiKey: 'k', baseUrl });
  }
});

test('a connection says whether it is alive, publicly', async (t) => {
  // Written because a live test asserted `!conn.closed` when the field was
  // `_closed`, so the expression was `!undefined` and would have passed
  // against a dead socket. An absent property is worse than no property.
  const { baseUrl, stop } = await silentServer({ answerPings: true });
  t.after(stop);

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl });
  const conn = await client.connectRealtime({ heartbeatMs: 0 });
  assert.equal(conn.closed, false, 'an open connection must report closed === false');
  assert.equal(typeof conn.closed, 'boolean', 'never undefined, or a check against it proves nothing');

  await conn.close();
  assert.equal(conn.closed, true);
});
