"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createStreamProxy, isPublicAddress, mediaType, rewritePlaylist } = require("../stream-proxy");

let station, stationUrl;
const servers = [];

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, "127.0.0.1", () => {
      servers.push(s);
      resolve(`http://127.0.0.1:${s.address().port}`);
    });
  });
}

function proxy(options) {
  const app = express();
  app.get("/api/stream", createStreamProxy(options));
  return listen(app);
}

const ask = (base, url) => fetch(`${base}/api/stream?url=${encodeURIComponent(url)}`);
const allowAll = { isAllowedAddress: () => true };

before(async () => {
  station = (req, res) => {
    const send = (type, body) => { res.setHeader("Content-Type", type); res.end(body); };
    if (req.url === "/audio") return send("audio/mpeg", "sound");
    if (req.url === "/page") return send("text/html", "<script>1</script>");
    if (req.url === "/live/list.m3u8") return send("application/x-mpegURL", "#EXTM3U\n#EXTINF:6,\nseg1.ts\n");
    if (req.url === "/bad-redirect") { res.writeHead(302, { Location: "http://[bad" }); return res.end(); }
    if (req.url === "/to-metadata") { res.writeHead(302, { Location: "http://169.254.169.254/" }); return res.end(); }
    if (req.url === "/loop") { res.writeHead(302, { Location: "/loop" }); return res.end(); }
    if (req.url === "/hang") { res.setHeader("Content-Type", "audio/mpeg"); return res.write("x"); }
    if (req.url === "/drop") {
      res.setHeader("Content-Type", "audio/mpeg");
      res.write("x");
      return setTimeout(() => res.destroy(), 50);
    }
    res.statusCode = 404;
    res.end();
  };
  stationUrl = await listen(station);
});

after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

test("only public addresses are allowed", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "::1", "::", "fd12::1", "fe80::1", "::ffff:127.0.0.1",
    "64:ff9b::7f00:1", "2002:7f00:1::", "nonsense"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test("private targets are refused, however they are written", async () => {
  const base = await proxy();
  const port = new URL(stationUrl).port;
  for (const host of ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]"]) {
    const res = await ask(base, `http://${host}:${port}/audio`);
    assert.equal(res.status, 403, host);
  }
});

test("a redirect to a private address is refused", async () => {
  const base = await proxy({ isAllowedAddress: (ip) => ip === "127.0.0.1" || isPublicAddress(ip) });
  assert.equal((await ask(base, stationUrl + "/to-metadata")).status, 403);
});

test("a malformed or endless redirect fails without crashing", async () => {
  const base = await proxy(allowAll);
  assert.equal((await ask(base, stationUrl + "/bad-redirect")).status, 502);
  assert.equal((await ask(base, stationUrl + "/loop")).status, 502);
  assert.equal((await ask(base, stationUrl + "/audio")).status, 200);
});

test("audio passes through and web pages do not", async () => {
  const base = await proxy(allowAll);
  const audio = await ask(base, stationUrl + "/audio");
  assert.equal(await audio.text(), "sound");
  assert.equal(audio.headers.get("x-content-type-options"), "nosniff");
  assert.match(audio.headers.get("content-security-policy"), /sandbox/);
  const page = await ask(base, stationUrl + "/page");
  assert.equal(page.status, 415);
  assert.doesNotMatch(await page.text(), /script/);
});

test("bad url params are rejected", async () => {
  const base = await proxy(allowAll);
  for (const q of ["", "?url=nope", "?url=file:///etc/passwd", "?url=a&url=b"]) {
    assert.equal((await fetch(base + "/api/stream" + q)).status, 400, q);
  }
});

test("content types", () => {
  assert.equal(mediaType("audio/aacp; charset=x", "/"), "audio/aacp");
  assert.equal(mediaType(undefined, "/;stream"), "audio/mpeg");
  assert.equal(mediaType("text/plain", "/a.m3u8"), "application/vnd.apple.mpegurl");
  assert.equal(mediaType("text/vnd.trolltech.linguist", "/a.ts"), "video/mp2t");
  assert.equal(mediaType("text/html", "/a.ts"), null);
  assert.equal(mediaType("image/svg+xml", "/"), null);
});

test("playlist links are routed back through the proxy", async () => {
  const out = rewritePlaylist(
    '#EXTM3U\r\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\r\n../b/s.ts?x=1\r\nhttps://cdn.example/s2.ts',
    "https://host.example/a/list.m3u8"
  ).split("\n");
  const p = (u) => "/api/stream?url=" + encodeURIComponent(u);
  assert.equal(out[1], `#EXT-X-KEY:METHOD=AES-128,URI="${p("https://host.example/a/k.key")}"`);
  assert.equal(out[2], p("https://host.example/b/s.ts?x=1"));
  assert.equal(out[3], p("https://cdn.example/s2.ts"));

  const res = await ask(await proxy(allowAll), stationUrl + "/live/list.m3u8");
  assert.ok((await res.text()).includes(p(stationUrl + "/live/seg1.ts")));
});

test("a stream cut off by the station is an error, not a clean end", async () => {
  const res = await ask(await proxy(allowAll), stationUrl + "/drop");
  await assert.rejects(res.text());
});

test("each visitor is limited, and closing a stream frees its slot", async () => {
  const base = await proxy({ ...allowAll, maxActive: 1 });
  const ctrl = new AbortController();
  const open = await fetch(`${base}/api/stream?url=${encodeURIComponent(stationUrl + "/hang")}`, { signal: ctrl.signal });
  assert.equal(open.status, 200);
  assert.equal((await ask(base, stationUrl + "/audio")).status, 429);
  ctrl.abort();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await ask(base, stationUrl + "/audio")).status, 200);

  const few = await proxy({ ...allowAll, maxPerMinute: 1 });
  await (await ask(few, stationUrl + "/audio")).text();
  assert.equal((await ask(few, stationUrl + "/audio")).status, 429);
});
