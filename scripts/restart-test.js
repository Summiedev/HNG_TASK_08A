const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'event-store-'));
  const logFile = path.join(tempDir, 'events.log');
  const serverPath = path.join(rootDir, 'src', 'index.js');

  try {
    const first = await startServer(serverPath, logFile);
    const payloads = [
      { type: 'signup', name: 'Ava 🌍' },
      { type: 'purchase', item: 'café', count: 2 },
      { type: 'message', text: 'Привет' },
    ];
    const created = [];

    for (const payload of payloads) {
      const event = await postEvent(first.port, payload);
      created.push(event);
    }

    const stats = await getJson(first.port, '/stats');
    assert.equal(stats.total, 3);
    assert.equal(typeof stats.bytes, 'number');
    assert(stats.bytes > 0);

    await stopServer(first.child);

    const second = await startServer(serverPath, logFile);
    assert(second.lines.some((line) => line === `Recovered 3 events from ${logFile}`));

    for (const event of created) {
      const restored = await getJson(second.port, `/events/${encodeURIComponent(event.id)}`);
      assert.deepEqual(restored, event);
    }

    const missing = await fetch(`http://127.0.0.1:${second.port}/events/${encodeURIComponent('missing')}`);
    assert.equal(missing.status, 404);

    await stopServer(second.child);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function startServer(serverPath, logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        PORT: '0',
        LOG_FILE: logFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const lines = [];
    const output = readline.createInterface({ input: child.stdout });
    const errorOutput = readline.createInterface({ input: child.stderr });
    let port = null;
    let recovered = false;

    const finish = () => {
      if (port !== null && recovered) {
        resolve({ child, port, lines });
      }
    };

    output.on('line', (line) => {
      lines.push(line);

      if (line.startsWith('Recovered ')) {
        recovered = true;
      }

      if (line.startsWith('Listening on ')) {
        const match = line.match(/Listening on (\d+)$/);

        if (match) {
          port = Number(match[1]);
        }
      }

      finish();
    });

    errorOutput.on('line', (line) => {
      lines.push(line);
    });

    child.once('error', reject);
    child.once('exit', (code) => {
      if (port === null || !recovered) {
        reject(new Error(`server exited before ready with code ${code}`));
      }
    });
  });
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 5000);

    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.kill('SIGTERM');
  });
}

async function postEvent(port, payload) {
  const response = await fetch(`http://127.0.0.1:${port}/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  assert.equal(response.status, 201);
  return response.json();
}

async function getJson(port, pathname) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
  assert.equal(response.status, 200);
  return response.json();
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});