import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export interface FixtureServer {
  url: string;
  port: number;
  requests: string[];
  close: () => Promise<void>;
}

const PAGE = `<!doctype html>
<html>
  <head><title>Fixture Page</title>
    <style>
      body { font-family: sans-serif; margin: 0; }
      #title { color: #123456; padding: 8px; }
      #card { width: 200px; height: 100px; background: #ffcc00; }
      #tall { height: 3000px; background: linear-gradient(#fff, #000); }
      .hidden-target { visibility: hidden; }
    </style>
  </head>
  <body>
    <h1 id="title">Hello Fixture</h1>
    <div id="card">Card</div>
    <p id="secret">Secret text</p>
    <div class="hidden-target">hidden</div>
    <img id="pixel" src="/pixel.png" width="10" height="10" />
    <div id="tall"></div>
  </body>
</html>`;

export async function startFixtureServer(): Promise<FixtureServer> {
  const requests: string[] = [];

  const server: Server = createServer((req, res) => {
    const url = req.url ?? "/";
    requests.push(url);

    if (url === "/" || url === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(PAGE);
      return;
    }
    if (url === "/tall") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Tall</title></head><body><h1>Tall page</h1><div style="height:5000px;background:linear-gradient(#fff,#000)"></div></body></html>`);
      return;
    }
    if (url === "/redirect-private") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
      res.end();
      return;
    }
    if (url === "/slow") {
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<h1>slow</h1>");
      }, 4000);
      return;
    }
    if (url === "/pixel.png") {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      res.end(PIXEL);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export async function getFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
