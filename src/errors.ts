import type { Receipt } from "./types";
export class ToolError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retry_after_seconds?: number,
    readonly sent?: Receipt[],
  ) {
    super(message);
  }
}
