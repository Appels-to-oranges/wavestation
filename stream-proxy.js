"use strict";

const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");
const { pipeline } = require("stream");
const { TitleStripper } = require("./stream-titles");

const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 15000;
const MAX_PLAYLIST_BYTES = 1024 * 1024;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/* ===== Address filtering ===== */

const blockedV4 = new net.BlockList();
[
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].forEach(([addr, prefix]) => blockedV4.addSubnet(addr, prefix, "ipv4"));

// Only global unicast IPv6 is reachable, minus ranges that embed or tunnel to
// other addresses. Loopback, private (fc00::/7), link-local and IPv4-mapped
// addresses all fall outside 2000::/3.
const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
[["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]
  .forEach(([addr, prefix]) => blockedV6.addSubnet(addr, prefix, "ipv6"));

function isPublicAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !blockedV4.check(ip, "ipv4");
  if (family === 6) return globalV6.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
  return false;
}

function blockedError() {
  return Object.assign(new Error("Address not allowed"), { code: "EBLOCKED" });
}

// Checking inside the lookup means the address we vetted is the one we connect
// to, so a hostname can't pass the check and then resolve somewhere private.
function guardedLookup(isAllowed) {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const allowed = addresses.filter((a) => isAllowed(a.address));
      if (!allowed.length) return callback(blockedError());
      if (options.all) return callback(null, allowed);
      callback(null, allowed[0].address, allowed[0].family);
    });
  };
}

/* ===== Content types ===== */

const PLAYLIST_TYPE = "application/vnd.apple.mpegurl";
const PLAYLIST_TYPES = new Set([
  PLAYLIST_TYPE, "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl",
]);
const MEDIA_TYPES = new Set([
  "application/ogg", "video/mp2t", "video/mp4", "video/iso.segment",
]);
const UNLABELED_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);

// Returns the content type to send to the browser, or null to refuse.
function mediaType(header, pathname) {
  const type = (header || "").split(";")[0].trim().toLowerCase();
  const unlabeled = UNLABELED_TYPES.has(type);
  if (PLAYLIST_TYPES.has(type)) return PLAYLIST_TYPE;
  if (/\.m3u8$/i.test(pathname) && (unlabeled || type === "text/plain")) return PLAYLIST_TYPE;
  if (/^audio\/[\w.+-]+$/.test(type) || MEDIA_TYPES.has(type)) return type;
  // Some servers mistake .ts segments for a text format.
  if (/\.ts$/i.test(pathname) && type !== "text/html") return "video/mp2t";
  return unlabeled ? "audio/mpeg" : null;
}

/* ===== HLS playlists ===== */

// Segment URLs are relative to the station's server, so point them back here.
function rewritePlaylist(text, baseUrl) {
  const proxied = (uri) => {
    try {
      const abs = new URL(uri, baseUrl);
      if (!/^https?:$/.test(abs.protocol)) return uri;
      return "/api/stream?url=" + encodeURIComponent(abs.href);
    } catch {
      return uri;
    }
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith("#")) {
        return line.replace(/\bURI="([^"]+)"/g, (_m, uri) => `URI="${proxied(uri)}"`);
      }
      return proxied(line.trim());
    })
    .join("\n");
}

/* ===== Rate limiting ===== */

function createLimiter({ maxActive, maxPerMinute }) {
  const clients = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, c] of clients) {
      if (!c.active && now - c.windowStart > 60000) clients.delete(key);
    }
  }, 60000).unref();

  return {
    acquire(key) {
      const now = Date.now();
      let c = clients.get(key);
      if (!c) clients.set(key, (c = { active: 0, count: 0, windowStart: now }));
      if (now - c.windowStart > 60000) {
        c.count = 0;
        c.windowStart = now;
      }
      if (c.active >= maxActive || c.count >= maxPerMinute) return false;
      c.active++;
      c.count++;
      return true;
    },
    release(key) {
      const c = clients.get(key);
      if (c) c.active--;
    },
  };
}

/* ===== Handler ===== */

