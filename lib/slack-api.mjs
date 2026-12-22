const API = 'https://slack.com/api/';
const RENEW_MS = 20 * 60 * 1000;
const TICK_MS = 15 * 1000;
const SLEPT_MS = 60 * 1000;
const RETRY_MS = [1000, 3000, 10000, 30000, 60000];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function slackCall(token, method, params = {}, fetcher = fetch) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetcher(API + method, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])),
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 429 && attempt < 3) {
      await wait((Number(res.headers.get('retry-after')) || 1) * 1000);
      continue;
    }
    const body = await res.json();
    if (!body.ok) throw new Error(`${method}: ${body.error || res.status}`);
    return body;
  }
}

export function parseFrame(data) {
  try {
    return JSON.parse(String(data)) || {};
  } catch {
    return {};
  }
}

export function slackSocket({ appToken, onEvent, onReady, log }) {
  const sockets = new Array();
  let failures = 0;
  let connecting = false;
  let openedAt = 0;
  let lastTick = Date.now();

  async function connect() {
    if (connecting) return;
    connecting = true;
    try {
      const { url } = await slackCall(appToken, 'apps.connections.open');
      const socket = new WebSocket(url);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error('Slack did not say hello'));
        }, 15000);
        socket.addEventListener('message', (m) => {
          const frame = parseFrame(m.data);
          if (frame.type === 'hello') {
            clearTimeout(timer);
            resolve(undefined);
          } else if (frame.type === 'disconnect') {
            if (sockets[0] === socket) connect();
          } else if (frame.envelope_id) {
            socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
            if (frame.type === 'events_api') onEvent(frame.payload?.event);
          }
        });
        socket.addEventListener('error', () => reject(new Error('Slack connection failed')));
        socket.addEventListener('close', () => {
          clearTimeout(timer);
          reject(new Error('Slack closed the connection'));
          if (sockets[0] === socket) {
            sockets.length = 0;
            connect();
          }
        });
      });
      const old = sockets.splice(0, sockets.length, socket);
      openedAt = Date.now();
      failures = 0;
      for (const o of old) o.close();
      connecting = false;
      onReady();
    } catch (e) {
      connecting = false;
      const delay = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
      log(`${e instanceof Error ? e.message : 'connection error'}, trying again in ${delay / 1000}s`);
      setTimeout(connect, delay);
    }
  }

  setInterval(() => {
    const now = Date.now();
    const slept = now - lastTick > SLEPT_MS;
    lastTick = now;
    if (sockets.length && (slept || now - openedAt > RENEW_MS)) connect();
  }, TICK_MS);

  return connect();
}
