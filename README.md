# Append-Only Event Store

A small HTTP service that stores events in an append-only log file and reads them back by ID, even after a crash or restart. There is no database. `events.log` is the database.

## Setup

Requires Node.js 22 or newer.

```bash
npm install
npm start
```

The server starts on `http://127.0.0.1:3000` and writes to `events.log` in the current working directory. On startup it replays the log and prints how many events were recovered.

## API

### POST /events

Takes any JSON body, stamps `{ id, createdAt }`, appends one line to `events.log`, and returns the full event with status `201`.

```bash
curl -s -X POST http://127.0.0.1:3000/events \
  -H "content-type: application/json" \
  -d '{"type":"signup","name":"Ava"}' 
```

### GET /events/:id

Looks up the ID in the in-memory index, seeks directly to the byte range in `events.log`, and returns the event. Returns `404` if the ID is not in the index.

```bash
curl -s http://127.0.0.1:3000/events/<id>
```

### GET /stats

Returns the total number of events and the total size of `events.log` in bytes.

```bash
curl -s http://127.0.0.1:3000/stats | jq .
```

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

**Read path:** every `GET /events/:id` does one Map lookup, then reads exactly `length` bytes starting at `offset`. It never scans the whole file.

**Recovery:** on startup, the server streams `events.log` line by line, tracking the byte position as it goes, and rebuilds the index from scratch.

## Core Concepts

**Why append-only is safer than overwriting:** when you overwrite a record in place, there is a window between the old data being erased and the new data being written. If the process crashes in that window, you lose both. Append-only avoids this entirely since the old data is never touched. If the process crashes mid-write, the worst case is a partial line at the end and everything before it is intact. This is the same reason databases like Postgres use a Write-Ahead Log (WAL) before touching any data page.

**Why an index makes reads fast:** without an index, finding an event means scanning every line of `events.log` until you find the matching ID, which gets slower as the file grows. With the index, it is one Map lookup in memory (O(1)) then one file seek to the exact byte position. The tradeoff is that the index lives only in memory and has to be rebuilt from the log on every restart.

## Recovery Log

After stopping and restarting the server, the startup output shows how many events were rebuilt from `events.log`:


## What I Struggled With

**Getting byte offsets right for unicode payloads.** My first instinct was to track offsets using string `.length`, which counts characters not bytes. That worked fine for ASCII but broke as soon as a payload contained emoji or non-Latin characters. The fix was `Buffer.byteLength(record, 'utf8')` on write and working entirely in buffer space during recovery rather than converting chunks to strings first.

**The recovery streaming logic.** Data arrives in variable-size chunks so a newline might land in the middle of a chunk, at the end, or span two chunks. I had to maintain a pending buffer, scan it for newlines on every chunk, and slice out complete lines one at a time while advancing the byte offset correctly.

**Concurrent writes.** Two `POST /events` requests arriving at the same time could interleave their `appendFile` calls and corrupt the byte tracking. I solved this with a write queue where each append is chained onto a Promise so writes happen one at a time in order.

## What I Learned

The difference between character length and byte length matters more than I expected in production. I now reach for `Buffer.byteLength` by default when byte-accurate sizing matters.

Append-only plus an in-memory index is a real storage pattern called Bitcask, used in production databases like Riak. What I built is a minimal version of that concept. File I/O is also more nuanced than it looks since `handle.read(buffer, 0, length, offset)` lets you jump to any byte position in a file, which is a genuinely useful mental model for understanding how databases work under the hood.

## Resources Consulted

- [Node.js fs module docs](https://nodejs.org/api/fs.html)
- [Node.js crypto.randomUUID()](https://nodejs.org/api/crypto.html#cryptorandomuuidoptions)
- [The Log by Jay Kreps](https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying)
- [Designing Data-Intensive Applications, Chapter 3 by Martin Kleppmann](https://dataintensive.net/)

## Why This Made Me a Better Backend Developer

Before this project I thought of databases as black boxes. Now I think in terms of durability guarantees. A write that returns `201` should mean the data survived to disk, not just to an in-memory buffer.

I also have a concrete mental model for the index vs. log separation: the log is the source of truth, the index is a performance structure built from it. This is why databases recover from WAL replay, why Kafka consumers can rebuild state from a topic, and why event sourcing stores facts rather than current state. These patterns kept coming up in things I had read before but did not fully click until I built a small version myself.