function createStreamProxy({
  isAllowedAddress = isPublicAddress,
  clientKey = (req) => req.ip,
  maxActive = 12,
  maxPerMinute = 300, // HLS stations fetch a playlist and segments every few seconds
  titles = null, // from createTitleHub
} = {}) {
  const lookup = guardedLookup(isAllowedAddress);
  const limiter = createLimiter({ maxActive, maxPerMinute });

  return function streamProxy(req, res) {
    // Station responses are untrusted: never let one run as a page on our domain.
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    });

    const fail = (status, message) => {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) res.status(status).type("text/plain").send(message);
    };

    const target = req.query.url;
    if (!target) return fail(400, "Missing url param");
    if (typeof target !== "string") return fail(400, "Invalid url");

    const key = clientKey(req);
    if (!limiter.acquire(key)) return fail(429, "Too many requests");

    const onTitle = titles && titles.open(req.query.id, res);
    let current = null;
    res.on("close", () => {
      limiter.release(key);
      if (current) current.destroy();
    });

    const connect = (url, base, redirects) => {
      let parsed;
      try {
        parsed = new URL(url, base);
      } catch {
        return base ? fail(502, "Invalid redirect") : fail(400, "Invalid url");
      }
      if (!/^https?:$/.test(parsed.protocol)) return fail(400, "Invalid protocol");

      // Literal IPs skip the lookup, so check them here.
      const host = parsed.hostname.replace(/^\[|\]$/g, "");
      if (net.isIP(host) && !isAllowedAddress(host)) return fail(403, "Address not allowed");

      const driver = parsed.protocol === "https:" ? https : http;
      const upstream = driver.get(parsed, {
        lookup,
        timeout: UPSTREAM_TIMEOUT_MS,
        // Some large stations end their header lines wrongly, and Node refuses
        // them otherwise. Everything they send is treated as untrusted anyway.
        insecureHTTPParser: true,
        headers: {
          "User-Agent": "WaveStation/1.0",
          "Icy-MetaData": onTitle ? "1" : "0",
          "Accept-Encoding": "identity",
        },
      });
      current = upstream;

      upstream.on("timeout", () => {
        upstream.destroy(Object.assign(new Error("Upstream timeout"), { code: "ETIMEDOUT" }));
      });

      upstream.on("error", (err) => {
        if (current !== upstream) return;
        if (err.code === "EBLOCKED") fail(403, "Address not allowed");
        else if (err.code === "ETIMEDOUT") fail(504, "Upstream timeout");
        else fail(502, "Upstream failed");
      });

      upstream.on("response", (stream) => {
        const { statusCode, headers } = stream;

        if (REDIRECT_CODES.has(statusCode) && headers.location) {
          current = null;
          upstream.destroy();
          if (redirects >= MAX_REDIRECTS) return fail(502, "Too many redirects");
          return connect(headers.location, parsed, redirects + 1);
        }

        if (statusCode < 200 || statusCode >= 300) {
          upstream.destroy();
          return fail(502, "Upstream returned " + statusCode);
        }

        const type = mediaType(headers["content-type"], parsed.pathname);
        if (!type) {
          upstream.destroy();
          return fail(415, "Not an audio stream");
        }

        if (type === PLAYLIST_TYPE) return sendPlaylist(stream, parsed, upstream);

        res.set("Content-Type", type);
        // On an upstream error this destroys the response, so the player sees a
        // dropped connection instead of a clean end.
        const interval = parseInt(headers["icy-metaint"], 10);
        if (onTitle && interval > 0) {
          pipeline(stream, new TitleStripper(interval, onTitle), res, () => {});
        } else {
          pipeline(stream, res, () => {});
        }
      });
    };

    const sendPlaylist = (stream, baseUrl, upstream) => {
      const chunks = [];
      let size = 0;
      stream.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_PLAYLIST_BYTES) {
          upstream.destroy();
          return fail(502, "Playlist too large");
        }
        chunks.push(chunk);
      });
      stream.on("error", () => fail(502, "Upstream failed"));
      stream.on("end", () => {
        if (res.headersSent || res.destroyed) return;
        res.set("Content-Type", PLAYLIST_TYPE);
        res.send(rewritePlaylist(Buffer.concat(chunks).toString("utf8"), baseUrl));
      });
    };

    connect(target, undefined, 0);
  };
}

module.exports = { createLimiter, createStreamProxy, isPublicAddress, mediaType, rewritePlaylist };
