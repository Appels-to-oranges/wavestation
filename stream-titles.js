"use strict";

const { Transform } = require("stream");

const HEARTBEAT_MS = 25000;
const MAX_TITLE_LENGTH = 300;
const CHANNEL_ID = /^[\w-]{16,64}$/;

// Stations often send Latin-1 without saying so, and it is rarely valid UTF-8.
function decodeText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

// Icecast and SHOUTcast slip a block of text into the audio every `interval`
// bytes: one length byte (in units of 16), then that much text. This removes the
// blocks, which would otherwise be heard as clicks, and reports the titles.
class TitleStripper extends Transform {
  constructor(interval, onTitle) {
    super();
    this.interval = interval;
    this.onTitle = onTitle;
    this.audioLeft = interval;
    this.textLeft = 0;
    this.text = [];
  }

  _transform(chunk, _encoding, done) {
    let at = 0;
    while (at < chunk.length) {
      if (this.audioLeft > 0) {
        const part = chunk.subarray(at, at + this.audioLeft);
        this.push(part);
        this.audioLeft -= part.length;
        at += part.length;
      } else if (this.textLeft === 0) {
        this.textLeft = chunk[at++] * 16;
        if (this.textLeft === 0) this.audioLeft = this.interval;
      } else {
        const part = chunk.subarray(at, at + this.textLeft);
        this.text.push(part);
        this.textLeft -= part.length;
        at += part.length;
        if (this.textLeft === 0) this._readText();
      }
    }
    done();
  }

  _readText() {
    const match = /StreamTitle='(.*?)';/s.exec(decodeText(Buffer.concat(this.text)));
    this.text = [];
    this.audioLeft = this.interval;
    if (match) this.onTitle(match[1].trim().slice(0, MAX_TITLE_LENGTH));
  }
}

// The browser's audio player can't read titles, so the page listens for them on a
// second connection. It picks a random id and gives it to both.
function createTitleHub({ limiter, clientKey = (req) => req.ip } = {}) {
  const channels = new Map(); // id -> { title, streams, listeners }

  const join = (id) => {
    if (!channels.has(id)) channels.set(id, { title: null, streams: 0, listeners: new Set() });
    return channels.get(id);
  };
  const tidy = (id) => {
    const channel = channels.get(id);
    if (channel && !channel.streams && !channel.listeners.size) channels.delete(id);
  };
  const send = (res, title) => res.write(`data: ${JSON.stringify(title)}\n\n`);

  return {
    channels,

    // For the stream: returns a function to publish titles, or null without a valid id
    open(id, res) {
      if (typeof id !== "string" || !CHANNEL_ID.test(id)) return null;
      const channel = join(id);
      channel.streams++;
      res.on("close", () => {
        channel.streams--;
        tidy(id);
      });
      return (title) => {
        if (title === channel.title) return;
        channel.title = title;
        channel.listeners.forEach((listener) => send(listener, title));
      };
    },

    // For the page: server-sent events
    handler(req, res) {
      const { id } = req.query;
      if (typeof id !== "string" || !CHANNEL_ID.test(id)) return res.status(400).end();
      const key = clientKey(req);
      if (limiter && !limiter.acquire(key)) return res.status(429).end();

      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.flushHeaders();
      const channel = join(id);
      channel.listeners.add(res);
      if (channel.title !== null) send(res, channel.title);
      const heartbeat = setInterval(() => res.write(":\n\n"), HEARTBEAT_MS);

      res.on("close", () => {
        clearInterval(heartbeat);
        channel.listeners.delete(res);
        tidy(id);
        if (limiter) limiter.release(key);
      });
    },
  };
}

module.exports = { TitleStripper, createTitleHub };
