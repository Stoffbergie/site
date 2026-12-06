import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const forbiddenBindings = ["kv_namespaces", "d1_databases", "hyperdrive", "durable_objects", "triggers"];
const textRoots = ["src", "cli/src", "public", "README.md", "SKILL.md", "AGENTS.md"];
const textExtensions = [".ts", ".rs", ".json", ".md", ".txt", ".html"];
const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

const problems: string[] = [];

const wrangler = readFileSync("wrangler.toml", "utf8");
for (const binding of forbiddenBindings) {
  const table = new RegExp(`^\\s*\\[\\[?(env\\.[\\w-]+\\.)?${binding}[\\].]`, "m");
  const key = new RegExp(`^\\s*${binding}\\s*=`, "m");
  if (table.test(wrangler) || key.test(wrangler)) problems.push(`wrangler.toml adds ${binding}; site is one Worker and one R2 bucket.`);
}

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((entry) => filesUnder(join(path, entry)));
}

for (const file of textRoots.flatMap(filesUnder)) {
  if (!textExtensions.some((extension) => file.endsWith(extension))) continue;
  const match = readFileSync(file, "utf8").match(emailPattern);
  if (match) problems.push(`${file} has the email address ${match[0]}; contact goes through GitHub issues.`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
