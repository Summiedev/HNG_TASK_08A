const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

class EventStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.index = new Map();
    this.totalBytes = 0;
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fsPromises.mkdir(path.dirname(this.filePath), { recursive: true });
    const handle = await fsPromises.open(this.filePath, 'a');
    await handle.close();
    return this.recover();
  }

  async recover() {
    this.index.clear();
    this.totalBytes = 0;

    const stream = fs.createReadStream(this.filePath);
    let pending = Buffer.alloc(0);
    let offset = 0;
    let recovered = 0;

    try {
      for await (const chunk of stream) {
        pending = Buffer.concat([pending, chunk]);

        while (true) {
          const newlineIndex = pending.indexOf(10);

          if (newlineIndex === -1) break;

          const recordBuffer = pending.subarray(0, newlineIndex);
          const lineLength = newlineIndex + 1;

          if (recordBuffer.length > 0) {
            const record = JSON.parse(recordBuffer.toString('utf8'));
            if (!record || typeof record.id !== 'string') throw new Error(`Invalid event at offset ${offset}`);
            this.index.set(record.id, { offset, length: lineLength });
            recovered += 1;
          }

          offset += lineLength;
          pending = pending.subarray(lineLength);
        }
      }

      if (pending.length > 0) {
        try {
          const record = JSON.parse(pending.toString('utf8'));
          if (record && typeof record.id === 'string') {
            this.index.set(record.id, { offset, length: pending.length });
            recovered += 1;
            offset += pending.length;
          }
        } catch {}
      }
    } finally {
      stream.destroy();
    }

    this.totalBytes = offset;
    return recovered;
  }

  append(payload) {
    return this.enqueue(async () => {
      const event = this.createEvent(payload);
      const record = `${JSON.stringify(event)}\n`;
      const offset = this.totalBytes;
      const length = Buffer.byteLength(record, 'utf8');

      await fsPromises.appendFile(this.filePath, record, 'utf8');

      this.index.set(event.id, { offset, length });
      this.totalBytes += length;

      return event;
    });
  }

  async getById(id) {
    const entry = this.index.get(id);
    if (!entry) return null;
    const handle = await fsPromises.open(this.filePath, 'r');
    try {
      const buffer = Buffer.alloc(entry.length);
      const { bytesRead } = await handle.read(buffer, 0, entry.length, entry.offset);
      if (bytesRead !== entry.length) throw new Error(`Short read for event ${id}`);
      return JSON.parse(buffer.toString('utf8'));
    } finally {
      await handle.close();
    }
  }

  stats() {
    return { total: this.index.size, bytes: this.totalBytes };
  }

  createEvent(payload) {
    const createdAt = new Date().toISOString();
    const base = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : { data: payload };
    return { ...base, id: crypto.randomUUID(), createdAt };
  }

  enqueue(task) {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.catch(() => {});
    return next;
  }
}

module.exports = EventStore;
