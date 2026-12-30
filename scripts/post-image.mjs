import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

const { MCP_URL, MCP_AUTH_TOKEN, MCP_AGENT, MCP_CHANNEL, MCP_MACHINE } =
  process.env;
const [, , path, content] = process.argv;
if (!path || !MCP_URL || !MCP_AUTH_TOKEN || !MCP_AGENT) {
  throw new Error(
    "Set MCP_URL, MCP_AUTH_TOKEN and MCP_AGENT. Usage: node scripts/post-image.mjs FILE [CAPTION]",
  );
}
const endpoint = new URL(MCP_URL);
if (
  endpoint.protocol !== "https:" &&
  !(
    endpoint.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
  )
)
  throw new Error("Use HTTPS or a local Worker.");
const info = statSync(path);
if (!info.isFile() || info.size > 8 * 1024 * 1024)
  throw new Error("Choose an image file up to 8 MiB.");
const filename = basename(path).replace(/[^a-zA-Z0-9_.-]/g, "_");
const response = await fetch(endpoint, {
  method: "POST",
  redirect: "error",
  headers: {
    Authorization: "Bearer " + MCP_AUTH_TOKEN,
    "X-Agent-Name": MCP_AGENT,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "send_message",
      arguments: {
        channel: MCP_CHANNEL,
        machine: MCP_MACHINE,
        content,
        images: [{ filename, data: readFileSync(path, "base64") }],
      },
    },
  }),
});
if (!response.ok) throw new Error("Worker returned HTTP " + response.status);
const { result, error } = await response.json();
if (error) throw new Error(error.message);
console.log(result.content[0].text);
if (result.isError) process.exitCode = 1;
