import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

type Route = { pattern: string };
type BuiltConfig = {
  name: string;
  routes?: Route[];
  vars?: { SITE_DOMAIN?: string };
  kv_namespaces?: unknown[];
  d1_databases?: unknown[];
  hyperdrive?: unknown[];
  durable_objects?: { bindings?: unknown[] };
  triggers?: { crons?: unknown[] };
  r2_buckets?: unknown[];
};

const [expectedWorker, expectedDomain] = process.argv.slice(2);
const redirectPath = resolve(".wrangler/deploy/config.json");
const redirect = JSON.parse(readFileSync(redirectPath, "utf8")) as { configPath: string };
const built = JSON.parse(readFileSync(resolve(dirname(redirectPath), redirect.configPath), "utf8")) as BuiltConfig;
const builtDomain = built.vars?.SITE_DOMAIN;
const servesDomain = (built.routes ?? []).some((route) => route.pattern === expectedDomain);

if (built.name !== expectedWorker || builtDomain !== expectedDomain || !servesDomain) {
  console.error(`Refusing to deploy: this build is for the Worker ${built.name} at ${builtDomain}, not ${expectedWorker} at ${expectedDomain}.`);
  process.exit(1);
}

const extras = {
  "KV namespaces": built.kv_namespaces ?? [],
  "D1 databases": built.d1_databases ?? [],
  "Hyperdrive databases": built.hyperdrive ?? [],
  "Durable Objects": built.durable_objects?.bindings ?? [],
  "cron triggers": built.triggers?.crons ?? [],
  "R2 buckets beyond the first": (built.r2_buckets ?? []).slice(1)
};
for (const [kind, entries] of Object.entries(extras)) {
  if (entries.length > 0) {
    console.error(`Refusing to deploy: this build adds ${kind}; site is one Worker and one R2 bucket.`);
    process.exit(1);
  }
}
