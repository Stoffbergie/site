import type { Env } from "./env";
import { isDeployId } from "./names";
import { EDGE_SECONDS } from "./storage";

const DEFAULT_PROTOCOL = "2025-03-26";

export const MCP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version"
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const TOOLS = [
  {
    name: "deploy_files",
    description:
      "Deploy one or more static files to a live HTTPS URL in one call. Dot-names like .env are skipped automatically except .well-known/, and _redirects/_headers are parsed as site rules and never served. Omit key for a 7-day anonymous deploy, or pass a self-generated site_ key (via Authorization: Bearer header or the key field) to keep deploys and claim a subdomain name.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "object",
          description: "Map of relative file paths (e.g. 'index.html', 'assets/app.js') to UTF-8 text strings, { content, encoding?: 'utf8'|'base64', type? }, or { base64, type? }.",
          additionalProperties: true
        },
        name: {
          type: "string",
          description: "Optional subdomain name (3-40 lowercase letters, digits, hyphens) to claim or update. Requires a Bearer key."
        },
        spa: {
          type: "boolean",
          description: "Serve index.html for extensionless unknown paths even when 404.html exists."
        },
        key: {
          type: "string",
          description: "Optional site_ key (site_ + 26..64 lowercase letters/digits) if not sent in the Authorization: Bearer header."
        }
      },
      required: ["files"]
    }
  },
  {
    name: "list_sites",
    description: "List all subdomain names and deploys owned by your key.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Optional site_ key if not sent in the Authorization: Bearer header."
        }
      }
    }
  },
  {
    name: "point_site",
    description: "Point a subdomain name at one of your earlier deploys (roll back or switch).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Subdomain name to move." },
        id: { type: "string", description: "8-character deploy id." },
        key: { type: "string", description: "Optional site_ key if not sent in the Authorization: Bearer header." }
      },
      required: ["name", "id"]
    }
  },
  {
    name: "remove_site",
    description: "Delete a deploy by 8-character id or release a subdomain name. Deleted deploys clear from edge caches within 5 minutes.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Deploy id (8 chars) or subdomain name." },
        key: { type: "string", description: "Optional site_ key if not sent in the Authorization: Bearer header." }
      },
      required: ["target"]
    }
  }
];

export function mcpDiscovery(origin: string): Response {
  return Response.json(
    {
      name: "site",
      description: "Static sites, live in one request. Deploy multi-file sites, list, roll back, and remove without installing a CLI.",
      endpoint: `${origin}/mcp`,
      transport: "streamable-http",
      authentication: {
        type: "bearer",
        optionalForAnonymousDeploys: true,
        keyFormat: "site_<26..64 lowercase letters or digits>",
        selfGenerated: true
      },
      clientNote: "Send a standard User-Agent header (e.g. site-client/1.0); Python urllib's default User-Agent is rejected at the edge.",
      tools: TOOLS.map((tool) => tool.name)
    },
    { status: 200, headers: MCP_CORS_HEADERS }
  );
}

function rpcOk(id: string | number | null, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result }, { status: 200, headers: MCP_CORS_HEADERS });
}

function rpcError(id: string | number | null, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status: 200, headers: MCP_CORS_HEADERS });
}

function toolOk(id: string | number | null, payload: unknown): Response {
  return rpcOk(id, {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: false
  });
}

function toolErr(id: string | number | null, message: string): Response {
  return rpcOk(id, {
    content: [{ type: "text", text: message.trim() }],
    isError: true
  });
}

function authHeaders(request: Request, argKey: unknown): Headers {
  const headers = new Headers();
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  if (typeof argKey === "string" && argKey.trim().length > 0) {
    const apiKey = argKey.trim().split(".")[0];
    headers.set("authorization", `Bearer ${apiKey}`);
  } else {
    const auth = request.headers.get("authorization");
    if (auth) headers.set("authorization", auth);
  }
  return headers;
}

