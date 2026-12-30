import { ToolError } from "./errors";
import { downloadImage, prepareImages, type Images } from "./images";
import {
  snowflake,
  type Context,
  type Channel,
  type Message,
  type Receipt,
} from "./types";
import { chunks } from "./chunks";

export class Discord {
  constructor(private ctx: Context) {}
  private async api<T>(
    path: string,
    permission: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch("https://discord.com/api/v10" + path, {
        method,
        redirect: "error",
        headers: {
          Authorization: "Bot " + this.ctx.token,
          ...(body instanceof FormData
            ? {}
            : { "Content-Type": "application/json" }),
          "User-Agent":
            "DiscordBot (https://github.com/lewis289/yet-another-discord-mcp, 1.0.0)",
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch {
      throw new ToolError(
        "Discord connection failed. Check the channel before retrying a write.",
      );
    }
    const status = response.status;
    if (status === 429) {
      const delay = Number(response.headers.get("Retry-After") ?? NaN);
      if (Number.isFinite(delay) && delay >= 0)
        throw new ToolError(
          `Discord rate limit. Retry after ${delay} seconds.`,
          status,
          delay,
        );
      throw new ToolError(
        "Discord rate limit. Back off before retrying.",
        status,
      );
    }
    if (status === 403)
      throw new ToolError(
        "Discord denied access. Check View Channel and " +
          permission +
          " for this bot.",
        status,
      );
    if (status === 401)
      throw new ToolError("Discord rejected the selected bot token.", status);
    if (status === 404)
      throw new ToolError(
        "Discord could not find the guild, channel, message or emoji.",
        status,
      );
    if (!response.ok)
      throw new ToolError(`Discord request failed (HTTP ${status}).`, status);
    return status === 204 ? (undefined as T) : response.json<T>();
  }
  private permitted(id: string) {
    return !this.ctx.allowed || this.ctx.allowed.has(id);
  }
  async list() {
    const channels = await this.api<Channel[]>(
      `/guilds/${this.ctx.guild}/channels`,
      "guild membership",
    );
    return channels
      .filter(
        (c) =>
          c.type === 0 &&
          (!c.guild_id || c.guild_id === this.ctx.guild) &&
          this.permitted(c.id),
      )
      .map(({ id, name, topic }) => ({ id, name, topic: topic ?? null }));
  }
  private async resolve(channel = this.ctx.channel) {
    if (!channel)
      throw new ToolError(
        "Specify channel or set X-Default-Channel or DEFAULT_CHANNEL_ID.",
      );
    if (snowflake.test(channel)) {
      if (!this.permitted(channel))
        throw new ToolError("Channel blocked by ALLOWED_CHANNEL_IDS.");
      // IDs are globally unique, but the bot may also belong to other guilds.
      const c = await this.api<Channel>(
        "/channels/" + channel,
        "guild membership",
      );
      if (c.guild_id !== this.ctx.guild || c.type !== 0 || c.id !== channel)
        throw new ToolError("Expected a text channel in the configured guild.");
      return channel;
    }
    if (/^\d+$/.test(channel))
      throw new ToolError("Channel IDs must have 17–20 digits.");
    const name = channel.replace(/^#+/, "").toLowerCase();
    const matches = (await this.list()).filter(
      (c) => c.name.toLowerCase() === name,
    );
    if (!matches.length)
      throw new ToolError(
        "Channel not found or blocked by ALLOWED_CHANNEL_IDS.",
      );
    if (matches.length > 1)
      throw new ToolError("Multiple channels match. Specify a channel ID.");
    return matches[0].id;
  }
  async read({
    channel,
    limit = 20,
    before,
    after,
  }: {
    channel?: string;
    limit?: number;
    before?: string;
    after?: string;
  }) {
    if (before && after)
      throw new ToolError("Use either before or after, not both.");
    const id = await this.resolve(channel);
    const params = new URLSearchParams({ limit: String(limit) });
    if (before) params.set("before", before);
    if (after) params.set("after", after);
    const data = await this.api<Message[]>(
      `/channels/${id}/messages?${params}`,
      "Read Message History (enable Message Content Intent for human text)",
    );
    return data
      .sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)))
      .map((m) => ({
        id: m.id,
        timestamp: m.timestamp,
        author_name: m.author.username,
        author_id: m.author.id,
        is_bot: !!m.author.bot,
        content: m.content,
        attachments: (m.attachments ?? []).map(
          ({
            id,
            filename,
            size,
            content_type,
            description,
            width,
            height,
          }) => ({
            id,
            filename,
            size,
            content_type,
            description,
            width,
            height,
          }),
        ),
        mentions: m.mentions.map(({ id, username }) => ({ id, username })),
        reply_to_id: m.message_reference?.message_id,
        reactions: (m.reactions ?? []).map(({ emoji, count }) => ({
          emoji: emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name,
          count,
        })),
      }));
  }
  async readImage({
    channel,
    message_id,
    attachment_id,
  }: {
    channel?: string;
    message_id: string;
    attachment_id: string;
  }) {
    const id = await this.resolve(channel);
    // Refresh the signed URL and verify access with this request's bot.
    const message = await this.api<Message>(
      `/channels/${id}/messages/${message_id}`,
      "Read Message History",
    );
    if (message.id !== message_id || message.channel_id !== id)
      throw new ToolError("Message does not match the requested channel.");
    const attachment = message.attachments?.find(
      (item) => item.id === attachment_id,
    );
    if (!attachment)
      throw new ToolError(
        "Attachment unavailable. Check the message and attachment IDs and Message Content Intent.",
      );
    return downloadImage(id, attachment);
  }
  async send({
    channel,
    content = "",
    images = [],
    machine = this.ctx.machine,
    reply_to_message_id,
  }: {
    channel?: string;
    content?: string;
    images?: Images;
    machine?: string;
    reply_to_message_id?: string;
  }) {
    if (machine && !/^[\w. -]{1,64}$/.test(machine))
      throw new ToolError(
        "Use a machine label of up to 64 letters, digits, spaces, dots, underscores or hyphens.",
      );
    if (!content && !images.length)
      throw new ToolError("Provide content or at least one image.");
    let withImages;
    try {
      withImages = prepareImages(images);
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : "Invalid images.");
    }
    const parts = content
      ? chunks(content, machine)
      : [machine ? `*[${machine}]*` : ""];
    if (content && parts.some((part) => !part.trim()))
      throw new ToolError(
        "Message contains an empty chunk. Remove excessive whitespace.",
      );
    const id = await this.resolve(channel);
    const sent: Receipt[] = [];
    for (const part of parts) {
      try {
        const payload = {
          content: part || undefined,
          allowed_mentions: { parse: ["users"], replied_user: false },
          message_reference: reply_to_message_id
            ? { message_id: reply_to_message_id }
            : undefined,
        };
        const first = !sent.length;
        const permissions = ["Send Messages"];
        if (reply_to_message_id) permissions.push("Read Message History");
        if (first && images.some((i) => "data" in i))
          permissions.push("Attach Files");
        if (first && images.some((i) => "url" in i))
          permissions.push("Embed Links");
        const { id: messageId, timestamp } = await this.api<Receipt>(
          `/channels/${id}/messages`,
          permissions.join(", "),
          "POST",
          first ? withImages(payload) : payload,
        );
        sent.push({ id: messageId, timestamp });
      } catch (e) {
        if (!sent.length) throw e;
        const error =
          e instanceof ToolError
            ? e
            : new ToolError("Unknown Discord response.");
        throw new ToolError(
          "Partial send. Check sent messages before retrying. " + error.message,
          error.status,
          error.retry_after_seconds,
          sent,
        );
      }
    }
    return { messages: sent };
  }
  async react({
    channel,
    message_id,
    emoji,
  }: {
    channel?: string;
    message_id: string;
    emoji: string;
  }) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(emoji);
    } catch {
      throw new ToolError("Malformed emoji encoding.");
    }
    if (!/^[\p{Emoji}\p{Emoji_Component}\u200D\uFE0F]+$/u.test(decoded))
      throw new ToolError("Provide a Unicode emoji.");
    const id = await this.resolve(channel);
    await this.api(
      `/channels/${id}/messages/${message_id}/reactions/${encodeURIComponent(decoded)}/@me`,
      "Read Message History and Add Reactions",
      "PUT",
    );
    return { ok: true };
  }
  async thread({
    channel,
    message_id,
    name,
  }: {
    channel?: string;
    message_id: string;
    name: string;
  }) {
    const id = await this.resolve(channel);
    const thread = await this.api<Channel>(
      `/channels/${id}/messages/${message_id}/threads`,
      "Create Public Threads",
      "POST",
      { name },
    );
    return { id: thread.id, name: thread.name };
  }
}
