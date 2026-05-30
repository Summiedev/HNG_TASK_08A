const http = require('http');
const store = require('./store');
const { handlePostEvents, handleGetEvent, handleStats } = require('./routes/events');

const port = Number(process.env.PORT || 3000);

function sendJson(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

async function main() {
  const recovered = await store.init();
  console.log(`Recovered ${recovered} events from ${store.filePath}`);

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);

      if (request.method === 'POST' && url.pathname === '/events') {
        await handlePostEvents(request, response, store);
        return;
      }

      if (request.method === 'GET' && url.pathname.startsWith('/events/')) {
        let id;
        try {
          id = decodeURIComponent(url.pathname.slice('/events/'.length));
        } catch {
          sendJson(response, 400, { error: 'Bad Request' });
          return;
        }
        await handleGetEvent(request, response, store, id);
        return;
      }

      if (request.method === 'GET' && url.pathname === '/stats') {
        handleStats(request, response, store);
        return;
      }

      sendJson(response, 404, { error: 'Not Found' });
    } catch (err) {
      const statusCode = err.statusCode || 500;
      sendJson(response, statusCode, { error: statusCode === 500 ? 'Internal Server Error' : err.message });
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', () => { console.log(`Listening on ${server.address().port}`); resolve(); }));

  const shutdown = async () => { await new Promise((r) => server.close(r)); process.exit(0); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => { console.error(err.stack || err.message); process.exit(1); });
