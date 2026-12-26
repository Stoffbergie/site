const SOURCE_URL = "https://github.com/Stoffbergie/site";
const RELEASES_URL = "https://github.com/Stoffbergie/site/releases/latest";
const ISSUES_URL = "https://github.com/Stoffbergie/site/issues";
const TAGLINE = "Static sites, live in one command.";
const HEADLINE = "Put a folder on the web.";
const HOME_DESCRIPTION = `${TAGLINE} Free static hosting, no signup required. Upload a folder in one request and get a live URL.`;

const STYLE = `
:root{--bg:#fafafa;--fg:#171717;--muted:#737373;--line:#e5e5e5;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#8f8f8f;--line:#262626}}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg);color:var(--fg);font:14px/1.7 ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;-webkit-text-size-adjust:100%}
body{max-width:52rem;margin:0 auto;padding:14vh 1.5rem 6rem}
a{color:inherit;text-decoration-color:var(--muted);text-underline-offset:3px}
header{margin-bottom:3.5rem;display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.5rem 1.5rem}
header .brand{display:flex;align-items:baseline;gap:.5rem;color:var(--muted);white-space:nowrap}
header .brand a{text-decoration:none}
header .brand .current{color:var(--fg);font-weight:600}
header nav{color:var(--muted);white-space:nowrap}
h1{font-size:1rem;font-weight:600;overflow-wrap:anywhere}
h2{margin:3rem 0 .75rem;color:var(--muted);font-size:.75rem;font-weight:400;letter-spacing:.08em;text-transform:uppercase}
p{color:var(--muted)}
dt,code{font:inherit;overflow-wrap:anywhere;user-select:all}
footer{margin-top:4rem}
.commands{display:grid;grid-template-columns:minmax(0,1fr) 14.5rem;gap:.8rem 2rem}
.commands dd{margin:0;color:var(--muted)}
details{margin-top:2.5rem}
summary{color:var(--muted);cursor:pointer}
details p{margin-top:2rem}
.files{margin-top:2rem;border-top:1px solid var(--line);list-style:none}
.files li{display:grid;grid-template-columns:minmax(0,1fr) 6rem;gap:1rem;padding:.35rem 0;border-bottom:1px solid var(--line)}
.files a{overflow-wrap:anywhere}
.files span{color:var(--muted);text-align:right}
@media(max-width:600px){.commands{grid-template-columns:1fr;gap:0}.commands dd{margin-bottom:1rem}}
:focus-visible{outline:2px solid var(--fg);outline-offset:3px}
header a,footer a,.files a{position:relative}
header a::after,footer a::after{content:"";position:absolute;inset:-.6rem 0}
.files a::after{content:"";position:absolute;inset:-.35rem 0}
footer a{display:inline-block}
a:active{color:var(--muted)}
p a:active,summary:active{color:var(--fg)}
`;

type Row = [command: string, label: string, description: string];
type Section = { title: string; rows: Row[] };

const AUTOMATION_GUIDANCE =
  "Agents and automation: deploy with site --no-copy <folder> and read the URL from stdout (or pass --json on deploy, ls, point and rm for structured JSON output). Full agent guide: /SKILL.md (and /llms.txt). The key in site key owns your deploys and names; never print, log or share it. Remove deploys you made for a one-off task with site rm <id> when the task is done (removed deploys may stay cached for up to 5 minutes). A link from site -e carries its key after #; share it only with people who should read the site.";

