import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index";
import { chunks } from "../src/chunks";
import type { Env } from "../src/types";

const guild = "100000000000000001",
  a = "200000000000000002",
  b = "300000000000000003",
  blocked = "400000000000000004";
const env: Env = {
  MCP_AUTH_TOKEN: "secret",
  DISCORD_GUILD_ID: guild,
  DISCORD_TOKEN_CLAUDE: "C",
  DISCORD_TOKEN_GEMINI: "G",
  DEFAULT_CHANNEL_ID: a,
  ALLOWED_CHANNEL_IDS: a + "," + b,
};
const headers = {
  authorization: "Bearer secret",
  "X-Agent-Name": " claUde ",
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};
function rpc(method: string, params = {}, extra = {}, config = env) {
  return worker.fetch(
    new Request("https://example.org/mcp", {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    config,
  );
}
async function call(name: string, args = {}, extra = {}, config = env) {
  const res = await rpc("tools/call", { name, arguments: args }, extra, config);
  assert.equal(res.status, 200);
  const { result } = await res.json<any>();
  return result;
}
const original = globalThis.fetch;
const calls: { path: string; token: string; method: string; body: any }[] = [];
function mock(handler: (path: string) => unknown) {
  globalThis.fetch = async (input, init) => {
    const path = String(input).split("/api/v10")[1];
    calls.push({
      path,
      method: init!.method!,
      token: new Headers(init?.headers).get("Authorization")!,
      body:
        init?.body instanceof FormData
          ? init.body
          : init?.body
            ? JSON.parse(String(init.body))
            : null,
    });
    const result = handler(path);
    return result instanceof Response ? result : Response.json(result);
  };
}
afterEach(() => {
  globalThis.fetch = original;
  calls.length = 0;
});
const channel = { id: a, type: 0, name: "handoffs", guild_id: guild };
const channels = [
  channel,
  { ...channel, id: b, name: "logs" },
  { ...channel, id: blocked, name: "private" },
  { ...channel, type: 2 },
];
const receipt = { id: b, timestamp: "2026-06-01T00:00:00Z" };
test("health, authentication and fail-closed routing", async () => {
  assert.deepEqual(
    await (await worker.fetch(new Request("https://host/health"), env)).json(),
    { status: "ok" },
  );
  assert.equal(
    (
      await worker.fetch(
        new Request("https://host/mcp", { method: "POST" }),
        env,
      )
    ).status,
    401,
  );
  assert.equal(
    (await rpc("tools/list", {}, { authorization: "Bearer wrong" })).status,
    401,
  );
  for (const agent of ["unknown", "opencode", "constructor"]) {
    const res = await rpc(
      "tools/list",
      {},
      { "X-Agent-Name": agent },
      { ...env, DISCORD_BOT_TOKEN: "fallback" },
    );
    assert.equal(res.status, 400);
    assert.match(await res.text(), /X-Agent-Name/);
  }
  const result = await (await rpc("tools/list")).json<any>();
  assert.equal(result.result.tools.length, 6);
});
test("numeric denials precede fetch, names need only guild discovery, cross-guild denied", async () => {
  mock((path) =>
    path.startsWith("/guilds") ? channels : { ...channel, guild_id: b },
  );
  for (const name of ["read_messages", "send_message"]) {
    assert.ok((await call(name, { channel: blocked, content: "x" })).isError);
  }
  assert.equal(calls.length, 0);
  assert.ok((await call("read_messages", { channel: "private" })).isError);
  assert.ok((await call("send_message", { content: "test" })).isError);
  assert.deepEqual(
    calls.map((c) => c.path),
    [`/guilds/${guild}/channels`, `/channels/${a}`],
  );
});
test("discovery, defaults, pagination, human text, mentions and chronological order", async () => {
  const user = { id: a, username: "human" };
  mock((path) =>
    path.startsWith("/guilds")
      ? channels
      : path.includes("/messages")
        ? [b, a].map((id) => ({
            ...receipt,
            id,
            author: user,
            mentions: [user],
            content: "hello",
            message_reference: { message_id: b },
            reactions: [{ emoji: { name: "✅" }, count: 1 }],
          }))
        : channel,
  );
  assert.deepEqual(
    JSON.parse((await call("list_channels")).content[0].text).map(
      (c: any) => c.id,
    ),
    [a, b],
  );
  for (const [args, h, expected] of [
    [{}, {}, a],
    [{}, { "X-Default-Channel": "#LOGS" }, b],
    [{ channel: "handoffs" }, { "X-Default-Channel": "logs" }, a],
    [{ channel: a }, {}, a],
  ] as const) {
    const result = await call("read_messages", { ...args, after: a }, h);
    const messages = JSON.parse(result.content[0].text);
    assert.equal(
      calls.at(-1)?.path,
      `/channels/${expected}/messages?limit=20&after=${a}`,
    );
    assert.deepEqual(messages[0], {
      ...receipt,
      id: a,
      author_name: "human",
      author_id: a,
      is_bot: false,
      content: "hello",
      mentions: [user],
      attachments: [],
      reply_to_id: b,
      reactions: [{ emoji: "✅", count: 1 }],
    });
  }
});
test("isolated bot identities, sequential replies, machine override and reactions", async () => {
  mock((path) =>
    path.includes("reactions")
      ? new Response(null, { status: 204 })
      : path.endsWith("/messages")
        ? receipt
        : channel,
  );
  await Promise.all(
    ["claude", "gemini"].map(async (agent) => {
      const h = { "X-Agent-Name": agent, "X-Machine": "desktop" };
      const result = await call(
        "send_message",
        {
          content: "x".repeat(3500),
          reply_to_message_id: a,
          machine: "laptop",
        },
        h,
      );
      assert.equal(JSON.parse(result.content[0].text).messages.length, 2);
      assert.ok(
        !(
          await call(
            "add_reaction",
            {
              message_id: a,
              emoji: agent === "claude" ? "👀" : encodeURIComponent("👀"),
            },
            h,
          )
        ).isError,
      );
    }),
  );
  for (const token of ["Bot C", "Bot G"]) {
    const writes = calls.filter((c) => c.token === token && c.method !== "GET");
    assert.deepEqual(
      writes.map((c) => c.method),
      ["POST", "POST", "PUT"],
    );
    assert.equal(
      writes[2].path,
      `/channels/${a}/messages/${a}/reactions/%F0%9F%91%80/@me`,
    );
    for (const { body } of writes.slice(0, 2)) {
      assert.ok(
        body.content.startsWith("*[laptop]* ") && body.content.length <= 2000,
      );
      assert.equal(body.message_reference.message_id, a);
    }
  }
});
test("structured rate limits preserve partial delivery", async () => {
  let n = 0;
  mock((path) =>
    !path.endsWith("messages")
      ? channel
      : ++n === 1
        ? receipt
        : new Response(null, {
            status: 429,
            headers: { "Retry-After": "2.5" },
          }),
  );
  const result = await call(
    "send_message",
    { content: "y".repeat(3500) },
    { "X-Machine": "host" },
  );
  assert.equal(result.structuredContent.retry_after_seconds, 2.5);
  assert.deepEqual(result.structuredContent.sent, [receipt]);
  assert.ok(calls[1].body.content.startsWith("*[host]* "));
});
test("fences and Unicode survive splitting", () => {
  const parts = chunks("```ts\n" + "😀".repeat(1840) + "\n```");
  assert.equal(parts.length, 2);
  for (const p of parts)
    assert.ok(
      p.startsWith("```ts\n") &&
        p.endsWith("```") &&
        p.length <= 2000 &&
        !p.includes("�") &&
        p.isWellFormed(),
    );
});
test("fallback requires omitted header and can create a thread", async () => {
  mock((path) =>
    path.endsWith("/threads") ? { id: b, name: "Task" } : channel,
  );
  const { "X-Agent-Name": _, ...withoutAgent } = headers;
  const request = new Request("https://host/mcp", {
    method: "POST",
    headers: withoutAgent,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "create_thread",
        arguments: { message_id: b, name: "Task" },
      },
    }),
  });
  assert.equal((await worker.fetch(request.clone(), env)).status, 400);
  const result = await (
    await worker.fetch(request, { ...env, DISCORD_BOT_TOKEN: "fallback" })
  ).json<any>();
  assert.deepEqual(JSON.parse(result.result.content[0].text), {
    id: b,
    name: "Task",
  });
  assert.deepEqual(calls[1], {
    token: "Bot fallback",
    path: `/channels/${a}/messages/${b}/threads`,
    method: "POST",
    body: { name: "Task" },
  });
});
test("invalid inputs stop early and permission errors omit Discord response details", async () => {
  mock(() => new Response("private", { status: 403 }));
  for (const args of [
    { limit: 101 },
    { before: b, after: a },
    { after: "../" },
    { limit: 0 },
  ]) {
    assert.ok((await call("read_messages", args)).isError);
  }
  assert.ok(
    (
      await call(
        "read_messages",
        {},
        {},
        { ...env, DEFAULT_CHANNEL_ID: undefined },
      )
    ).isError,
  );
  assert.ok(
    (await call("add_reaction", { message_id: b, emoji: "%2E%2E" })).isError,
  );
  assert.equal(calls.length, 0);
  const error = await call("read_messages");
  assert.equal(error.structuredContent.status, 403);
  assert.match(error.structuredContent.error, /View Channel/);
  assert.ok(!JSON.stringify(error).includes("private"));
});
test("an early newline does not force a third part", () => {
  const content = "a".repeat(1100) + "\n" + "b ".repeat(1199) + "c";
  const parts = chunks(content, "laptop");
  assert.equal(parts.length, 2);
  assert.equal(
    parts.map((p) => p.slice("*[laptop]* ".length)).join(""),
    content,
  );
});

