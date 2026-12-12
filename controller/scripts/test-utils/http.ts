// Replaces loopback port-0 listen/address/close boilerplate. Callers still own
// handlers, unref(), and closeAllConnections() when their fixture needs them.
import { createServer, type RequestListener, type Server } from 'node:http';

export async function listen(serverOrApp: Server | RequestListener) {
  const server = typeof serverOrApp === 'function' ? createServer(serverOrApp) : serverOrApp;
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listen address');
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}

// A music server that answers every call at once with a Subsonic error, for a
// test that must never reach a real one. Pointing NAVIDROME_URL at a closed
// port does the same job slowly: a refused connection is a transport failure,
// which subsonic.ts retries once after a backoff, and the background work a
// test sets off (an auto-playlist refresh after a tagger run) makes dozens of
// such calls, holding the finished file open for ~10 s. An answer is final.
export async function failingMusicServer(): Promise<string> {
  const { server, url } = await listen((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"subsonic-response":{"status":"failed","error":{"code":0,"message":"test fixture: no music server"}}}');
  });
  server.unref();
  return url;
}
