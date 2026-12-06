import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = ["src", "cli/src", "public", "README.md", "SKILL.md", "AGENTS.md"];
const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((entry) => filesUnder(join(path, entry)));
}

let failed = false;
for (const file of roots.flatMap(filesUnder)) {
  const bytes = readFileSync(file);
  if (bytes.includes(0)) continue;
  const match = bytes.toString("utf8").match(emailPattern);
  if (match) {
    console.error(`${file} has the email address ${match[0]}; contact goes through GitHub issues.`);
    failed = true;
  }
}
if (failed) process.exit(1);
