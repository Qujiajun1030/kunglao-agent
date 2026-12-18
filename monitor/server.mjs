import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const host = "127.0.0.1";
const port = 42732;
const sessions = new Map();
const assets = new Map(
  ["index.html", "style.css", "app.js", "icons.js"].map((file) => [
    file === "index.html" ? "/" : "/" + file,
    [
      readFileSync(new URL(file, import.meta.url)),
      file.endsWith("html")
        ? "text/html"
        : file.endsWith("css")
          ? "text/css"
          : "text/javascript",
    ],
  ]),
);
const server = createServer(async (req, res) => {
  const end = (status, body = "", type = "text/plain") => {
    res.writeHead(status, {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy":
        "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'",
    });
    res.end(body);
  };
  if (
    req.headers.host !== `${host}:${port}` ||
    (req.headers.origin && req.headers.origin !== `http://${host}:${port}`)
  )
    return end(403);
  if (req.method === "GET") {
    const asset = assets.get(req.url);
    if (asset) return end(200, ...asset);
    if (req.url === "/sessions")
      return end(
        200,
        JSON.stringify([...sessions.values()]),
        "application/json",
      );
    return end(404);
  }
  if (
    req.method !== "POST" ||
    req.url !== "/snapshot" ||
    req.headers["x-kunglao"] !== "pi" ||
    req.headers.origin
  )
    return end(403);
  try {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 180000) return end(413);
    }
    const s = JSON.parse(body);
    if (!/^[a-f0-9-]{36}$/.test(s.id) || typeof s.id !== "string")
      return end(400);
    if (s.remove) {
      sessions.delete(s.id);
      return end(204);
    }
    if (
      !Array.isArray(s.rows) ||
      s.rows.length > 300 ||
      typeof s.project !== "string" ||
      typeof s.phase !== "string" ||
      !Number.isFinite(s.start)
    )
      return end(400);
    for (const r of s.rows) {
      if (
        !Number.isInteger(r.id) ||
        typeof r.tool !== "string" ||
        typeof r.target !== "string" ||
        !Number.isFinite(r.start) ||
        !["running", "ok", "error", "cancelled"].includes(r.state) ||
        (r.state !== "running" && !Number.isFinite(r.end))
      )
        return end(400);
    }
    sessions.set(s.id, { ...s, seen: Date.now() });
    if (sessions.size > 12) {
      const oldest = [...sessions.values()].sort((a, b) => a.seen - b.seen)[0];
      sessions.delete(oldest.id);
    }
    end(204);
  } catch {
    end(400);
  }
});
server.listen(port, host, () =>
  console.log(`Kunglao Monitor http://${host}:${port}`),
);
