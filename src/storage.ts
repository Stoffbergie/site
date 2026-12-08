import { fitCharset, mayCarryCharset } from "./charset";
import { readCompactPack, startsWithCompactMagic } from "./compact";
import type { Env } from "./env";
import { randomId, unownedId } from "./names";
import {
  checkIndex,
  decodeIndex,
  encodeHeader,
  indexWrittenByWorker,
  MAX_DEPLOY_BYTES,
  MAX_INDEX_BYTES,
  PACK_MAGIC,
  PREAMBLE_LENGTH,
  readIndexLength,
  StreamTaker,
  startsWithMagic,
  validPath,
  WORKER_INDEX,
  type Encrypted,
  type PackIndex
} from "./pack";
import { byPathOf } from "./resolve";
import { knownType, SNIFF_BYTES, sniffedType } from "./types";

export const MAX_NAMES = 20;
export const MAX_DEPLOYS = 1000;
const MAX_STORED_BYTES = 5_000_000_000;
export const EDGE_SECONDS = 300;
const HEAD_READ_BYTES = 65_536;
const CHARSET_SNIFF_BYTES = 65_536;
const MEMORY_BYTES = 16_000_000;
const MEMORY_ENTRY_BYTES = 1024;
const DELETES_PER_CALL = 500;
export const EXPIRES_HEADER = "X-Site-Expires";
const INDEX_BY_HEADER = "X-Site-Index";

export type Deploy = { id: string; index: PackIndex; dataStart: number; byPath: Map<string, number> };
export type Stored = { id: string; files: number; size: number; encrypted: Encrypted | null };
export type StoreResult = { stored: Stored } | { problem: string; status: 400 | 411 | 412 | 413 | 429 };
export type Pointer = { id: string; owner: string };
export type PointerRecord = { etag: string; pointer: Pointer | null; releasedBy: string | null };

const memory = new Map<string, { deploy: Deploy; expiresAt: number; charge: number }>();
let memoryBytes = 0;

export function deployKey(id: string): string {
  return `d/${id}`;
}

export function nameKey(name: string): string {
  return `n/${name}`;
}

export function ownedDeployKey(owner: string, id: string): string {
  return `o/${owner}/d/${id}`;
}

export function ownedNameKey(owner: string, name: string): string {
  return `o/${owner}/n/${name}`;
}

export function blockedKey(owner: string): string {
  return `b/${owner}`;
}

export async function storeDeploy(env: Env, request: Request, filename: string, owner: string | null, admitStoredBytes: (storedBytes: number) => Promise<boolean>): Promise<StoreResult> {
  const body = sizedBody(request);
  if ("problem" in body) return body;

  const taker = new StreamTaker(body.stream.getReader());
  const magic = await taker.take(PACK_MAGIC.byteLength);
  let source: ReadableStream<Uint8Array>;
  let total: number;
  let index: PackIndex;
  let writtenByWorker = true;
  let sourceGone = (): boolean => false;

  if (startsWithMagic(magic)) {
    const lengthBytes = await taker.take(PREAMBLE_LENGTH - PACK_MAGIC.byteLength);
    if (lengthBytes.byteLength < PREAMBLE_LENGTH - PACK_MAGIC.byteLength) return malformed("The pack ends before its index.");
    const preamble = new Uint8Array(PREAMBLE_LENGTH);
    preamble.set(magic, 0);
    preamble.set(lengthBytes, PACK_MAGIC.byteLength);
    const indexLength = readIndexLength(preamble);
    if (indexLength > MAX_INDEX_BYTES) return malformed("The pack index is too large.");
    if (PREAMBLE_LENGTH + indexLength > body.length) return malformed("The pack ends before its index.");
    const json = await taker.take(indexLength);
    const check = checkIndex(json, body.length - PREAMBLE_LENGTH - indexLength);
    if ("problem" in check) return malformed(check.problem);
    index = check.index;
    source = taker.remaining([preamble, json]);
    total = body.length;
    writtenByWorker = false;
  } else if (startsWithCompactMagic(magic)) {
    const compact = await readCompactPack(env, taker, body.length, owner);
    if ("problem" in compact) return compact;
    index = compact.index;
    source = compact.source;
    total = compact.total;
    sourceGone = compact.sourceGone;
  } else {
    const safeName = validPath(filename) && !filename.includes("/") ? filename : "file";
    let type = knownType(safeName);
    let head: Uint8Array = new Uint8Array(0);
    if (type === null || mayCarryCharset(type)) {
      head = await taker.take(CHARSET_SNIFF_BYTES - magic.byteLength);
    }
    if (type === null) {
      type = sniffedType(new Uint8Array([...magic, ...head.subarray(0, SNIFF_BYTES - magic.byteLength)]));
    }
    if (mayCarryCharset(type)) {
      const start = new Uint8Array(magic.byteLength + head.byteLength);
      start.set(magic, 0);
      start.set(head, magic.byteLength);
      type = fitCharset(type, start, start.byteLength >= body.length);
    }
    index = { spa: false, files: [{ path: safeName, offset: 0, length: body.length, type, gzip: false }] };
    const header = encodeHeader(index);
    source = taker.remaining([header, magic, head]);
    total = header.byteLength + body.length;
  }

  if (!(await admitStoredBytes(total))) return { problem: "Too many requests; try again in a minute.", status: 429 };

  const size = index.files.reduce((sum, file) => sum + file.length, 0);
  let files = index.files.length;
  if (index.encrypted) files -= 1;
  const listed: Record<string, string> = { files: String(files), size: String(size), ...linkHint(index.encrypted) };
  const metadata: Record<string, string> = { ...listed };
  if (owner) metadata.owner = owner;
  if (writtenByWorker) Object.assign(metadata, WORKER_INDEX);

  let id: string;
  if (owner) id = randomId();
  else id = unownedId();
  const fixed = new FixedLengthStream(total);
  const piping = source.pipeTo(fixed.writable);
  let written: R2Object | null;
  try {
    [written] = await Promise.all([env.SITES.put(deployKey(id), fixed.readable, { customMetadata: metadata, onlyIf: new Headers({ "if-none-match": "*" }) }), piping]);
  } catch {
    if (sourceGone()) return { problem: "An earlier deploy this one builds on is gone; deploy again.", status: 412 };
    return malformed("The upload was shorter or longer than it said; deploy again.");
  }
  if (!written) throw new Error(`Deploy id ${id} was already taken`);
  if (owner) await env.SITES.put(ownedDeployKey(owner, id), "", { customMetadata: listed });
  return { stored: { id, files, size, encrypted: index.encrypted ?? null } };
}

