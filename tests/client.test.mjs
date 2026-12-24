import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import test from 'node:test';
import { AccelvoiceClient } from '../src/index.js';

/**
 * Minimal RFC 6455 text WebSocket frame encoder/decoder for zero-dependency test server.
 */
function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  if (payload.length < 65536) {
    const hdr = Buffer.alloc(4);
    hdr[0] = 0x81;
    hdr[1] = 126;
    hdr.writeUInt16BE(payload.length, 2);
    return Buffer.concat([hdr, payload]);
  }
  const hdr = Buffer.alloc(10);
  hdr[0] = 0x81;
  hdr[1] = 127;
  hdr.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([hdr, payload]);
}

function encodeWsClose() {
  return Buffer.from([0x88, 0x00]);
}

function createMockV1Server() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const sendJson = (status, body, extraHeaders = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify(body));
    };

    return sendJson(404, { error: { code: 'not_found', message: 'Not found' } });
  });

  server.received = [];
  server.on('upgrade', (req, socket) => {
    server.lastUrl = req.url;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      'Sec-WebSocket-Protocol: realtime\r\n\r\n',
    );
    socket.write(encodeWsText(JSON.stringify({
      type: 'session.created',
      session: { id: 'sess_ws_1', model: 'accel1' },
    })));

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        buf = buf.subarray(offset + len);
        if (mask) {
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
        }
        if (opcode === 8) {
          socket.end();
          return;
        }
        if (opcode === 1) {
          const ev = JSON.parse(payload.toString('utf8'));
          server.received.push({ ...ev, at: Date.now() });
          if (ev.type === 'session.update') {
            socket.write(encodeWsText(JSON.stringify({ type: 'session.updated', session: ev.session })));
          } else if (ev.type === 'input_audio_buffer.append') {
            const pcm = Buffer.from(ev.audio, 'base64');
            socket.write(encodeWsText(JSON.stringify({
              type: 'accelvoice.decision.updated',
              status: 'ready',
              bytes: pcm.byteLength,
            })));
          } else if (ev.type === 'accelvoice.session.finish') {
            socket.write(encodeWsText(JSON.stringify({
              type: 'accelvoice.session.finished',
              request_event_id: ev.event_id,
              status: 'completed',
            })));
            socket.write(encodeWsClose());
            socket.end();
          }
        }
      }
    });
  });

  return server;
}

test('a realtime session: audio in, events out', async (t) => {
  const server = createMockV1Server();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl });

  // Realtime WebSocket
  const conn = await client.connectRealtime({
    session: { audio: { input: { transcription: {} } } },
  });
  assert.equal(conn.sessionId, 'sess_ws_1');
  assert.equal(server.lastUrl, '/v1/realtime', 'the URL carries no query');
  assert.equal(conn.sessionUpdated.type, 'session.updated');

  await conn.sendPcm16(Buffer.alloc(4800), { chunkMs: 100, pace: false });
  conn.finishSession('fin_1');

  const seen = [];
  for await (const ev of conn.events()) {
    seen.push(ev);
  }
  assert.deepEqual(
    seen.map((e) => e.type),
    ['accelvoice.decision.updated', 'accelvoice.session.finished'],
  );
  assert.equal(seen[0].bytes, 4800);
  assert.equal(seen[1].request_event_id, 'fin_1');
  await conn.close();
});

test('audio is framed and paced at the session rate', async (t) => {
  // 8 kHz audio paced as 24 kHz would arrive three times too fast.
  const server = createMockV1Server();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl: `http://127.0.0.1:${port}` });
  const conn = await client.connectRealtime({
    session: { audio: { input: { format: { type: 'audio/pcm', rate: 8000 }, transcription: {} } } },
  });
  assert.equal(conn.sampleRate, 8000);
  const started = Date.now();
  // 300 ms at 8 kHz, in 100 ms frames of 1600 bytes
  await conn.sendPcm16(Buffer.alloc(4800), { chunkMs: 100 });
  assert.ok(Date.now() - started >= 280, 'paced as 8 kHz');
  // The rate is the session's from its first audio on.
  await conn.updateSession({ audio: { input: { format: { type: 'audio/pcm', rate: 24000 } } } });
  assert.equal(conn.sampleRate, 8000);
  conn.finishSession();
  const sizes = [];
  for await (const ev of conn.events()) {
    if (ev.type === 'accelvoice.decision.updated') sizes.push(ev.bytes);
  }
  assert.deepEqual(sizes, [1600, 1600, 1600]);
  await conn.close();
});

test('decisions change mid-session at most once a second', async (t) => {
  // A second change inside the second waits for it, rather than being refused.
  const server = createMockV1Server();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const question = { id: 'q', question: 'Is it?', options: [{ id: 'y', text: 'Yes' }] };

  const client = new AccelvoiceClient({ apiKey: 'av_live_test', baseUrl: `http://127.0.0.1:${port}` });
  const conn = await client.connectRealtime({ session: { audio: { input: { transcription: {} } } } });
  // Before the first audio nothing is held back.
  let started = Date.now();
  await conn.updateSession({ decisions: { questions: [question] } });
  await conn.updateSession({ decisions: { questions: [question] } });
  assert.ok(Date.now() - started < 500, 'not held before audio');

  conn.appendAudio(Buffer.alloc(480));
  conn._decisionsIntervalMs = 300;
  started = Date.now();
  // Sent together, they still go out a turn apart and in order.
  await Promise.all([
    conn.updateSession({ decisions: { messages: [{ role: 'user', content: 'hi' }] } }),
    conn.updateSession({ decisions: { questions: [question] } }, 'second'),
    conn.updateSession({ decisions: { questions: [question] } }, 'third'),
  ]);
  assert.ok(Date.now() - started >= 550, 'each waited its turn');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const updates = server.received.filter((ev) => ev.type === 'session.update');
  assert.equal(updates.length, 6);
  assert.deepEqual(updates.slice(3).map((ev) => ev.event_id), [undefined, 'second', 'third']);
  const gaps = updates.slice(3).map((ev, i, all) => (i ? ev.at - all[i - 1].at : 0));
  assert.ok(gaps[1] >= 250 && gaps[2] >= 250, `spaced: ${gaps}`);
  await conn.close();
});
