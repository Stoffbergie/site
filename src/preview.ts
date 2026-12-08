import type { Encrypted } from "./pack";

export type Preview = { title?: string; description?: string };

const PREVIEW_PATH = /^\/([A-Za-z0-9_-]{16})$/;
const PREVIEW_INFO = new TextEncoder().encode("site preview v1");
const NONCE_BYTES = 12;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 300;

/**
 * Opens the preview a private site's publisher sealed for link previews. The link carries the preview key as its path, before the #, so a preview service that fetches the link without its fragment can show the page's title; the path never opens the site's contents.
 */
export async function openPreview(encrypted: Encrypted, pathname: string): Promise<Preview | null> {
  const match = PREVIEW_PATH.exec(pathname);
  if (match === null || encrypted.preview === undefined) return null;
  const token = fromBase64Url(match[1]);
  const salt = fromBase64Url(encrypted.contentSalt);
  const sealed = fromBase64Url(encrypted.preview);
  if (token === null || salt === null || sealed === null || sealed.byteLength <= NONCE_BYTES) return null;
  let plain: ArrayBuffer;
  try {
    const base = await crypto.subtle.importKey("raw", token, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: PREVIEW_INFO }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, NONCE_BYTES) }, key, sealed.subarray(NONCE_BYTES));
  } catch {
    return null;
  }
  return checkPreview(plain);
}

function checkPreview(plain: ArrayBuffer): Preview | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { title, description } = parsed as { title?: unknown; description?: unknown };
  const preview: Preview = {};
  if (typeof title === "string" && title !== "") preview.title = title.slice(0, MAX_TITLE);
  if (typeof description === "string" && description !== "") preview.description = description.slice(0, MAX_DESCRIPTION);
  return preview;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}