function linkHint(encrypted: Encrypted | undefined): Record<string, string> {
  const hint: Record<string, string> = {};
  if (encrypted?.name) hint.encryptedName = encrypted.name;
  if (encrypted?.linkSalt) hint.linkSalt = encrypted.linkSalt;
  if (encrypted?.preview) hint.preview = "true";
  return hint;
}

export function isEncrypted(object: R2Object): boolean {
  return encryptedName(object) !== null || linkSaltOf(object) !== null;
}

export function hasPreview(object: R2Object): boolean {
  return object.customMetadata?.preview === "true";
}

export function encryptedName(object: R2Object): string | null {
  return object.customMetadata?.encryptedName ?? null;
}

export function linkSaltOf(object: R2Object): string | null {
  return object.customMetadata?.linkSalt ?? null;
}

export async function removeDeploy(env: Env, id: string, owner: string | undefined): Promise<void> {
  const keys = [deployKey(id)];
  if (owner) keys.push(ownedDeployKey(owner, id));
  await env.SITES.delete(keys);
  forget(id);
}

export async function removeDeploys(env: Env, owner: string, ids: string[]): Promise<void> {
  for (let start = 0; start < ids.length; start += DELETES_PER_CALL) {
    const batch = ids.slice(start, start + DELETES_PER_CALL);
    await env.SITES.delete(batch.flatMap((id) => [deployKey(id), ownedDeployKey(owner, id)]));
    for (const id of batch) forget(id);
  }
}

export async function loadDeploy(env: Env, id: string): Promise<Deploy | null> {
  const remembered = memory.get(id);
  if (remembered && Date.now() < remembered.expiresAt) return remembered.deploy;

  const cacheKey = new Request(`https://${env.SITE_DOMAIN}/__index/v2/${id}`);
  const cached = await caches.default.match(cacheKey);
  let header: StoredHeader | null = null;
  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());
    const writtenByWorker = cached.headers.get(INDEX_BY_HEADER) === WORKER_INDEX.index;
    header = { bytes, writtenByWorker, expiresAt: expiryOf(cached) };
  }
  if (!header) {
    const read = await readHeader(env, id);
    if (!read) return null;
    header = { ...read, expiresAt: Date.now() + EDGE_SECONDS * 1000 };
    const headers: Record<string, string> = { "Cache-Control": `public, max-age=${EDGE_SECONDS}`, [EXPIRES_HEADER]: String(header.expiresAt) };
    if (header.writtenByWorker) headers[INDEX_BY_HEADER] = WORKER_INDEX.index;
    await caches.default.put(cacheKey, new Response(header.bytes, { headers }));
  }

  const index = decodeIndex(header.bytes.subarray(PREAMBLE_LENGTH), header.writtenByWorker);
  const byPath = byPathOf(index.files);
  const deploy = { id, index, dataStart: header.bytes.byteLength, byPath };
  remember(id, deploy, header.expiresAt, header.bytes.byteLength);
  return deploy;
}

type StoredHeader = { bytes: Uint8Array; writtenByWorker: boolean; expiresAt: number };

export function expiryOf(cached: Response): number {
  const expiresAt = Number(cached.headers.get(EXPIRES_HEADER));
  if (!Number.isFinite(expiresAt)) return 0;
  return expiresAt;
}