function usage(origin: string, domain: string): Section[] {
  return [
    {
      title: "Install",
      rows: [
        ["brew install stoffbergie/tap/site", "With Homebrew", "Install the site CLI with Homebrew on macOS or Linux."],
        [
          `curl -fsSL ${origin}/install.sh | sh`,
          "Without Homebrew",
          "Install a verified macOS or Linux release binary without Homebrew (set SITE_INSTALL_DIR=/path to choose the directory, default ~/.local/bin)."
        ]
      ]
    },
    {
      title: "Use",
      rows: [
        [
          "site dist",
          "Deploy a folder",
          `Upload a folder in one request and print a URL like https://k3m9xq2a.${domain}. Every deploy gets its own URL and never changes. Dot-names such as .env are skipped automatically, except .well-known/.`
        ],
        [
          "site dist -n todo",
          "Give it a name",
          `Also point https://todo.${domain} at this deploy. The first deploy claims the name; later deploys with your key move it. Browsers keep storage, sign-ins and service workers per address, so use a name for anything people come back to.`
        ],
        [
          "site dist -e",
          "Keep it private",
          "Encrypt every file, name and type on this machine and print a link with the key after #. Only the full link opens the site, in a browser; the server stores ciphertext and never sees the key. With -n the link stays the same across redeploys. Anyone with the full link can read the site; to cut off access, deploy again with site dist -e -n todo --new-link, which prints a new link and stops the old one opening the name (later deploys keep the new link; site point back at an older deploy brings its link back), and remove the deploys made with the old link. Link previews show the page's title and description, sealed with a preview key in the link's path, before the #; the address without it shows only the name. Needs the CLI, not curl."
        ],
        ["site ls", "Your sites", "List your names, the deploy each points at, and your deploys with their age, size and file count. Add --json for machine-readable output."],
        ["site point todo k3m9xq2a", "Roll back", "Point a name at one of your earlier deploys."],
        [
          "site rm k3m9xq2a",
          "Remove",
          "Delete a deploy, or release a name with site rm todo. A deploy a name points at stays until the name moves. Removed deploys may keep serving from cache for up to 5 minutes."
        ]
      ]
    },
    {
      title: "More",
      rows: [
        ["site index.html style.css", "Loose files", "Deploy files from different places; each lands at the root under its filename."],
        ["cat page.html | site -", "From a pipe", "Deploy stdin as index.html."],
        [
          "site dist --spa",
          "Single-page apps",
          "Serve index.html for client-side routes, any path not ending in a file extension. Apps whose only page is index.html, with no 404.html, get this without the flag."
        ],
        ["site dist --json", "JSON output", "Print machine-readable JSON on stdout (also works on site ls --json, site point --json and site rm --json)."],
        [
          "dist/_redirects, dist/_headers",
          "Redirects and headers",
          "A _redirects or _headers file at the root of the folder works as on Netlify and Cloudflare Pages: redirects, rewrites such as /* /index.html 200, custom 404 pages and custom headers. Lines that need a server are reported when you deploy and skipped."
        ],
        ["site key", "Your key", "Print the key that owns your deploys and names. It is made the first time you deploy and kept on this machine."],
        ["site key <key>", "Another machine", "Save your key on a second machine to deploy, list and remove the same sites from there."],
        [RELEASES_URL, "Prebuilt binaries", "Download a macOS or Linux binary (for example site-x86_64-unknown-linux-gnu.tar.gz or site-aarch64-unknown-linux-gnu.tar.gz plus SHA256SUMS) directly."]
      ]
    },
    {
      title: "Agents",
      rows: [
        [
          `${origin}/mcp`,
          "Remote MCP server",
          `Streamable HTTP JSON-RPC 2.0 endpoint (POST ${origin}/mcp, discovery at ${origin}/.well-known/mcp.json) with tools deploy_files, list_sites, point_site and remove_site.`
        ],
        [`${origin}/SKILL.md`, "Agent guide", `Full CLI, HTTP multi-file API, MCP, private deploys and verification instructions (plain-text index at ${origin}/llms.txt).`]
      ]
    },
    {
      title: "curl",
      rows: [
        [
          `curl -T page.html ${origin}`,
          "Deploy one file",
          "Upload a single file; its type comes from the filename and it is served at / and under its name. Prints the URL. Without a key it is removed after 7 days."
        ],
        [
          `curl -T page.html -H 'Authorization: Bearer <key before the dot>' '${origin}/page.html?name=todo'`,
          "Name it",
          "Deploy with a key to own the deploy, keep it until you remove it, and claim or move a name. Put the filename in the URL path before ?name= so its path and type are kept. Without the CLI, generate your own key: site_ plus 26 to 64 lowercase letters or digits (for example site_$(openssl rand -hex 16))."
        ],
        [
          `curl -F 'index.html=@dist/index.html' -F 'assets/app.js=@dist/assets/app.js' ${origin}`,
          "Deploy multiple files",
          'Upload a multi-file site over HTTP without the CLI (up to 10 MB) via multipart/form-data (field name = relative path, optional -F spa=true) or POST JSON: Content-Type: application/json with {"files":{"index.html":"...","assets/app.js":"..."},"spa":false}. _redirects and _headers are parsed as rules and never served. Use base64 via {"content":"...","encoding":"base64"} or {"base64":"..."}. Add -H \'Accept: application/json\' for JSON output (includes link, skipped, warnings).'
        ],
        [`curl -H 'Authorization: Bearer <key before the dot>' ${origin}/list`, "List as JSON", "Your names and deploys."],
        [`curl -X DELETE -H 'Authorization: Bearer <key before the dot>' ${origin}/deploys/<id>`, "Delete a deploy", "Remove a deploy you own. DELETE /names/<name> releases a name."]
      ]
    }
  ];
}

