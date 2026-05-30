const { URL } = require('url');

function parseJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) return reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
      chunks.push(c);
    });
    request.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return reject(Object.assign(new Error('Request body required'), { statusCode: 400 }));
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    request.on('error', reject);
  });
}

async function handlePostEvents(request, response, store) {
  const body = await parseJsonBody(request);
  const event = await store.append(body);
  const payload = JSON.stringify(event);
  response.writeHead(201, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

async function handleGetEvent(request, response, store, id) {
  const event = await store.getById(id);
  if (!event) {
    const payload = JSON.stringify({ error: 'Not Found' });
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
    response.end(payload);
    return;
  }
  const payload = JSON.stringify(event);
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

function handleStats(request, response, store) {
  const payload = JSON.stringify(store.stats());
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

module.exports = { handlePostEvents, handleGetEvent, handleStats };
