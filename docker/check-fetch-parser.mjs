// Build-time regression guard for #2739, run by the controller, router and AIO
// images.
//
// Node's built-in fetch (undici) pauses its HTTP/1 parser when the reader falls
// behind. Before undici 6.29.2 (Node 22.24.0) and 7.30.4 (Node 24.24.0), a
// server that then closed the connection hit `assert(!this.paused)` from a
// socket event. No try/catch can reach that, so one music server or proxy that
// answers without keep-alive could take the whole process down
// (nodejs/undici#5360).
//
// The base image is a floating tag, and a source build reuses whatever copy of
// it the machine already holds, so this asks the Node in the image instead of
// trusting the tag. A body of 64 KiB is the smallest that pauses the parser and
// still arrives in one read, which makes the crash repeatable; the body is left
// unread on purpose.
import { createServer } from 'node:net';

const ROUNDS = 5;
const BODY = Buffer.alloc(64 * 1024, 0x61);
const node = `Node ${process.version} (undici ${process.versions.undici})`;

process.on('uncaughtException', (err) => {
  if (err?.code === 'ERR_ASSERTION') {
    console.error(
      `${node} crashes when a server closes the connection on a response still being read (#2739).\n` +
        'Refresh the base image and build again: docker compose build --pull',
    );
  } else {
    console.error(`The fetch check could not run on ${node}:`, err);
  }
  process.exit(1);
});

const server = createServer((socket) => {
  socket.on('error', () => {});
  socket.once('data', () => {
    socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n`);
    socket.end(BODY);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const url = `http://127.0.0.1:${server.address().port}/`;
for (let i = 0; i < ROUNDS; i++) {
  const res = await fetch(url);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const { byteLength } = await res.arrayBuffer();
  if (byteLength !== BODY.length) throw new Error(`read ${byteLength} of ${BODY.length} bytes`);
}
console.log(`${node}: fetch survives a server closing mid-read`);
process.exit(0);
