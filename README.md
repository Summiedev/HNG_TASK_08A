# Append-Only Event Store

A small HTTP service that stores events in an append-only log file and reads them back by ID — even after a crash or restart. There is no database. `events.log` is the database.

---

## Setup

Requires Node.js 22 or newer.

```bash
npm install
npm start
```

The server starts on `http://127.0.0.1:3000` and writes to `events.log` in the current working directory. On startup it replays the log and prints how many events were recovered.

To run the automated restart test:

```bash
npm test
```

---

## API

### POST /events

Takes any JSON body. Stamps `{ id, createdAt }`, appends one line to `events.log`, and returns the full event with status `201`.

```bash
curl -i -X POST http://127.0.0.1:3000/events \
  -H "content-type: application/json" \
  -d '{"type":"signup","name":"Ava 🌍"}'
```

Response:

```json
{
  "type": "signup",
  "name": "Ava 🌍",
  "id": "a3f1c2d4-...",
  "createdAt": "2026-05-30T08:00:00.000Z"
}
```

### GET /events/:id

Looks up the ID in the in-memory index, seeks directly to the byte range in `events.log`, reads exactly that slice, and returns the event. Returns `404` if the ID is not in the index.

```bash
curl -i http://127.0.0.1:3000/events/a3f1c2d4-...
```

### GET /stats

Returns the total number of events and the total size of `events.log` in bytes.

```bash
curl -i http://127.0.0.1:3000/stats
```

Response:

```json
{ "total": 3, "bytes": 412 }
```

---

## Architecture

```mermaid
flowchart TD
    Client -->|POST /events - JSON body| API

    subgraph Write Path
        API -->|1. Generate id + createdAt| Create[Create event object]
        Create -->|2. JSON.stringify + newline| Append[appendFile to events.log]
        Append -->|3. Record offset + length| Index[Update in-memory Map]
        Index -->|Return 201 + full event| Client
    end

    subgraph Read Path
        Client -->|GET /events/:id| Lookup[Lookup id in Map]
        Lookup -->|offset + length| Seek[Seek to byte range in events.log]
        Seek -->|Read exactly length bytes| Parse[Parse JSON slice]
        Parse -->|Return event| Client
        Lookup -->|id not found| NotFound[Return 404]
    end

    subgraph Startup Recovery
        Boot[Server starts] --> Stream[Stream events.log line by line]
        Stream -->|Track byte offset per line| Rebuild[Rebuild Map index]
        Rebuild --> Log[Log: Recovered N events]
        Log --> Ready[Server ready]
    end
```

**Write path:** every `POST /events` appends one JSON line to `events.log` and records its byte `offset` and `length` in a `Map<id, { offset, length }>` in memory.

**Read path:** every `GET /events/:id` does one Map lookup, then opens the file and reads exactly `length` bytes starting at `offset`. It never scans the whole file.

**Recovery:** on startup, the server streams `events.log` line by line, tracking the byte position as it goes, and rebuilds the index from scratch. No other state is needed.

---

## Core Concepts

### Why append-only is safer than overwriting

When you overwrite a record in place, there is a window between the old data being erased and the new data being written. If the process crashes in that window, you lose both. Append-only avoids this entirely: the old data is never touched. A new line is added at the end of the file. If the process crashes mid-write, the worst case is a partial line at the end — the recovery code skips incomplete lines and everything before it is intact. Every successfully written event is durable.

This is the same reason databases like Postgres use a Write-Ahead Log (WAL) before touching any data page. The log is the source of truth.

### Why an index makes reads fast

Without an index, reading event `abc-123` means scanning every line of `events.log` until you find the one whose `id` field matches. That gets slower as the file grows — O(n) in the number of events.

With the index, reading `abc-123` is two steps: one Map lookup in memory (O(1)), then one file seek to the exact byte position. The file could be 10GB and the read would take the same time as with 10 bytes.

The tradeoff is that the index lives only in memory. On restart, it has to be rebuilt by replaying the log. That is the recovery step.

---

## Recovery Log

After stopping and restarting the server, the startup output shows how many events were rebuilt from `events.log`:

![Recovery log after restart](assets/recovery-log.png)

