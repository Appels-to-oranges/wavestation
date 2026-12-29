const express = require("express");
const path = require("path");
const { createLimiter, createStreamProxy } = require("./stream-proxy");
const { createTitleHub } = require("./stream-titles");

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === "production";

if (IS_PROD) app.set("trust proxy", 1);

app.use((req, res, next) => {
  if (req.hostname !== "www.wavestation.app") return next();
  res.redirect(301, "https://wavestation.app" + req.originalUrl);
});

app.use(express.static(path.join(__dirname, "public")));

/* ===== Radio stream proxy ===== */

// Railway's edge sets X-Real-IP to the visitor's address.
const clientKey = (req) => (IS_PROD && req.get("x-real-ip")) || req.ip;
const titles = createTitleHub({
  clientKey,
  limiter: createLimiter({ maxActive: 12, maxPerMinute: 120 }),
});

app.get("/api/stream", createStreamProxy({ clientKey, titles }));
app.get("/api/titles", titles.handler);

app.use((_req, res) => {
  res.status(404).sendFile(path.join(__dirname, "public", "404.html"));
});

app.listen(PORT, IS_PROD ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`Wavestation running on port ${PORT}`);
});
