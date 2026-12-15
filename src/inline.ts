import { fitCharset, mayCarryCharset } from "./charset";
import { encodeHeader, MAX_FILES, validPath, type PackFile, type PackIndex } from "./pack";
import { byPathOf, decodePath, findPage, type ListedFile } from "./resolve";
import {
  checkRules,
  FIXED_HEADERS,
  isConfigFile,
  MAX_DYNAMIC_REDIRECTS,
  MAX_HEADER_LINES,
  MAX_HEADER_RULES,
  MAX_REDIRECTS,
  type HeaderLine,
  type HeaderRule,
  type RedirectRule,
  type RedirectStatus,
  type SiteRules
} from "./rules";
import { knownType, SNIFF_BYTES, sniffedType } from "./types";

export const MAX_INLINE_BYTES = 10_000_000;

const MAX_RULE_LINE = 2_000;
const MAX_HEADER_NAME = 200;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const VALID_REDIRECT_STATUSES = new Set<RedirectStatus>([200, 301, 302, 303, 307, 308, 404]);

export type InlineFileInput = string | { content: string; encoding?: "utf8" | "base64"; type?: string } | { base64: string; type?: string };

export type InlinePackResult = { pack: Uint8Array; skipped: string[]; warnings: string[]; files: number; size: number } | { problem: string; status: 400 | 413 };

const normalizePath = (raw: string): string => raw.replace(/^(\.\/|\/)+/, "");
const isHiddenDotPath = (path: string): boolean => path.split("/").some((segment, index) => segment.startsWith(".") && !(index === 0 && segment === ".well-known"));
const isAbsoluteUrl = (text: string): boolean => /^https?:\/\//i.test(text);
const isConditionToken = (token: string): boolean => token.includes("=") && !token.startsWith("/") && !isAbsoluteUrl(token);
const isDynamicPattern = (pattern: string): boolean => pattern.includes("*") || pattern.split("/").some((segment) => /^:[A-Za-z]/.test(segment));
const withoutTrailingSlash = (path: string): string => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value.replace(/\s+/g, ""));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function detectType(path: string, bytes: Uint8Array, explicitType?: string): string {
  let type = explicitType && explicitType.trim().length > 0 && explicitType !== "application/octet-stream" ? explicitType.trim() : knownType(path);
  if (type === null) type = sniffedType(bytes.subarray(0, SNIFF_BYTES));
  if (mayCarryCharset(type)) type = fitCharset(type, bytes.subarray(0, 65_536), bytes.byteLength <= 65_536);
  return type;
}

