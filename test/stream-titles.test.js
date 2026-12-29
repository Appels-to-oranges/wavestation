"use strict";

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const express = require("express");
const { createStreamProxy } = require("../stream-proxy");
const { TitleStripper, createTitleHub } = require("../stream-titles");

const ID = "0123456789abcdef-test";
const servers = [];
after(() => servers.forEach((s) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(); }));

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      servers.push(server);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function textBlock(text, encoding = "utf8") {
  const body = Buffer.from(text, encoding);
  const units = Math.ceil(body.length / 16);
  return Buffer.concat([Buffer.from([units]), body, Buffer.alloc(units * 16 - body.length)]);
}

async function strip(input, interval, chunkSize) {
  const titles = [];
  const audio = [];
  const stripper = new TitleStripper(interval, (t) => titles.push(t));
  stripper.on("data", (d) => audio.push(d));
  for (let i = 0; i < input.length; i += chunkSize) stripper.write(input.subarray(i, i + chunkSize));
  await new Promise((resolve) => stripper.end(resolve));
  return { titles, audio: Buffer.concat(audio).toString() };
}

test("titles are removed from the audio, however it is split up", async () => {
  const input = Buffer.concat([
    Buffer.from("aaaaaaaa"), textBlock("StreamTitle='It's Me - Söng';StreamUrl='';"),
    Buffer.from("bbbbbbbb"), Buffer.from([0]),
    Buffer.from("cccccccc"), textBlock("StreamTitle='Beyonc\xe9 - Halo';", "latin1"),
    Buffer.from("ddd"),
  ]);
  for (const size of [1, 3, 7, 8, 9, 64, 1000]) {
    const { titles, audio } = await strip(input, 8, size);
    assert.deepEqual(titles, ["It's Me - Söng", "Beyoncé - Halo"], `chunks of ${size}`);
    assert.equal(audio, "aaaaaaaabbbbbbbbccccccccddd", `chunks of ${size}`);
  }
});

async function site(stationHandler) {
  const station = await listen(http.createServer(stationHandler));
  const titles = createTitleHub();
  const app = express();
  app.get("/api/stream", createStreamProxy({ isAllowedAddress: () => true, titles }));
  app.get("/api/titles", titles.handler);
  return { station, titles, base: await listen(http.createServer(app)) };
}

test("the page hears titles from its own stream, and nothing is left behind", async () => {
  const { station, titles, base } = await site((req, res) => {
    const wanted = req.headers["icy-metadata"] === "1";
    res.setHeader("Content-Type", "audio/mpeg");
    if (!wanted) return res.end("plain");
    res.setHeader("icy-metaint", "4");
    res.write(Buffer.concat([Buffer.from("aaaa"), textBlock("StreamTitle='One';")]));
  });
  const stop = new AbortController();
  const page = await fetch(`${base}/api/titles?id=${ID}`, { signal: stop.signal });
  assert.match(page.headers.get("content-type"), /^text\/event-stream/);
  const stream = await fetch(`${base}/api/stream?id=${ID}&url=${encodeURIComponent(station)}`, { signal: stop.signal });
  const { value } = await page.body.getReader().read();
  assert.equal(Buffer.from(value).toString(), 'data: "One"\n\n');
  assert.equal(Buffer.from((await stream.body.getReader().read()).value).toString(), "aaaa");
  stop.abort();
  for (let i = 0; i < 50 && titles.channels.size; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(titles.channels.size, 0);

  const plain = await fetch(`${base}/api/stream?url=${encodeURIComponent(station)}`);
  assert.equal(await plain.text(), "plain");
});

test("title requests need a valid id", async () => {
  const { base } = await site((_req, res) => res.end());
  for (const query of ["", "?id=short", "?id=" + encodeURIComponent("bad id with spaces!!"), "?id=a&id=b"]) {
    assert.equal((await fetch(`${base}/api/titles${query}`)).status, 400, query);
  }
});

test("stations with badly ended header lines still play", async () => {
  const raw = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\nConnection: close\r\n\r\nsound"));
  });
  const station = await listen(raw);
  const { base } = await site((_req, res) => res.end());
  const res = await fetch(`${base}/api/stream?url=${encodeURIComponent(station)}`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "sound");
});
