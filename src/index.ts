import { createHash, timingSafeEqual } from "node:crypto";
import { agents, snowflake, type Env } from "./types";
import { handleMcp } from "./mcp";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, origin } = new URL(request.url);
    if (pathname === "/health" && request.method === "GET")
      return Response.json({ status: "ok" });
    if (pathname !== "/mcp") return new Response("Not found", { status: 404 });
    const h = request.headers;
    const bearer = h.get("Authorization")?.match(/^Bearer +([^\s,]+)$/i)?.[1];
    if (
      !env.MCP_AUTH_TOKEN ||
      !bearer ||
      !timingSafeEqual(digest(bearer), digest(env.MCP_AUTH_TOKEN))
    ) {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": "Bearer" },
      });
    }
    if (h.has("Origin") && h.get("Origin") !== origin)
      return new Response("Forbidden origin", { status: 403 });
    if (request.method !== "POST")
      return new Response("POST required", {
        status: 405,
        headers: { Allow: "POST" },
      });
    const name = h.get("X-Agent-Name")?.trim().toUpperCase();
    const agent = agents.find((a) => a === name);
    const token =
      name === undefined
        ? env.DISCORD_BOT_TOKEN
        : agent && env[`DISCORD_TOKEN_${agent}`];
    if (!token)
      return new Response(
        "Set X-Agent-Name to a configured bot (claude, opencode, gemini, chatgpt).",
        { status: 400 },
      );
    const allowed = env.ALLOWED_CHANNEL_IDS?.split(",").map((s) => s.trim());
    if (
      !snowflake.test(env.DISCORD_GUILD_ID) ||
      allowed?.some((id) => !snowflake.test(id)) ||
      (env.DEFAULT_CHANNEL_ID !== undefined &&
        !snowflake.test(env.DEFAULT_CHANNEL_ID))
    )
      return new Response("Invalid guild or channel configuration", {
        status: 500,
      });
    return handleMcp(request, {
      token,
      guild: env.DISCORD_GUILD_ID,
      allowed: allowed && new Set(allowed),
      channel: h.get("X-Default-Channel")?.trim() || env.DEFAULT_CHANNEL_ID,
      machine: h.get("X-Machine")?.trim(),
    });
  },
};