const png = {
  filename: "example.png",
  description: "Pixel",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
};
const link = { url: "https://example.org/image.png" };
test("mixed images attach once to the first reply with metadata and original bytes", async () => {
  mock((path) => (path.endsWith("messages") ? receipt : channel));
  const res = await call("send_message", {
    images: [png, link, { ...png, filename: "other.png" }],
    content: "a".repeat(3500),
    reply_to_message_id: b,
    machine: "pc",
  });
  assert.ok(!res.isError);
  assert.equal(calls.length, 3);
  const form = calls[1].body;
  assert.ok(form instanceof FormData);
  const payload = JSON.parse(String(form.get("payload_json")));
  assert.equal(payload.message_reference.message_id, b);
  assert.ok(payload.content.startsWith("*[pc]* "));
  assert.deepEqual(payload.embeds, [{ image: link }]);
  assert.deepEqual(
    payload.attachments.map((item: any) => item.id),
    [0, 1],
  );
  assert.equal(payload.attachments[0].description, "Pixel");
  const file = form.get("files[0]") as File;
  assert.equal(file.type, "image/png");
  assert.equal(file.name, png.filename);
  assert.equal(
    Buffer.from(await file.arrayBuffer()).toString("base64"),
    png.data,
  );
  assert.equal((form.get("files[1]") as File).name, "other.png");
  assert.equal(calls[2].body.embeds, undefined);
  assert.ok(calls[2].body.content.startsWith("*[pc]* "));
});
test("image-only messages work with uploads and remote embeds", async () => {
  mock((path) => (path.endsWith("messages") ? receipt : channel));
  assert.ok(!(await call("send_message", { images: [png] })).isError);
  assert.equal(
    JSON.parse(calls[1].body.get("payload_json")).content,
    undefined,
  );
  assert.ok(!(await call("send_message", { images: [link] })).isError);
  assert.deepEqual(calls[3].body.embeds, [{ image: link }]);
  assert.equal(calls.length, 4);
});
test("reject empty, malformed, oversized and disallowed image posts before Discord", async () => {
  mock(() => channel);
  for (const args of [
    {},
    { images: [] },
    { channel: blocked, images: [png] },
    ...[
      [{ url: "file:///etc/hosts" }],
      [{ url: "https://user:password@example.com/pic" }],
      [{ ...png, data: "broken" }],
      [{ ...png, filename: "bad.gif" }],
      [{ ...png, filename: "../x.png" }],
      Array(11).fill(link),
    ].map((images) => ({ images })),
  ]) {
    assert.ok((await call("send_message", args)).isError);
  }
  const data = Buffer.concat([
    Buffer.from(png.data, "base64"),
    Buffer.alloc(4 * 1024 * 1024),
  ]).toString("base64");
  const result = await call("send_message", {
    images: [
      { ...png, data },
      { ...png, data },
    ],
  });
  assert.match(result.structuredContent.error, /8 MiB/);
  assert.equal(calls.length, 0);
});
test("image post permission errors identify the relevant permissions", async () => {
  mock((path) =>
    path.endsWith("messages") ? new Response(null, { status: 403 }) : channel,
  );
  const res = await call("send_message", { images: [png, link] });
  assert.match(res.structuredContent.error, /Attach Files, Embed Links/);
});

