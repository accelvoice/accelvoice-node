import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import test from 'node:test';
import { AccelvoiceClient, APIError } from '../src/index.js';

function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.from([0x81, 126, 0, 0]);
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function encodeWsClose(code) {
  const frame = Buffer.from([0x88, 0x02, 0, 0]);
  frame.writeUInt16BE(code, 2);
  return frame;
}

/** The first client frame's text, for a server that answers session.update. */
function onFirstText(socket, handler) {
  socket.once('data', (buf) => {
    const len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) offset = 4;
    const mask = buf.subarray(offset, offset + 4);
    const payload = Buffer.from(buf.subarray(offset + 4));
    for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    handler(JSON.parse(payload.toString('utf8')));
  });
}

/**
 * A server that answers each socket by what its key stands for: refused at
 * the handshake with only headers, as the API does, or opened and then ended
 * by the API with an `error` event and a 44xx close code.
 */
async function accountServer() {
  const sockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const auth = req.headers.authorization;
    const refusals = {
      'Bearer av_live_spent': ['429 Too Many Requests', {
        'X-Accelvoice-Error-Code': 'quota_exceeded',
        'X-Accelvoice-Error-Message': 'Your audio credits are used up. Add credits at https://console.accelvoice.io/billing.',
        'X-Request-ID': 'req_spent' }],
      'Bearer av_live_busy': ['429 Too Many Requests', {
        'X-Accelvoice-Error-Code': 'rate_limit',
        'X-Accelvoice-Error-Message': 'Too many sessions started this minute.',
        'X-Request-ID': 'req_busy', 'Retry-After': '7' }],
      'Bearer av_live_full': ['429 Too Many Requests', {
        'X-Accelvoice-Error-Code': 'concurrency_limit',
        'X-Accelvoice-Error-Message': 'Too many sessions are open at once.',
        'X-Request-ID': 'req_full' }],
    };
    if (refusals[auth]) {
      const [status, headers] = refusals[auth];
      const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      socket.end(`HTTP/1.1 ${status}\r\n${lines}Content-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: realtime\r\n\r\n`,
    );
    socket.write(encodeWsText(JSON.stringify({ type: 'session.created', session: { id: 'sess_1' } })));
    onFirstText(socket, (ev) => {
      socket.write(encodeWsText(JSON.stringify({ type: 'session.updated', session: ev.session })));
      if (auth === 'Bearer av_live_idle') {
        socket.write(encodeWsText(JSON.stringify({
          type: 'error',
          error: {
            code: 'input_idle_timeout', status: 408, retryable: false, request_id: 'req_idle',
            message: 'No audio arrived for 30 seconds.',
          },
        })));
      }
      socket.write(encodeWsClose(4408));
      socket.end();
    });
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

const SESSION = { audio: { input: { transcription: {} } } };

async function refusal(baseUrl, apiKey) {
  const client = new AccelvoiceClient({ apiKey, baseUrl });
  return client.connectRealtime({ session: SESSION, heartbeatMs: 0 }).then(
    () => assert.fail('the connection opened'),
    (err) => { assert.ok(err instanceof APIError, `expected APIError, got ${err}`); return err; },
  );
}

test('a refused handshake says what the API said', async (t) => {
  const { baseUrl, stop } = await accountServer();
  t.after(stop);
  const spent = await refusal(baseUrl, 'av_live_spent');
  assert.equal(spent.message, 'quota_exceeded: Your audio credits are used up. Add credits at '
    + 'https://console.accelvoice.io/billing. (request req_spent)');
  assert.equal(spent.apiMessage, 'Your audio credits are used up. Add credits at https://console.accelvoice.io/billing.');
  assert.deepEqual([spent.status, spent.code, spent.requestId], [429, 'quota_exceeded', 'req_spent']);
  assert.equal(spent.retryable, false);
  assert.equal(spent.retryAfter, null);
});

test('a rate limit is retryable after the seconds the API gave', async (t) => {
  const { baseUrl, stop } = await accountServer();
  t.after(stop);
  const busy = await refusal(baseUrl, 'av_live_busy');
  assert.equal(busy.code, 'rate_limit');
  assert.equal(busy.retryable, true);
  assert.equal(busy.retryAfter, 7);
});

test('too many open sessions is not retryable', async (t) => {
  const { baseUrl, stop } = await accountServer();
  t.after(stop);
  const full = await refusal(baseUrl, 'av_live_full');
  assert.equal(full.code, 'concurrency_limit');
  assert.equal(full.retryable, false);
});

test('exactly three codes are worth retrying, and the server has the last word', () => {
  for (const code of ['rate_limit', 'capacity_exceeded', 'service_unavailable']) {
    assert.equal(new APIError({ code }).retryable, true, code);
  }
  for (const code of ['quota_exceeded', 'concurrency_limit', 'entitlement_expired', 'account_suspended',
    'session_duration_exceeded', 'input_idle_timeout', 'lease_expired', 'unauthorized']) {
    assert.equal(new APIError({ code }).retryable, false, code);
  }
  assert.equal(new APIError({ code: 'rate_limit', retryable: false }).retryable, false);
  assert.equal(new APIError({ code: 'something_new', retryable: true }).retryable, true);
});

test('a session the API ends throws its error after the event', async (t) => {
  const { baseUrl, stop } = await accountServer();
  t.after(stop);
  const client = new AccelvoiceClient({ apiKey: 'av_live_idle', baseUrl });
  const conn = await client.connectRealtime({ session: SESSION, heartbeatMs: 0 });
  t.after(() => conn.close());
  const seen = [];
  await assert.rejects(async () => {
    for await (const event of conn.events({ timeoutMs: 5000 })) seen.push(event.type);
  }, (err) => {
    assert.ok(err instanceof APIError, String(err?.stack || err));
    assert.deepEqual([err.code, err.status, err.closeCode, err.requestId], ['input_idle_timeout', 408, 4408, 'req_idle']);
    assert.equal(err.retryable, false);
    assert.equal(err.sessionEnded, true, 'the session ended the way sessions end');
    return true;
  });
  // The error event is still read like any other, then the close throws.
  assert.deepEqual(seen, ['error']);
  assert.equal(conn.closed, true);
});

test('only an open session the API ended by time has ended', () => {
  assert.equal(new APIError({ code: 'input_idle_timeout' }).sessionEnded, false, 'no session was open');
  assert.equal(new APIError({ code: 'quota_exceeded' }, { closeCode: 4429 }).sessionEnded, false);
  assert.equal(new APIError({ code: 'session_duration_exceeded' }, { closeCode: 4408 }).sessionEnded, true);
});

test('a close code alone still throws', async (t) => {
  const { baseUrl, stop } = await accountServer();
  t.after(stop);
  const client = new AccelvoiceClient({ apiKey: 'av_live_cut', baseUrl });
  const conn = await client.connectRealtime({ session: SESSION, heartbeatMs: 0 });
  t.after(() => conn.close());
  await assert.rejects(() => conn.recv(5000), (err) => {
    assert.ok(err instanceof APIError);
    assert.deepEqual([err.status, err.closeCode, err.retryable], [408, 4408, false]);
    return true;
  });
});