export async function handleMcp(request: Request, env: Env, dispatch: (internalRequest: Request, env: Env) => Promise<Response>): Promise<Response> {
  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, "Parse error: expected a JSON-RPC 2.0 object.");
  }
  if (!body || typeof body !== "object" || typeof body.method !== "string") {
    return rpcError(null, -32600, "Invalid Request: missing method.");
  }

  const id = body.id === undefined ? null : body.id;
  const origin = new URL(request.url).origin;

  if (body.method === "notifications/initialized") {
    return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
  }
  if (body.method === "ping") {
    return rpcOk(id, {});
  }
  if (body.method === "initialize") {
    const requested = typeof body.params?.protocolVersion === "string" ? body.params.protocolVersion : DEFAULT_PROTOCOL;
    return rpcOk(id, {
      protocolVersion: requested,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "site", version: "0.7.0" },
      instructions: `Deploy static files to ${origin}. Pass a self-generated site_ key (site_ + 26..64 lowercase letters/digits) via Authorization: Bearer or the tool key parameter to own deploys and names; omit it for 7-day anonymous deploys. Set a standard User-Agent header (for example site-client/1.0) if calling from Python urllib.`
    });
  }
  if (body.method === "tools/list") {
    return rpcOk(id, { tools: TOOLS });
  }
  if (body.method !== "tools/call") {
    return rpcError(id, -32601, `Method not found: ${body.method}`);
  }

  const name = typeof body.params?.name === "string" ? body.params.name : "";
  const args = (typeof body.params?.arguments === "object" && body.params.arguments !== null ? body.params.arguments : {}) as Record<string, unknown>;
  const headers = authHeaders(request, args.key);

  if (name === "deploy_files") {
    if (typeof args.files !== "object" || args.files === null || Array.isArray(args.files)) {
      return toolErr(id, 'deploy_files requires a "files" object mapping paths to content.');
    }
    const query = typeof args.name === "string" && args.name.length > 0 ? `?name=${encodeURIComponent(args.name)}` : "";
    const payload = JSON.stringify({ files: args.files, spa: args.spa === true });
    headers.set("content-type", "application/json");
    headers.set("accept", "application/json");
    const internal = new Request(`${origin}/${query}`, { method: "POST", headers, body: payload });
    const res = await dispatch(internal, env);
    if (!res.ok) return toolErr(id, await res.text());
    return toolOk(id, await res.json());
  }

  if (name === "list_sites") {
    const internal = new Request(`${origin}/list`, { method: "GET", headers });
    const res = await dispatch(internal, env);
    if (!res.ok) return toolErr(id, await res.text());
    return toolOk(id, await res.json());
  }

  if (name === "point_site") {
    const siteName = typeof args.name === "string" ? args.name : "";
    const deployId = typeof args.id === "string" ? args.id : "";
    if (!siteName || !deployId) return toolErr(id, "point_site requires both name and id.");
    headers.set("content-type", "application/json");
    const internal = new Request(`${origin}/names/${encodeURIComponent(siteName)}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ id: deployId })
    });
    const res = await dispatch(internal, env);
    if (!res.ok) return toolErr(id, await res.text());
    const url = (await res.text()).trim();
    return toolOk(id, { name: siteName, id: deployId, url });
  }

  if (name === "remove_site") {
    const target = typeof args.target === "string" ? args.target.trim() : "";
    if (!target) return toolErr(id, "remove_site requires target (deploy id or name).");
    const isId = isDeployId(target);
    const endpoint = isId ? `/deploys/${encodeURIComponent(target)}` : `/names/${encodeURIComponent(target)}`;
    const internal = new Request(`${origin}${endpoint}`, { method: "DELETE", headers });
    const res = await dispatch(internal, env);
    if (!res.ok) return toolErr(id, await res.text());
    if (isId) {
      return toolOk(id, {
        target,
        action: "deleted",
        cacheTtlSeconds: EDGE_SECONDS,
        note: `Deleted from storage; cached edge copies expire within ${EDGE_SECONDS} seconds.`
      });
    }
    return toolOk(id, { target, action: "released" });
  }

  return rpcError(id, -32602, `Unknown tool: ${name}`);
}
