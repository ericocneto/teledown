import { extname } from "node:path";

import type { ChannelSummary } from "@shared/types";

export interface VideoDescriptor {
  fileName: string;
  messageId: number;
  mimeType?: string;
  size?: number;
}

const VIDEO_EXTENSION_BY_MIME: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv"
};

export function buildChannelSlug(channel: Pick<ChannelSummary, "id" | "title" | "username">) {
  const base = channel.username || channel.title || "channel";
  const slug = normalizeToSlug(base);
  return `${slug}-${channel.id}`;
}

export function describeVideoMessage(message: unknown): VideoDescriptor | null {
  const messageRecord = message as Record<string, any>;
  const document = messageRecord?.media?.document as Record<string, any> | undefined;
  const messageId = Number(messageRecord?.id);

  if (!document || !Number.isFinite(messageId)) {
    return null;
  }

  const attributes = Array.isArray(document.attributes) ? document.attributes : [];
  const hasVideoAttribute = attributes.some((attribute) =>
    matchesGramAttribute(attribute, "DocumentAttributeVideo", "documentAttributeVideo")
  );
  const isAnimated = attributes.some((attribute) =>
    matchesGramAttribute(attribute, "DocumentAttributeAnimated", "documentAttributeAnimated")
  );

  if (!hasVideoAttribute || isAnimated) {
    return null;
  }

  const mimeType = typeof document.mimeType === "string" ? document.mimeType : undefined;
  if (!mimeType?.startsWith("video/")) {
    return null;
  }

  const rawFileName = attributes.find((attribute) =>
    matchesGramAttribute(attribute, "DocumentAttributeFilename", "documentAttributeFilename")
  )?.fileName as string | undefined;

  const fileName = sanitizeFileName(
    rawFileName && rawFileName.trim().length > 0
      ? rawFileName
      : `message-${messageId}${inferExtension(rawFileName, mimeType)}`
  );

  return {
    fileName,
    messageId,
    mimeType,
    size: typeof document.size === "number" ? document.size : undefined
  };
}

export function inferExtension(fileName: string | undefined, mimeType: string | undefined) {
  if (fileName) {
    const existing = extname(fileName);
    if (existing) {
      return existing;
    }
  }

  if (mimeType && VIDEO_EXTENSION_BY_MIME[mimeType]) {
    return VIDEO_EXTENSION_BY_MIME[mimeType];
  }

  return ".mp4";
}

export function normalizeToSlug(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .toLowerCase() || "channel";
}

export function sanitizeFileName(fileName: string) {
  const trimmed = fileName.trim();
  const sanitized = trimmed.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-");
  return sanitized.slice(0, 220) || "video.mp4";
}

function matchesGramAttribute(attribute: unknown, ...names: string[]) {
  const record = attribute as Record<string, any>;
  const candidates = [
    record?.className,
    record?.constructor?.name,
    record?.SUBCLASS_OF_ID,
    record?._
  ]
    .filter(Boolean)
    .map((value) => String(value));

  return candidates.some((candidate) => names.includes(candidate));
}
