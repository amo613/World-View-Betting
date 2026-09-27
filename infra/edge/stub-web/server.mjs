// A stand in for the web in the Compose test stack (spec 0020): it answers every
// request with the method, path and headers it received, so the tests can see
// exactly what the edge forwards. Static paths answer like assets.
import { createServer } from "node:http";

createServer((req, res) => {
  if (req.url.startsWith("/_next/static/") || req.url.startsWith("/map/")) {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end("// asset");
  }
  const cookie = req.url.startsWith("/set-cookie") ? { "set-cookie": "a=b" } : {};
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...cookie,
  });
  res.end(
    JSON.stringify({ method: req.method, url: req.url, headers: req.headers, at: Date.now() }),
  );
}).listen(3000, "0.0.0.0");
