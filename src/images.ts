import type { Attachment } from "./types";
import { ToolError } from "./errors";
import { Buffer } from "node:buffer";
import { z } from "zod";

export const maxImageBytes = 8 * 1024 * 1024;
const filename = z
  .string()
  .max(120)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(png|jpe?g|gif|webp)$/i);
export const imagesSchema = z
  .array(
    z.union([
      z.strictObject({
        filename,
        data: z
          .string()
          .min(1)
          .max(4 * Math.ceil(maxImageBytes / 3))
          .describe("Standard base64 image bytes without a data URL prefix."),
        description: z
          .string()
          .trim()
          .min(1)
          .max(1024)
          .optional()
          .describe("Image alt text"),
      }),
      z.strictObject({
        url: z
          .url({ protocol: /^https$/ })
          .max(2048)
          .describe("Public direct HTTPS image URL for a Discord embed."),
      }),
    ]),
  )
  .max(10)
  .describe("Up to 10 uploads or embeds. Uploads share an 8 MiB limit.");
export type Images = z.infer<typeof imagesSchema>;

function detectType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "jpeg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1"))) return "gif";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "webp";
}

export function prepareImages(images: Images) {
  const files: File[] = [];
  const attachments: { id: number; filename: string; description?: string }[] =
    [];
  const embeds: { image: { url: string } }[] = [];
  let total = 0;
  for (const item of images) {
    if ("url" in item) {
      const url = new URL(item.url);
      if (url.username || url.password)
        throw new Error("Image URLs cannot include credentials.");
      embeds.push({ image: { url: url.href } });
      continue;
    }
    const { filename, data, description } = item;
    const bytes = Buffer.from(data, "base64");
    total += bytes.length;
    if (total > maxImageBytes)
      throw new Error("Combined image uploads exceed 8 MiB.");
    if (bytes.toString("base64") !== data)
      throw new Error("Expected standard padded base64 image data.");
    const type = detectType(bytes);
    if (
      !type ||
      type !== filename.split(".").pop()!.toLowerCase().replace(/^jpg$/, "jpeg")
    )
      throw new Error(
        "Image signature must match the PNG, JPEG, GIF or WebP filename.",
      );
    attachments.push({ id: files.length, filename, description });
    files.push(new File([bytes], filename, { type: "image/" + type }));
  }
  return (payload: object) => {
    const message = { ...payload, ...(embeds.length ? { embeds } : {}) };
    if (!files.length) return message;
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ ...message, attachments }));
    files.forEach((file, i) => form.set(`files[${i}]`, file));
    return form;
  };
}

// Never pass the bot token to the CDN, or accept a caller-supplied URL.
export async function downloadImage(channel: string, attachment: Attachment) {
  const { size, content_type } = attachment;
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxImageBytes)
    throw new ToolError("Choose an image attachment up to 8 MiB.");
  const mime = content_type?.split(";")[0].trim().toLowerCase();
  if (
    mime &&
    mime !== "application/octet-stream" &&
    !/^image\/(png|jpeg|gif|webp)$/.test(mime)
  )
    throw new ToolError(
      "Only PNG, JPEG, GIF and WebP attachments are supported.",
    );
  const url = URL.parse(attachment.url);
  const prefix = `/attachments/${channel}/${attachment.id}/`;
  if (
    !url ||
    url.origin !== "https://cdn.discordapp.com" ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(prefix) ||
    !/^[^/]+$/.test(url.pathname.slice(prefix.length))
  )
    throw new ToolError("Invalid Discord attachment location.");
  try {
    const res = await fetch(url.href, { redirect: "error" });
    if (!res.ok || !res.body)
      throw new ToolError(
        "Discord could not serve the attachment. Check that the message is still available.",
        res.status,
      );
    // Bound the stream even when Content-Length is missing or inaccurate.
    const bytes = Buffer.alloc(size);
    let offset = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > size - offset) {
        await reader.cancel();
        throw new ToolError("Image exceeds the reported attachment size.");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    const type = detectType(bytes);
    if (
      offset !== size ||
      !type ||
      (mime && mime !== "application/octet-stream" && mime !== "image/" + type)
    )
      throw new ToolError("Incomplete image or unexpected image format.");
    return { mimeType: "image/" + type, data: bytes.toString("base64") };
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError("Failed to download the Discord attachment.");
  }
}
