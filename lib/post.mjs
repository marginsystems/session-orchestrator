function sameOrigin(req, port) {
  const origin = req.headers.origin;
  if (origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const refused = (code, error) => ({ code, error, value: undefined });

export async function readPost(req, port, limit) {
  if (!sameOrigin(req, port)) return refused(403, 'cross-origin request refused');
  if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) return refused(415, 'content-type must be application/json');
  if (Number(req.headers['content-length'] || 0) > limit) {
    req.resume();
    return refused(413, 'body too large');
  }
  let body;
  try {
    body = await readBody(req, limit);
  } catch (e) {
    return refused(e.code === 413 ? 413 : 400, 'unreadable body');
  }
  try {
    return { code: 200, error: '', value: JSON.parse(body) };
  } catch {
    return refused(400, 'invalid json');
  }
}
