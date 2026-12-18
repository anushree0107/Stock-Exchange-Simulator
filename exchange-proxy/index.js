/**
 * OPTIONAL EXTERNAL MARKET DATA PROXY (Backpack Exchange)
 * -------------------------------------------------------
 * This standalone proxy forwards requests to external https://api.backpack.exchange
 * for comparing external public market feeds. It is NOT part of this application's
 * own matching engine backend (which runs on v2-backend/api :3000 and v2-backend/ws :3001).
 */
const express = require("express");
const { createProxyMiddleware } = require("http-proxy-middleware");
const app = express();

const targetUrl = "https://api.backpack.exchange";

app.use((req, res, next) => {
  // Set the CORS headers
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Allow-Credentials", "true");
  res.header("Access-Control-Expose-Headers", "Content-Length, Content-Range");
  next();
});

app.use(
  "/",
  createProxyMiddleware({
    target: targetUrl,
    changeOrigin: true,
    onProxyReq: (proxyReq, req, res) => {},
    onProxyRes: (proxyRes, req, res) => {},
  })
);

const PORT = 3020;
app.listen(PORT, () => {
  console.log(`Proxy server is running on http://localhost:${PORT}`);
});