const LIMITS = `Deploys made with a key stay until you remove them; deploys made without one are removed after 7 days. Each deploy holds up to 100 MB and 5000 files; each key holds up to 20 names, 1000 deploys and 5 GB of files. Names are 3 to 40 lowercase letters, digits and hyphens. Errors are plain text: 400 bad upload or name, 401 missing key, 403 not yours or key limit reached, 409 name taken, 413 too large, 429 too many requests.`;

function summary(domain: string): string {
  return `Free static hosting, no signup required. Sites live at https://k3m9xq2a.${domain} or https://todo.${domain} (no custom domains). Deploys made with a key stay until removed; anonymous deploys expire after 7 days.`;
}

export function homeText(origin: string, domain: string): string {
  const lines = [`site: ${TAGLINE.toLowerCase()}`, "", AUTOMATION_GUIDANCE, "", summary(domain), ""];
  for (const section of usage(origin, domain)) {
    lines.push(section.title.toUpperCase());
    const width = Math.max(...section.rows.map(([command]) => command.length));
    for (const [command, , description] of section.rows) lines.push(`  ${command.padEnd(width)}  # ${description}`);
    lines.push("");
  }
  lines.push(LIMITS, "", `Agent guide: ${origin}/SKILL.md`, `Report abuse or problems: ${ISSUES_URL}`, "");
  return lines.join("\n");
}

export function llmsText(origin: string, domain: string): string {
  return [
    "# site",
    "",
    `> ${TAGLINE} ${summary(domain)}`,
    "",
    "## Docs",
    "",
    `- [Agent skill and full guide](${origin}/SKILL.md): Complete CLI, HTTP multi-file API, MCP, private deploys, verification and error handling instructions.`,
    `- [Remote MCP endpoint](${origin}/mcp): Streamable HTTP MCP JSON-RPC server (discovery at ${origin}/.well-known/mcp.json) with deploy_files, list_sites, point_site and remove_site.`,
    `- [One-line installer](${origin}/install.sh): Install a verified CLI binary without Homebrew (supports SITE_INSTALL_DIR).`,
    `- [Plain-text reference](${origin}/): Send Accept: text/plain or Accept: text/markdown to the root URL.`,
    `- [Prebuilt CLI binaries](${RELEASES_URL}): macOS and Linux (x86_64, aarch64) binaries plus SHA256SUMS.`,
    `- [Source and issues](${SOURCE_URL}): Worker and Rust CLI source code.`,
    "",
    "## Quick Reference",
    "",
    homeText(origin, domain)
  ].join("\n");
}