async function readHeader(env: Env, id: string): Promise<{ bytes: Uint8Array; writtenByWorker: boolean } | null> {
  const start = await env.SITES.get(deployKey(id), { range: { offset: 0, length: HEAD_READ_BYTES } });
  if (!start) return null;
  const writtenByWorker = indexWrittenByWorker(start);
  const bytes = new Uint8Array(await start.arrayBuffer());
  const headerLength = PREAMBLE_LENGTH + readIndexLength(bytes);
  if (headerLength <= bytes.byteLength) return { bytes: bytes.slice(0, headerLength), writtenByWorker };
  const whole = await env.SITES.get(deployKey(id), { range: { offset: 0, length: headerLength } });
  if (!whole) return null;
  return { bytes: new Uint8Array(await whole.arrayBuffer()), writtenByWorker };
}

function remember(id: string, deploy: Deploy, expiresAt: number, headerBytes: number): void {
  forget(id);
  const charge = headerBytes + MEMORY_ENTRY_BYTES;
  memory.set(id, { deploy, expiresAt, charge });
  memoryBytes += charge;
  while (memoryBytes > MEMORY_BYTES) {
    const oldest = memory.keys().next().value as string;
    forget(oldest);
  }
}

function forget(id: string): void {
  const remembered = memory.get(id);
  if (!remembered) return;
  memory.delete(id);
  memoryBytes -= remembered.charge;
}

export async function readPointerRecord(env: Env, name: string): Promise<PointerRecord | null> {
  const object = await env.SITES.head(nameKey(name));
  if (!object) return null;
  const id = object.customMetadata?.id;
  const owner = object.customMetadata?.owner;
  if (!id || !owner) return { etag: object.etag, pointer: null, releasedBy: object.customMetadata?.releasedBy ?? null };
  return { etag: object.etag, pointer: { id, owner }, releasedBy: null };
}

export async function readPointer(env: Env, name: string): Promise<Pointer | null> {
  const record = await readPointerRecord(env, name);
  if (!record) return null;
  return record.pointer;
}

export async function writePointer(env: Env, name: string, owner: string, id: string, previousEtag: string | null): Promise<boolean> {
  const written = await env.SITES.put(nameKey(name), crypto.randomUUID(), { customMetadata: { id, owner }, onlyIf: versionCondition(previousEtag) });
  if (!written) return false;
  await env.SITES.put(ownedNameKey(owner, name), "");
  return true;
}

export async function releasePointer(env: Env, name: string, owner: string, releasedBy: string, previousEtag: string): Promise<boolean> {
  const written = await env.SITES.put(nameKey(name), crypto.randomUUID(), { customMetadata: { releasedBy }, onlyIf: versionCondition(previousEtag) });
  if (!written) return false;
  await env.SITES.delete(ownedNameKey(owner, name));
  return true;
}

function versionCondition(previousEtag: string | null): R2Conditional | Headers {
  if (previousEtag === null) return new Headers({ "if-none-match": "*" });
  return { etagMatches: previousEtag };
}

export async function ownedNames(env: Env, owner: string): Promise<string[]> {
  const prefix = ownedNameKey(owner, "");
  const listed = await env.SITES.list({ prefix, limit: 1000 });
  return listed.objects.map((object) => object.key.slice(prefix.length));
}

export async function ownedDeploys(env: Env, owner: string): Promise<R2Object[]> {
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  while (true) {
    const listed = await env.SITES.list({ prefix: ownedDeployKey(owner, ""), limit: 1000, include: ["customMetadata"], cursor });
    objects.push(...listed.objects);
    if (!listed.truncated) return objects;
    cursor = listed.cursor;
  }
}

export async function holdsTooMuch(env: Env, owner: string): Promise<boolean> {
  const deploys = await ownedDeploys(env, owner);
  if (deploys.length >= MAX_DEPLOYS) return true;
  const storedBytes = deploys.reduce((sum, object) => sum + Number(object.customMetadata?.size ?? 0), 0);
  return storedBytes >= MAX_STORED_BYTES;
}

export async function namesPointingAt(env: Env, owner: string, id: string): Promise<string[]> {
  const names = await ownedNames(env, owner);
  const pointers = await Promise.all(names.map((name) => readPointer(env, name)));
  return names.filter((_, position) => pointers[position]?.id === id);
}

function sizedBody(request: Request): { stream: ReadableStream<Uint8Array>; length: number } | { problem: string; status: 411 | 413 } {
  const declared = request.headers.get("content-length");
  const length = Number(declared);
  if (declared === null || !request.body || !Number.isSafeInteger(length) || length <= 0) {
    return { problem: "Send a file or a pack with a Content-Length to deploy.", status: 411 };
  }
  if (length > MAX_DEPLOY_BYTES) return tooLarge();
  return { stream: request.body, length };
}

function tooLarge(): { problem: string; status: 413 } {
  return { problem: "Deploys are limited to 100 MB; leave out large files or host them elsewhere.", status: 413 };
}

function malformed(problem: string): { problem: string; status: 400 } {
  return { problem, status: 400 };
}
