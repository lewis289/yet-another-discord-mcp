export const agents = ["CLAUDE", "OPENCODE", "GEMINI", "CHATGPT"] as const;
export type Env = Partial<
  Record<`DISCORD_TOKEN_${(typeof agents)[number]}`, string>
> & {
  MCP_AUTH_TOKEN: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_GUILD_ID: string;
  DEFAULT_CHANNEL_ID?: string;
  ALLOWED_CHANNEL_IDS?: string;
};
export interface Context {
  token: string;
  guild: string;
  allowed?: Set<string>;
  channel?: string;
  machine?: string;
}
export const snowflake = /^\d{17,20}$/;
export interface Channel {
  id: string;
  guild_id?: string;
  type: number;
  name: string;
  topic?: string | null;
}
interface User {
  id: string;
  username: string;
  bot?: boolean;
}
export interface Receipt {
  id: string;
  timestamp: string;
}
export interface Attachment {
  id: string;
  filename: string;
  url: string;
  size: number;
  content_type?: string;
  description?: string;
  width?: number | null;
  height?: number | null;
}
export interface Message extends Receipt {
  channel_id: string;
  attachments?: Attachment[];
  author: User;
  content: string;
  mentions: User[];
  message_reference?: { message_id?: string };
  reactions?: {
    emoji: { name: string | null; id?: string | null };
    count: number;
  }[];
}
