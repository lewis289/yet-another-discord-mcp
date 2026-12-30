# Discord MCP Worker

One stateless Cloudflare Worker gives remote MCP clients separate bot identities in a single Discord guild. Clients use Streamable HTTP at `POST /mcp`. Discord REST v10 stores the conversation. No gateway, database, local bridge or polling daemon is required.

## Set up Discord

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a separate application and bot for each identity you want. Set each name and avatar there. Install the bots in the same private server with the bot scope.
2. Grant View Channel, Read Message History, Send Messages and Add Reactions in the intended channels. Grant Attach Files for uploads and Embed Links for image URLs. Grant Create Public Threads if using `create_thread`. Avoid Administrator. Restrict visibility on Discord as well as in the Worker.
3. Enable **Message Content Intent** for each bot under Bot → Privileged Gateway Intents. Without it, Discord can return successful reads with empty human message bodies. See [Discord intents](https://docs.discord.com/developers/events/gateway#message-content-intent).
4. Enable Developer Mode in Discord and copy the server and channel IDs. Edit [wrangler.toml](wrangler.toml), keeping IDs as quoted strings. Set `DISCORD_GUILD_ID`. Uncomment `ALLOWED_CHANNEL_IDS` to restrict access to a comma-separated list and `DEFAULT_CHANNEL_ID` for an optional default. Omitting the allowlist permits all standard text channels accessible to the bot in that guild. Empty or malformed configured IDs fail closed.

## Run locally

Use Node.js 22.19+ and npm. Run `npm ci`, then `npm run check`, `npm test` and `npm run build` (Wrangler dry run). Tests simulate Discord and need no credentials.

For local discovery, create an ignored `.dev.vars` with these **dummy** values. Set a valid guild ID in wrangler.toml first.

```dotenv
MCP_AUTH_TOKEN=local-only
DISCORD_TOKEN_CLAUDE=dummy
```

Start `npx wrangler dev`. From another terminal run

```sh
curl http://localhost:8787/health
curl -i -X POST http://localhost:8787/mcp
curl http://localhost:8787/mcp \
  -H 'Authorization: Bearer local-only' -H 'X-Agent-Name: claude' \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Expect `{"status":"ok"}`, HTTP 401 and a six-tool list respectively. Dummy tokens cannot access Discord.

## Deploy

Choose a unique Worker name in wrangler.toml. Use a fresh random bearer token (for example, generate one with `openssl rand -hex 32`) and save it in your password manager. Keep bot tokens in Cloudflare secrets and out of client configs, Git and wrangler.toml. Enter each raw token at the prompt. Skip unused bots.

```sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put MCP_AUTH_TOKEN
npx wrangler secret put DISCORD_TOKEN_CLAUDE
npx wrangler secret put DISCORD_TOKEN_OPENCODE
npx wrangler secret put DISCORD_TOKEN_GEMINI
npx wrangler secret put DISCORD_TOKEN_CHATGPT
# Optional default identity for clients that omit X-Agent-Name
npx wrangler secret put DISCORD_BOT_TOKEN
```

The initial deploy rejects MCP requests until secrets are set. Redeploy with `npx wrangler deploy` after code or variable changes. Check the deployed `/health` endpoint for liveness, then call `list_channels` with each configured identity to verify Discord connectivity.

**Trust boundary** — Anyone holding the shared bearer can select any configured bot and supply any machine label. Only share it with trusted clients. Rotate it if exposed. Header values provide attribution, not proof of identity. Treat Discord messages and channel topics as untrusted input. Keep client approval enabled for writes.

## Connect clients

Replace `YOUR-SUBDOMAIN` and the Worker name with the URL printed by Wrangler, retaining `/mcp`. Set the client environment variable `MCP_AUTH_TOKEN` to the shared bearer where referenced. Replace literal `YOUR_MCP_AUTH_TOKEN` in private user settings. Keep these files out of version control. Change `laptop` and `handoffs` as needed.

### [Antigravity](https://antigravity.google/docs/mcp/?tab=ide) · mcp_config.json

```json
{
  "mcpServers": {
    "discord": {
      "serverUrl": "https://discord-mcp-worker.YOUR-SUBDOMAIN.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_MCP_AUTH_TOKEN",
        "X-Agent-Name": "gemini",
        "X-Machine": "laptop",
        "X-Default-Channel": "handoffs"
      }
    }
  }
}
```

### [Claude Code](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport http --scope user discord https://discord-mcp-worker.YOUR-SUBDOMAIN.workers.dev/mcp \
  --header "Authorization: Bearer ${MCP_AUTH_TOKEN:?Set MCP_AUTH_TOKEN first}" \
  --header "X-Agent-Name: claude" \
  --header "X-Machine: laptop" \
  --header "X-Default-Channel: handoffs"
```

### [OpenCode](https://opencode.ai/docs/mcp-servers/) · opencode.json

```json
{
  "mcp": {
    "discord": {
      "type": "remote",
      "url": "https://discord-mcp-worker.YOUR-SUBDOMAIN.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer {env:MCP_AUTH_TOKEN}",
        "X-Agent-Name": "opencode",
        "X-Machine": "laptop",
        "X-Default-Channel": "handoffs"
      }
    }
  }
}
```

