import assert from "node:assert/strict";
import https from "node:https";
import http from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

const target = new URL(process.env.KARMA_TEST_ORIGIN);
assert.equal(target.origin, "http://127.0.0.1:3387");
const trace = process.env.KARMA_TEST_LOSS_TRACE;
let drop = Boolean(trace);
https.createServer({
  key: readFileSync(process.env.KARMA_TEST_TLS_KEY),
  cert: readFileSync(process.env.KARMA_TEST_TLS_CERT),
}, async (incoming, outgoing) => {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const isPush = incoming.method === "POST" && incoming.url === "/api/sync/push";
  const mutationId = isPush ? JSON.parse(body.toString()).mutations[0].clientMutationId : null;
  const request = http.request({ hostname: target.hostname, port: target.port, method: incoming.method,
    path: incoming.url, headers: { ...incoming.headers, host: target.host } }, response => {
    if (trace && isPush && response.statusCode === 200) {
      appendFileSync(trace, JSON.stringify({ mutationId, dropped: drop }) + "\n");
      if (drop) {
        drop = false;
        response.resume().on("end", () => outgoing.destroy());
        return;
      }
    }
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  request.on("error", () => outgoing.writeHead(502).end());
  request.end(body);
}).listen(3443, "127.0.0.1");
