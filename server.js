const express = require("express");
const path = require("path");
const { createStreamProxy } = require("./stream-proxy");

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

app.get("/api/stream", createStreamProxy({
  // Railway's edge sets X-Real-IP to the visitor's address.
  clientKey: (req) => (IS_PROD && req.get("x-real-ip")) || req.ip,
}));

app.use((_req, res) => {
  res.status(404).sendFile(path.join(__dirname, "public", "404.html"));
});

app.listen(PORT, IS_PROD ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`Wavestation running on port ${PORT}`);
});