export function homePage(origin: string, domain: string): string {
  const sections = usage(origin, domain).map((section) => {
    const rows = section.rows.map(([command, label, description]) => `<dt>${escapeHtml(command)}</dt><dd>${escapeHtml(label)}<span hidden> ${escapeHtml(description)}</span></dd>`).join("");
    return `<h2>${section.title}</h2><dl class="commands">${rows}</dl>`;
  });
  return layout(
    `site · ${HEADLINE}`,
    `<h1>${HEADLINE}</h1>
<p hidden id="automation">${escapeHtml(AUTOMATION_GUIDANCE)}</p>
${sections.slice(0, 2).join("")}
<details><summary>More options</summary>${sections.slice(2).join("")}<p>${escapeHtml(LIMITS)}</p></details>
<footer><p><a href="${SOURCE_URL}">Source</a> · <a href="/SKILL.md">Agent guide</a> · <a href="${ISSUES_URL}">Report abuse</a></p></footer>
<script type="application/ld+json">${JSON.stringify(structuredData(origin))}</script>`,
    {
      description: HOME_DESCRIPTION,
      url: `${origin}/`,
      social: { image: `${origin}/social/site.png`, width: 1200, height: 630, alt: TAGLINE, card: "summary_large_image" },
      index: true,
      branded: true
    }
  );
}

function structuredData(origin: string): Record<string, unknown> {
  const url = `${origin}/`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        name: "site",
        url,
        description: TAGLINE
      },
      {
        "@type": "SoftwareApplication",
        name: "site",
        url,
        description: HOME_DESCRIPTION,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "macOS, Linux",
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD"
        },
        sameAs: SOURCE_URL,
        softwareHelp: {
          "@type": "CreativeWork",
          url: `${origin}/SKILL.md`
        }
      }
    ]
  };
}

export function installScript(): string {
  return `#!/bin/sh
set -eu

REPO="Stoffbergie/site"
INSTALL_DIR="\${SITE_INSTALL_DIR:-$HOME/.local/bin}"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Linux)
    case "$ARCH" in
      x86_64|amd64) TARGET="x86_64-unknown-linux-gnu" ;;
      aarch64|arm64) TARGET="aarch64-unknown-linux-gnu" ;;
      *) echo "site install: unsupported Linux architecture: $ARCH" >&2; exit 1 ;;
    esac
    ;;
  Darwin)
    case "$ARCH" in
      x86_64) TARGET="x86_64-apple-darwin" ;;
      arm64|aarch64) TARGET="aarch64-apple-darwin" ;;
      *) echo "site install: unsupported macOS architecture: $ARCH" >&2; exit 1 ;;
    esac
    ;;
  *)
    echo "site install: unsupported OS: $OS" >&2
    exit 1
    ;;
esac

if [ -n "\${SITE_VERSION:-}" ]; then
  TAG="$SITE_VERSION"
else
  LATEST_URL="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest")"
  TAG="\${LATEST_URL##*/}"
fi

ARCHIVE="site-$TARGET.tar.gz"
BASE_URL="https://github.com/$REPO/releases/download/$TAG"

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

curl -fsSL -o "$TMPDIR/$ARCHIVE" "$BASE_URL/$ARCHIVE"
curl -fsSL -o "$TMPDIR/SHA256SUMS" "$BASE_URL/SHA256SUMS"

EXPECTED="$(awk -v file="$ARCHIVE" '{ f=$2; sub(/^\\*/, "", f); sub(/^\\.\\//, "", f); if (f == file) print $1 }' "$TMPDIR/SHA256SUMS")"
if [ -z "$EXPECTED" ]; then
  echo "site install: checksum for $ARCHIVE not found in SHA256SUMS" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "$TMPDIR/$ARCHIVE" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "$TMPDIR/$ARCHIVE" | awk '{ print $1 }')"
else
  echo "site install: need sha256sum or shasum to verify download" >&2
  exit 1
fi

if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo "site install: checksum mismatch for $ARCHIVE" >&2
  exit 1
fi

tar -xzf "$TMPDIR/$ARCHIVE" -C "$TMPDIR"
BIN_PATH="$(find "$TMPDIR" -type f -name site | head -n 1)"
if [ -z "$BIN_PATH" ]; then
  echo "site install: site binary not found in archive" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
install -m 0755 "$BIN_PATH" "$INSTALL_DIR/site"
echo "Installed $INSTALL_DIR/site ($TAG)"
`;
}

