import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { Source } from "./sources.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

export interface RunningServer {
  server: Server;
  url: string;
  close(): Promise<void>;
}

export async function startServer(source: Source, webDir: string, port: number, host = "127.0.0.1"): Promise<RunningServer> {
  const clients = new Set<import("node:http").ServerResponse>();
  const unsubscribe = source.subscribe((msg) => {
    const payload = msg.type === "reset" ? "event: reset\ndata: {}\n\n" : `data: ${JSON.stringify({ events: msg.events, agents: msg.agents, total: msg.total })}\n\n`;
    for (const res of clients) res.write(payload);
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/snapshot") {
      const body = JSON.stringify(source.snapshot());
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url.pathname === "/api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hi\n\n");
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const file = normalize(join(webDir, rel));
    if (!file.startsWith(normalize(webDir) + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });

  const actualPort = await listen(server, port, host);
  return {
    server,
    url: `http://${host === "0.0.0.0" ? "localhost" : host}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        unsubscribe();
        for (const c of clients) c.end();
        server.close(() => resolve());
      }),
  };
}

async function listen(server: Server, port: number, host: string): Promise<number> {
  for (let p = port, tries = 0; tries < 20; p++, tries++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(p, host);
      });
      return (server.address() as AddressInfo).port;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || port === 0) throw err;
    }
  }
  throw new Error(`no free port from ${port}`);
}