const imageArgs = { message_id: b, attachment_id: blocked };
const attachment = {
  id: imageArgs.attachment_id,
  filename: "screen.png",
  description: "App preview",
  content_type: "image/png",
  width: 1,
  height: 1,
  size: Buffer.from(png.data, "base64").length,
  url: `https://cdn.discordapp.com/attachments/${a}/${imageArgs.attachment_id}/screen.png?ex=123&hm=private`,
};
const post = {
  ...receipt,
  channel_id: a,
  attachments: [attachment],
  author: { id: a, username: "reviewer" },
  mentions: [],
  content: "",
};
test("discover a screenshot and retrieve its bytes as an MCP image with no CDN credentials", async () => {
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    requests.push(req);
    if (req.url === attachment.url)
      return new Response(Buffer.from(png.data, "base64"));
    if (req.url.endsWith("/channels/" + a)) return Response.json(channel);
    if (req.url.endsWith("/messages/" + b)) return Response.json(post);
    return Response.json([post]);
  };
  const history = await call("read_messages");
  assert.equal(requests.length, 2);
  assert.ok(!JSON.stringify(history).includes("hm=private"));
  const [message] = JSON.parse(history.content[0].text);
  const { url, ...metadata } = attachment;
  assert.deepEqual(message.attachments, [metadata]);
  const image = await call(
    "read_image",
    { message_id: message.id, attachment_id: message.attachments[0].id },
    { "X-Agent-Name": "gemini" },
  );
  assert.deepEqual(image.content, [
    { type: "image", mimeType: "image/png", data: png.data },
  ]);
  assert.equal(requests[3].headers.get("Authorization"), "Bot G");
  assert.equal(requests[4].url, url);
  assert.equal(requests[4].redirect, "error");
  assert.equal(requests[4].headers.get("Authorization"), null);
});
test("image access checks stop before CDN for blocked channels, other messages, invalid hosts and oversize attachments", async () => {
  let response = post;
  mock((path) => (path === `/channels/${a}` ? channel : response));
  assert.ok(
    (await call("read_image", { ...imageArgs, channel: blocked })).isError,
  );
  assert.equal(calls.length, 0);
  for (const invalid of [
    { ...post, id: a },
    { ...post, channel_id: b },
    { ...post, attachments: [] },
    ...[
      { id: a },
      { url: "https://example.org/photo.png" },
      { url: attachment.url.replace(a, b) },
      { size: 8 * 1024 * 1024 + 1 },
      { content_type: "image/svg+xml" },
    ].map((item) => ({ ...post, attachments: [{ ...attachment, ...item }] })),
  ]) {
    response = invalid;
    const result = await call("read_image", imageArgs);
    assert.ok(result.isError);
    assert.ok(!JSON.stringify(result).includes("hm=private"));
  }
  assert.ok(
    calls.every(
      (c) =>
        c.path === `/channels/${a}` ||
        c.path === `/channels/${a}/messages/${b}`,
    ),
  );
});
test("image downloads reject bad signatures, truncated and overlong streams, and CDN errors", async () => {
  for (const data of [
    Buffer.alloc(attachment.size),
    Buffer.alloc(attachment.size - 1),
    Buffer.alloc(attachment.size + 1),
    null,
  ]) {
    mock((path) =>
      path === `/channels/${a}`
        ? channel
        : path?.endsWith("/messages/" + b)
          ? post
          : new Response(data, { status: data ? 200 : 403 }),
    );
    const result = await call("read_image", imageArgs);
    assert.ok(result.isError);
    assert.ok(!JSON.stringify(result).includes("hm=private"));
  }
});