function encodeUnsafe(text: string): string {
  let encoded = "";
  for (const byte of encoder.encode(text)) {
    encoded += byte >= 0x21 && byte <= 0x7e ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return encoded;
}

function requestedPath(destination: string): string | null {
  const path = destination.split(/[?#]/, 1)[0];
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const url = new URL(path, "http://site.local");
  if (url.origin !== "http://site.local") return null;
  return decodePath(url.pathname);
}

function parseRedirectLine(line: string): RedirectRule | string {
  if (line.length > MAX_RULE_LINE) return `lines are limited to ${MAX_RULE_LINE} characters`;
  const tokens = line.split(/\s+/);
  if (tokens.length < 2) return "a rule needs a path and a destination";
  const source = tokens[0];
  if (isAbsoluteUrl(source)) return "rules for other domains are not supported";
  if (!source.startsWith("/")) return "a rule's path must start with /";

  let position = 1;
  while (position < tokens.length && isConditionToken(tokens[position])) position += 1;
  if (position > 1) return "rules that match query parameters are not supported";
  const destination = tokens[position];
  if (destination === undefined) return "a rule needs a destination";
  position += 1;

  let status: RedirectStatus = 302;
  let force = false;
  const maybeStatus = tokens[position];
  if (maybeStatus !== undefined && /^\d{3}!?$/.test(maybeStatus)) {
    force = maybeStatus.endsWith("!");
    const code = Number(force ? maybeStatus.slice(0, -1) : maybeStatus);
    if (!VALID_REDIRECT_STATUSES.has(code as RedirectStatus)) return `status ${code} is not supported`;
    status = code as RedirectStatus;
    position += 1;
  }
  if (tokens[position] !== undefined) return `${tokens[position]} needs a server; site does not apply conditions`;

  const external = isAbsoluteUrl(destination);
  if (!external && !destination.startsWith("/")) return "a destination must start with / or https://";
  if (external && (status === 200 || status === 404)) return "proxying to another site needs a server; use a 301 or 302 redirect instead";

  const from = decodePath(source);
  if (from === null) return "the path has a broken %-escape";
  if (from.indexOf("*") !== from.lastIndexOf("*")) return "a rule can have only one *";

  const to = encodeUnsafe(destination);
  if (to.length > MAX_RULE_LINE) return `the destination is over ${MAX_RULE_LINE} characters once %-encoded`;

  const keepsQuery = !to.split("#", 1)[0].includes("?");
  if (!external && status !== 200 && status !== 404 && !isDynamicPattern(from) && keepsQuery) {
    const target = requestedPath(to);
    if (target !== null && withoutTrailingSlash(target) === withoutTrailingSlash(from)) return "this rule redirects to itself";
  }
  return { from, to, status, force };
}

function redirectLoops(redirects: RedirectRule[], listed: ListedFile[]): number[][] {
  const firstDynamic = redirects.findIndex((rule) => isDynamicPattern(rule.from));
  const staticCount = firstDynamic === -1 ? redirects.length : firstDynamic;
  const listing = { spa: false, files: listed, byPath: byPathOf(listed) };
  const firstStatic = new Map<string, number>();
  for (let i = 0; i < staticCount; i += 1) {
    const key = withoutTrailingSlash(redirects[i].from);
    if (!firstStatic.has(key)) firstStatic.set(key, i);
  }
  const follow = (requested: string): [number, string] | null => {
    const number = firstStatic.get(withoutTrailingSlash(requested));
    if (number === undefined) return null;
    const rule = redirects[number];
    if (rule.status === 200 || rule.status === 404) return null;
    if (!rule.force && findPage(listing, requested) !== null) return null;
    const next = requestedPath(rule.to);
    if (next === null || withoutTrailingSlash(next) === withoutTrailingSlash(requested)) return null;
    return [number, next];
  };

  const finished = new Set<string>();
  const loops: number[][] = [];
  for (let i = 0; i < staticCount; i += 1) {
    const walk: number[] = [];
    const positions = new Map<string, number>();
    let requested = redirects[i].from;
    while (!finished.has(requested)) {
      const seenAt = positions.get(requested);
      if (seenAt !== undefined) {
        loops.push(walk.slice(seenAt));
        break;
      }
      const step = follow(requested);
      if (step === null) break;
      positions.set(requested, walk.length);
      walk.push(step[0]);
      requested = step[1];
    }
    for (const key of positions.keys()) finished.add(key);
  }
  return loops;
}

function parseHeaderPath(trimmed: string): string | { problem: string } {
  if (isAbsoluteUrl(trimmed)) return { problem: "rules for other domains are not supported" };
  const path = decodePath(trimmed);
  if (path === null) return { problem: "the path has a broken %-escape" };
  if (path.indexOf("*") !== path.lastIndexOf("*")) return { problem: "a path can have only one *" };
  return path;
}

function parseInlineRedirects(text: string, listed: ListedFile[], warnings: string[]): RedirectRule[] {
  const redirects: RedirectRule[] = [];
  const lineNumbers: number[] = [];
  let dynamicCount = 0;
  let overTotal = false;
  let overDynamic = false;

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const parsed = parseRedirectLine(line);
    if (typeof parsed === "string") {
      warnings.push(`_redirects line ${lineNumber}: ignored, ${parsed}`);
      continue;
    }
    const dynamic = isDynamicPattern(parsed.from);
    if (redirects.length >= MAX_REDIRECTS) {
      overTotal = true;
      continue;
    }
    if (dynamic && dynamicCount >= MAX_DYNAMIC_REDIRECTS) {
      overDynamic = true;
      continue;
    }
    if (dynamic) dynamicCount += 1;
    redirects.push(parsed);
    lineNumbers.push(lineNumber);
  }

  const looping = new Set<number>();
  for (const cycle of redirectLoops(redirects, listed)) {
    for (let i = 0; i < cycle.length; i += 1) {
      const rule = cycle[i];
      warnings.push(`_redirects line ${lineNumbers[rule]}: ignored, it redirects in a loop with line ${lineNumbers[cycle[(i + 1) % cycle.length]]}`);
      looping.add(rule);
    }
  }
  if (overTotal) warnings.push(`_redirects: only the first ${MAX_REDIRECTS.toLocaleString("en-US")} rules are used`);
  if (overDynamic) warnings.push(`_redirects: only the first ${MAX_DYNAMIC_REDIRECTS.toLocaleString("en-US")} rules with * or placeholders are used`);
  return redirects.filter((_, position) => !looping.has(position));
}

function parseHeaderLine(line: string): HeaderLine | string {
  const removing = line.startsWith("!");
  const colon = removing ? -1 : line.indexOf(":");
  if (!removing && colon === -1) return "a header line looks like Name: value";
  const name = (removing ? line.slice(1) : line.slice(0, colon)).trim();
  if (name.length === 0 || name.length > MAX_HEADER_NAME || !HEADER_NAME.test(name)) return `${JSON.stringify(name)} is not a header name`;
  if (FIXED_HEADERS.has(name.toLowerCase())) return `${name} is set by site and cannot be changed`;
  if (removing) return { name };
  const value = line.slice(colon + 1).trim();
  if (!HEADER_VALUE.test(value)) return `the value of ${name} must be plain ASCII; %-encode other characters`;
  return { name, value };
}

function parseInlineHeaders(text: string, warnings: string[]): HeaderRule[] {
  const rules: HeaderRule[] = [];
  let skipping = false;
  let totalLines = 0;
  let overRules = false;
  let overLines = false;

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const isPath = !/^[ \t]/.test(raw) && (trimmed.startsWith("/") || isAbsoluteUrl(trimmed));
    if (isPath) skipping = true;
    if (raw.length > MAX_RULE_LINE) {
      warnings.push(`_headers line ${lineNumber}: ignored, lines are limited to ${MAX_RULE_LINE} characters`);
      continue;
    }
    if (isPath) {
      const parsed = parseHeaderPath(trimmed);
      if (typeof parsed !== "string") {
        warnings.push(`_headers line ${lineNumber}: ignored with its headers, ${parsed.problem}`);
        continue;
      }
      if (rules.length >= MAX_HEADER_RULES) {
        overRules = true;
        continue;
      }
      skipping = false;
      rules.push({ path: parsed, headers: [] });
      continue;
    }
    if (skipping) continue;
    const current = rules.at(-1);
    if (current === undefined) {
      warnings.push(`_headers line ${lineNumber}: ignored, a header needs a path line above it`);
      continue;
    }
    const header = parseHeaderLine(trimmed);
    if (typeof header === "string") {
      warnings.push(`_headers line ${lineNumber}: ignored, ${header}`);
      continue;
    }
    if (totalLines >= MAX_HEADER_LINES) {
      overLines = true;
      continue;
    }
    current.headers.push(header);
    totalLines += 1;
  }
  if (overRules) warnings.push(`_headers: only the first ${MAX_HEADER_RULES.toLocaleString("en-US")} paths are used`);
  if (overLines) warnings.push(`_headers: only the first ${MAX_HEADER_LINES.toLocaleString("en-US")} headers are used`);
  return rules.filter((rule) => rule.headers.length > 0);
}

type RawInlineEntry = { rawPath: string; bytes: Uint8Array; explicitType?: string };

function assembleInlinePack(rawEntries: RawInlineEntry[], spa: boolean): InlinePackResult {
  const skipped: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let redirectsText: string | null = null;
  let headersText: string | null = null;
  const packFiles: PackFile[] = [];
  const payloads: Uint8Array[] = [];
  let offset = 0;

  for (const entry of rawEntries) {
    const path = normalizePath(entry.rawPath);
    if (!validPath(path)) return { problem: `Bad file path: ${JSON.stringify(entry.rawPath)}.`, status: 400 };
    if (isHiddenDotPath(path)) {
      skipped.push(path);
      continue;
    }
    if (seen.has(path)) return { problem: `Duplicate file path: ${path}.`, status: 400 };
    seen.add(path);
    if (isConfigFile(path)) {
      try {
        const text = decoder.decode(entry.bytes);
        if (path === "_redirects") redirectsText = text;
        if (path === "_headers") headersText = text;
      } catch {
        warnings.push(`${path}: ignored, it is not UTF-8 text`);
      }
      continue;
    }
    if (packFiles.length >= MAX_FILES) return { problem: `A deploy can hold at most ${MAX_FILES} files.`, status: 413 };
    if (offset + entry.bytes.byteLength > MAX_INLINE_BYTES) {
      return { problem: "Inline multi-file deploys are limited to 10 MB; use the site CLI for larger folders (up to 100 MB).", status: 413 };
    }
    const type = detectType(path, entry.bytes, entry.explicitType);
    packFiles.push({ path, offset, length: entry.bytes.byteLength, type, gzip: false });
    payloads.push(entry.bytes);
    offset += entry.bytes.byteLength;
  }

  if (packFiles.length === 0) return { problem: "Provide at least one deployable public file.", status: 400 };

  let rules: SiteRules | undefined;
  if (redirectsText !== null || headersText !== null) {
    const redirects = redirectsText === null ? [] : parseInlineRedirects(redirectsText, packFiles, warnings);
    const headers = headersText === null ? [] : parseInlineHeaders(headersText, warnings);
    if (redirects.length > 0 || headers.length > 0) {
      const checked = checkRules({ redirects, headers });
      if ("problem" in checked) warnings.push(`rules ignored: ${checked.problem}`);
      else rules = checked.rules;
    }
  }

  const index: PackIndex = rules ? { spa, files: packFiles, rules } : { spa, files: packFiles };
  const header = encodeHeader(index);
  const pack = new Uint8Array(header.byteLength + offset);
  pack.set(header, 0);
  let cursor = header.byteLength;
  for (const chunk of payloads) {
    pack.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { pack, skipped, warnings, files: packFiles.length, size: offset };
}

function decodeInlineInput(rawPath: string, spec: InlineFileInput): RawInlineEntry | { problem: string; status: 400 } {
  if (typeof spec === "string") return { rawPath, bytes: encoder.encode(spec) };
  if (spec && typeof spec === "object" && "base64" in spec && typeof spec.base64 === "string") {
    const bytes = decodeBase64(spec.base64);
    if (bytes === null) return { problem: `Invalid base64 content for ${rawPath}.`, status: 400 };
    return { rawPath, bytes, explicitType: typeof spec.type === "string" ? spec.type : undefined };
  }
  if (spec && typeof spec === "object" && "content" in spec && typeof spec.content === "string") {
    const explicitType = typeof spec.type === "string" ? spec.type : undefined;
    if (spec.encoding === "base64") {
      const bytes = decodeBase64(spec.content);
      if (bytes === null) return { problem: `Invalid base64 content for ${rawPath}.`, status: 400 };
      return { rawPath, bytes, explicitType };
    }
    if (spec.encoding === undefined || spec.encoding === "utf8") return { rawPath, bytes: encoder.encode(spec.content), explicitType };
    return { problem: `Unsupported encoding for ${rawPath}; use "utf8" or "base64".`, status: 400 };
  }
  return { problem: `File ${rawPath} must be a string, { content, encoding?, type? }, or { base64, type? }.`, status: 400 };
}

export async function parseInlineJsonDeploy(request: Request): Promise<InlinePackResult> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_INLINE_BYTES * 1.4) {
    return { problem: "JSON deploy payload is too large (10 MB limit); use the site CLI for larger folders.", status: 413 };
  }
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return { problem: 'Request body is not valid JSON. Send {"files":{"index.html":"<h1>hi</h1>"},"spa":false}.', status: 400 };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { problem: 'JSON deploy body must be an object like {"files":{"index.html":"<h1>hi</h1>"}}.', status: 400 };
  }
  const { files, spa } = parsed as { files?: unknown; spa?: unknown };
  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    return { problem: 'JSON deploy body needs a "files" object mapping paths to content strings.', status: 400 };
  }
  if (spa !== undefined && typeof spa !== "boolean") return { problem: '"spa" must be a boolean.', status: 400 };
  const rawEntries = Object.entries(files as Record<string, InlineFileInput>);
  if (rawEntries.length === 0) return { problem: "Provide at least one file in files.", status: 400 };
  if (rawEntries.length > MAX_FILES) return { problem: `A deploy can hold at most ${MAX_FILES} files.`, status: 413 };

  const collected: RawInlineEntry[] = [];
  for (const [rawPath, spec] of rawEntries) {
    const decoded = decodeInlineInput(rawPath, spec);
    if ("problem" in decoded) return decoded;
    collected.push(decoded);
  }
  return assembleInlinePack(collected, spa ?? false);
}

export async function parseMultipartDeploy(request: Request): Promise<InlinePackResult> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_INLINE_BYTES * 1.2) {
    return { problem: "Multipart deploy is limited to 10 MB; use the site CLI for larger folders (up to 100 MB).", status: 413 };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { problem: "Could not read multipart/form-data upload.", status: 400 };
  }

  let spa = false;
  const collected: RawInlineEntry[] = [];
  for (const [field, value] of form.entries()) {
    if (field === "spa" && typeof value === "string") {
      spa = value === "true" || value === "1";
      continue;
    }
    if (typeof value === "string") {
      collected.push({ rawPath: field, bytes: encoder.encode(value) });
    } else {
      const rawPath = (field === "file" || field === "files") && value.name ? value.name : field;
      collected.push({ rawPath, bytes: new Uint8Array(await value.arrayBuffer()), explicitType: value.type });
    }
  }
  return assembleInlinePack(collected, spa);
}