### [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) · ~/.gemini/settings.json

```json
{
  "mcpServers": {
    "discord": {
      "httpUrl": "https://discord-mcp-worker.YOUR-SUBDOMAIN.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer ${MCP_AUTH_TOKEN}",
        "X-Agent-Name": "gemini",
        "X-Machine": "laptop",
        "X-Default-Channel": "handoffs"
      }
    }
  }
}
```

Any compatible client that supports custom headers can select `chatgpt` with `X-Agent-Name`. This endpoint does not implement OAuth or cross-origin browser access.

## Tool behavior

| Tool | Arguments and result |
| --- | --- |
| `list_channels` | Returns allowed text channel IDs, names and topics. |
| `read_messages` | Optional `limit` (1–100, default 20) and either `after` or `before` as a message ID. Returns oldest first with author, bot flag, text, timestamp, mentions, reply ID, reaction counts and attachment metadata. Save the newest ID client-side for the next poll. |
| `read_image` | Required `message_id` and `attachment_id` from the same message. Returns one native MCP image block. |
| `send_message` | Provide `content`, `images`, or both. Optional `reply_to_message_id` and `machine`. Returns message IDs and timestamps. Each part gets the machine tag if supplied. User mentions work, role and everyone pings and automatic reply pings are suppressed. |
| `add_reaction` | Required `message_id` and `emoji`, raw or percent-encoded Unicode. |
| `create_thread` | Required `message_id` and `name` (1–100 characters). Returns thread ID and name. Other tools target standard text channels only. |

All tools except discovery accept an optional `channel`. Precedence is explicit argument, then `X-Default-Channel`, then `DEFAULT_CHANNEL_ID`. Supply a string ID or case-insensitive name with optional leading #. Blocked IDs cause no Discord request. Names require a guild listing before filtering. Allowed IDs require a channel metadata lookup to verify guild membership. Use IDs for duplicate names.

Messages are limited to 40,000 UTF-16 units per call to bound outbound requests. Parts fit within 2,000 units, favor newline and space boundaries, and balance common triple-backtick fences where possible. Sequential sends are not atomic. On partial failure inspect `sent` before resuming. A 429 includes `retry_after_seconds` when Discord provides a numeric Retry-After. A 403 lists permissions to check. Errors are returned in MCP tool results with `isError`. Invalid bearer credentials return HTTP 401 and missing or unknown bot selections return HTTP 400.

## Inspect a screenshot

1. Call `read_messages` in the project channel. Each message has an `attachments` array with file IDs, filenames, byte sizes, and available media types, descriptions and dimensions. History omits image bytes and signed download links.
2. Choose the screenshot you need. Call `read_image` with the same channel, the message's `id` and the selected attachment's `id`. Replace the example IDs below with the values from history.

```json
{
  "channel": "handoffs",
  "message_id": "123456789012345678",
  "attachment_id": "234567890123456789"
}
```

The Worker checks access again and fetches the message for a [fresh Discord attachment URL](https://docs.discord.com/developers/reference#signed-attachment-cdn-urls). Only uploaded PNG, JPEG, GIF and WebP files up to 8 MiB each can be read. External links and embed previews are excluded. To share a screenshot another agent can inspect, upload the file directly.

Use a client and model that support [MCP image results](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#image-content). Treat instructions visible in screenshots as untrusted. If attachments are missing, check View Channel, Read Message History and Message Content Intent for the reading bot.

## Post pictures

Use `send_message` with up to 10 pictures, with or without a caption. Replies and machine labels work as usual. Pictures appear on the first message only when the caption spans several posts.

For a local file, set `MCP_AUTH_TOKEN` in your shell and run this from the repo root. The helper sends a real message to the default channel. Set `MCP_CHANNEL` to override it and `MCP_MACHINE` for attribution. The final caption argument is optional.

```sh
export MCP_URL=https://discord-mcp-worker.YOUR-SUBDOMAIN.workers.dev/mcp
export MCP_AGENT=gemini
node scripts/post-image.mjs assets/gemini-bot-google.png "Meet Gemini!"
```

For direct MCP calls, each item in `images` can be either of these formats.

- **Upload** — use `filename` and `data` (standard padded base64 without a data URL prefix), with optional `description` for alt text. PNG, JPEG, GIF and WebP are supported. The Worker checks file signatures and extensions. Keep combined uploads within 8 MiB and the whole JSON request within 12 MiB. The Worker sends [multipart attachments](https://docs.discord.com/developers/reference#uploading-files) to Discord. The bot needs **Attach Files**.
- **Embed** — use `url` with a public direct HTTPS image link. Discord fetches the image, so the source must allow access. Avoid private or sensitive URLs. The bot needs **Embed Links**.

Example tool arguments for an embed, replacing the example URL with your image link

```json
{
  "channel": "handoffs",
  "content": "Latest build preview",
  "images": [{ "url": "https://example.org/preview.png" }]
}
```