The recovery streams the file line by line, tracks the byte offset of each line, parses the JSON, and inserts each `id → { offset, length }` entry back into the Map. The total event count and byte count are restored from the file alone — no other state is needed.

---

## What I Struggled With

**Getting byte offsets right for unicode payloads.** My first instinct was to track offsets using string `.length`, which counts characters, not bytes. That worked fine for ASCII but broke as soon as a payload contained emoji or Cyrillic characters — `"Ava 🌍"` is 8 characters but more bytes. The fix was to use `Buffer.byteLength(record, 'utf8')` on write and work entirely in `Buffer` space during recovery rather than converting chunks to strings first. Once I switched to buffer-level tracking the unicode test cases all passed.

**The recovery streaming logic.** Reading a file line by line sounds simple but the data arrives in variable-size chunks, so a single newline might land in the middle of a chunk, at the end, or span two chunks. I had to maintain a `pending` buffer, scan it for newlines on every chunk, and slice out complete lines one at a time while advancing the byte offset correctly. Getting the offset arithmetic right — especially the `newlineIndex + 1` to include the newline byte itself in the length — took a few iterations to get clean.

**Concurrent writes.** Two `POST /events` requests arriving at the same time could interleave their `appendFile` calls and corrupt the byte tracking. I solved this with a write queue — each append is chained onto a `Promise` so writes happen one at a time, in order, without needing a lock primitive.

---

## What I Learned

**The difference between character length and byte length matters in production.** This is one of those things that looks fine in testing until you hit real-world data with non-ASCII content. I now reach for `Buffer.byteLength` by default when byte-accurate sizing matters.

**Append-only + index is a real storage pattern, not an academic exercise.** The Bitcask storage engine (used in Riak) works exactly this way — an append-only log on disk, a hash map index in memory, and crash recovery by replaying the log. What I built is a minimal version of a production concept.

**File I/O is more nuanced than I expected.** `fs.appendFile` looks simple but `handle.read(buffer, 0, length, offset)` — specifying the exact byte position to start reading from — was new to me. Understanding that files are just byte arrays you can seek around in is a useful mental model.

**Graceful shutdown matters.** If the process exits mid-write, the log could have a partial line. I added `SIGINT`/`SIGTERM` handlers so the server drains in-flight requests before exiting, which reduces the chance of a corrupt tail entry.

---

## Resources Consulted

- [Node.js `fs` module docs](https://nodejs.org/api/fs.html) — `appendFile`, `open`, `read`, `createReadStream`
- [Node.js `crypto.randomUUID()`](https://nodejs.org/api/crypto.html#cryptorandomuuidoptions)
- ["The Log: What every software engineer should know about real-time data's unifying abstraction" — Jay Kreps](https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying) — the article that explains why append-only logs underpin almost every durable system
- ["Designing Data-Intensive Applications" — Martin Kleppmann, Chapter 3](https://dataintensive.net/) — the Bitcask section describes exactly this architecture: append-only log + in-memory hash index + crash recovery
- [Node.js `readline` docs](https://nodejs.org/api/readline.html) — used in the restart test script

---

## Why This Made Me a Better Backend Developer

Before this project, I thought of databases as black boxes — you write data, it persists, you read it back. I did not think about what happens at the moment a write is in progress and the process dies.

Now I think in terms of **durability guarantees**. A write that returns `201` should mean the data survived to disk, not just to an in-memory buffer. Append-only achieves this because the file system guarantees that a completed `write` syscall is either fully on disk or not — there is no partial overwrite that corrupts the previous state.

I also have a concrete mental model for the **index vs. the log** separation: the log is the source of truth, the index is a performance structure built from it. This means I now understand why databases can recover from a WAL replay, why Kafka consumers can rebuild their state by replaying a topic from the beginning, and why event sourcing architectures store facts rather than current state. These patterns kept coming up in articles and documentation I had read before but did not fully click until I built a small version myself.

Specifically: next time I see a production system with a slow read path, I will ask whether there is an index or whether it is doing a full scan. And next time I see a system that loses data on restart, I will ask whether writes are going to durable storage or only to memory.