export function notFoundPage(): string {
  return layout("Not found · site", `<h1>Not found</h1>\n<p>Nothing is here.</p>`, { description: "Nothing is here.", branded: true });
}

export function privateSitePage(preview: { title: string; description: string; image: string }): string {
  return layout(
    preview.title,
    `<section data-state="opening"><h1>Private site</h1><p>Opening…</p><noscript><p>This site is encrypted and opens in the browser; turn on JavaScript to read it.</p></noscript></section>
<section data-state="private" hidden><h1>This site is private</h1><p>Open it with the full link, including the key after #.</p></section>
<section data-state="wrong" hidden><h1>This key does not open this site</h1><p>Check that the link is complete, or ask whoever shared it for a new one.</p></section>
<section data-state="unsupported" hidden><h1>This browser cannot open private sites</h1><p>Private sites are decrypted by a service worker. Open the full link in a regular window of a current browser.</p></section>
<section data-state="failed" hidden><h1>Could not open this site</h1><p>Reload the page to try again.</p></section>
<section data-state="stuck" hidden><h1>This page did not open</h1><p>Go to the <a href="/">home page</a>, or open the full link again.</p></section>
<script src="/__site/boot.js"></script>`,
    {
      description: preview.description,
      social: { image: preview.image, width: 180, height: 180, alt: `Icon of ${preview.title}`, card: "summary" }
    }
  );
}

export function fileListPage(hostname: string, files: { path: string; length: number }[]): string {
  const rows = files.map((file) => `<li><a href="/${encodePath(file.path)}">${escapeHtml(file.path)}</a><span>${size(file.length)}</span></li>`).join("");
  return layout(
    hostname,
    `<h1>${escapeHtml(hostname)}</h1>
<p>${files.length} files</p>
<ul class="files">${rows}</ul>`,
    { description: `Files on ${hostname}` }
  );
}

type Social = { image: string; width: number; height: number; alt: string; card: "summary" | "summary_large_image" };

function layout(title: string, body: string, metadata: { description: string; url?: string; social?: Social; index?: boolean; branded?: boolean }): string {
  const canonical = metadata.url ? `<link rel="canonical" href="${escapeHtml(metadata.url)}">\n<meta property="og:url" content="${escapeHtml(metadata.url)}">\n` : "";
  const social = metadata.social
    ? `${canonical}<meta property="og:type" content="website">
<meta property="og:site_name" content="site">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(metadata.description)}">
<meta property="og:image" content="${escapeHtml(metadata.social.image)}">
<meta property="og:image:width" content="${metadata.social.width}">
<meta property="og:image:height" content="${metadata.social.height}">
<meta property="og:image:alt" content="${escapeHtml(metadata.social.alt)}">
<meta name="twitter:card" content="${metadata.social.card}">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(metadata.description)}">
<meta name="twitter:image" content="${escapeHtml(metadata.social.image)}">`
    : "";
  const icons = metadata.branded
    ? `<link rel="icon" href="/favicon.png" type="image/png">\n<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n<link rel="alternate" type="text/markdown" href="/SKILL.md" title="Agent guide">\n<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt">`
    : "";
  const header = metadata.branded
    ? `<header><div class="brand"><a href="https://stoff.dev">stoff.dev</a><span>/</span><a class="current" href="/">site</a></div><nav aria-label="Other tools"><a href="https://keep.stoff.dev">keep</a> · <a href="https://beam.stoff.dev">beam</a> · <a href="https://hook.stoff.dev">hook</a> · <a href="https://reach.stoff.dev">reach</a></nav></header>`
    : "";
  return `<!doctype html>
<html lang="en" prefix="og: https://ogp.me/ns#">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(metadata.description)}">
<meta name="robots" content="${metadata.index ? "index, follow" : "noindex, nofollow"}">
${social}
${icons}
<style>${STYLE}</style>
</head>
<body>
${header}
<main>
${body}
</main>
</body>
</html>`;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
