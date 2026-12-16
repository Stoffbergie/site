Contract notes for this repo. The code and the tests are the reference for formats, limits and exact behaviour; this file holds what they cannot show: the rules that keep released CLIs, stored deploys and other people's sites working, and why. The rules a check can enforce are checked: `scripts/check-contract.ts` in `vp run lint`, and `scripts/check-deploy.ts` before every deploy.

## Shape

- One Cloudflare Worker, one R2 bucket (`site-files`, staging `site-staging-files`) and a Rust CLI in `cli/`. No accounts, database, Durable Objects, KV or cron (`check-deploy.ts` refuses a build that adds them).
- Deploy only with `pnpm run deploy` (production; CI runs it on `main`) or `pnpm run deploy:staging` (Worker `site-staging` at site-staging.stoff.dev), never `wrangler deploy`: the environment is chosen at build time by `CLOUDFLARE_ENV`, so a bare `wrangler deploy` uploads whatever the last build was. `scripts/check-deploy.ts` refuses a build for the wrong Worker or domain.
- The apex (`SITE_DOMAIN`) serves the homepage, the API and `public/` (`run_worker_first`, so assets never shadow a deployed file). Every `<label>.<domain>` serves deployed content only, never the API. Apex responses carry `nosniff`, `X-Frame-Options: DENY` and a CSP with no scripts (`src/app.ts`), and default to `Cache-Control: no-store, no-transform` so Cloudflare injects no analytics script for the CSP to block; site hosts never get these.
- The usage rows in `src/pages.ts` are the documentation: the homepage, its hidden notes for agents and the text curl gets come from them. Pages are monospace, monotone and framework-free with system fonts, like keep.stoff.dev and hook.stoff.dev. Contact goes through GitHub issues; no email address anywhere (checked).

## Compatibility: never break what is stored or released

- Every stored deploy (`d/<id>`) is self-contained and never rewritten, and released CLIs (v0.1.0 onwards) keep uploading. Any change to the pack formats (`src/pack.ts`, `src/compact.ts`, `cli/src/pack.rs`), the index fields or R2 metadata must keep reading old objects with their old meaning and keep accepting old uploads. `SITEPACK1` is stored as sent; `SITEPACK2` (compressed index, `reuse` of earlier deploys' bytes) is converted to `SITEPACK1` by the Worker.
- Released CLIs also parse the API's answers: the deploy text and JSON, `/list` JSON, and the body and `X-Site-Encrypted`/`X-Site-Link-Salt` headers of `site point`. Add fields; never rename or remove them. The one accepted break: v0.2.0 to v0.4.x do not know link salts, so for a name whose private link was replaced they print the old link and their `-e -n` deploy gets 409. The salt check runs again on every retried pointer write, so no older CLI or race brings an old link back.
- `reuse` copies bytes only from an earlier public deploy of the same owner, bound to its ETag while copying; any mismatch answers 412, which tells the CLI to forget what it remembered and send everything.
- Fields only the Worker may write (`br`, `origin`, R2 metadata `index: "worker"`) are refused in uploads and trusted only on objects the Worker marked, because a client could otherwise forge ETags or encodings.
- One deploy is one request and one streamed R2 write through a `FixedLengthStream`: never buffer an upload, never write one object per file, and refuse a malformed or oversized pack before writing, so a refused or broken-off upload leaves nothing behind. A deploy whose answer is lost is stored, so a retry leaves one extra deploy.
- The CLI and the browser code (`cli/src/crypto.rs`, `cli/src/pack.rs`, `src/browser/`) must stay byte-compatible for encrypted sites; change both together. Key derivation info strings (`site link v1 …`, `site content v1`) and the nonce layout are part of stored data: never change them in place. Visitors' browsers hold keys in IndexedDB (`site`/`keys`/`link`); the code must keep reading the old plain-text form and rewriting it as a non-extractable `CryptoKey`, because an old bootstrap tab can still write it during a rollout.
- Shared tables and rules live in one place each: content types in `cli/src/types.json` (embedded by the CLI, imported by the Worker; never a second copy), path rules in `src/resolve.ts` and host rules in `src/rules.ts` (used by both the Worker and the service worker). Charset detection exists twice (`cli/src/charset.rs`, `src/charset.ts`); keep them in step.

## Security model

- The server never sees what makes a private site readable: keys, contents, content types and file names (except a page address the browser requests directly). The one exception is the link preview: the CLI seals `index.html`'s title and description as `encrypted.preview` with a preview key derived one way from the link key (`site preview token v1`, then `site preview v1` with the content salt), and the link carries that key as its path. The Worker opens the preview only for a request to that path, keeps no copy of the key and never serves the sealed preview, though sampled request logs (`[observability]` in `wrangler.toml`) record preview paths as they record every page address; the boot script turns the path back into `/` before the site opens. The preview key never opens contents. The private part of a key (after the dot) never leaves the machine; the server stores only the SHA-256 of the part before the dot as `owner`. The config file keeps the two parts in separate fields so v0.1.0 never sends the private part.
- The service worker forwards only its exact endpoints (`/__site/meta`, `/__site/boot.js`, `/__site/entries/<n>`) with `no-referrer`, and never a private path. On an encrypted site, a redirect to another origin always carries its own fragment (an empty `#` at least), because browsers copy the request's fragment, which may hold the key, onto a `Location` without one. `/__site/` is reserved on every site, judged on the decoded, slash-collapsed path in both the Worker and the service worker.
- `stoff.dev` is not on the Public Suffix List, so every site shares a registrable domain with every other site and the API. `FIXED_HEADERS` in `src/rules.ts` keeps `_headers` from setting anything that reaches past a site's own origin (`Set-Cookie`, `Clear-Site-Data`, `Origin-Agent-Cluster`, `NEL`, `Report-To`, the session headers). A site's own scripts can still set a cookie for the parent domain, so the Worker never reads cookies and the API authenticates only with bearer keys.
- A released name stays as a record of who released it, and only that key may claim it again, so a name never passes to a new owner whose visitors still run the old site's service worker. Claiming a new name also refuses official-looking and look-alike names (`src/names.ts`).
- `SITE_TOKEN` is for takedowns only. Its endpoints (`GET /deploys/<id>`, `GET /names/<name>`, `PUT`/`DELETE /blocked/<owner>`, `DELETE /owners/<owner>`) answer everyone else as an unknown route and stay off the homepage. To clear out an owner, block first, clear out, and clear out again once in-flight uploads are done.
- Every site-host response goes through `src/cors.ts`; each CORS default yields to what the site set or removed in `_headers`, and credentials are allowed only with an echoed origin, never with `*`.

## CLI behaviour that is a promise

- `site point` and `site rm` change state, so they are retried only when they cannot have reached the server or got 429. Deploys and listings are retried on drops and 429/5xx. Nothing waits without a bound (`cli/src/api.rs`).
- The CLI never follows a redirect: the API never sends one, and following one could repeat a request or send it elsewhere.
- Every file is read once while packing, hashing the bytes it sends; temporary storage is one anonymous file only the owner can read. An encrypted deploy is sealed once, so a retry resends the same ciphertext and a nonce never seals two plaintexts.
- Dot-names never deploy except `.well-known` (`cli/src/dotfiles.rs`, and `src/inline.ts` for inline HTTP/MCP uploads); serving itself never filters stored dot-files, though `src/resolve.ts` does not SPA-fallback dot-paths so missing `/.env` returns 404.
- `_redirects` and `_headers` are parsed by the CLI (`cli/src/rules.rs`) and by the Worker for inline HTTP/MCP uploads (`src/inline.ts`), travelling as the index field `rules`; keep the two parsers in step like charset detection. The Worker validates stored rules with `checkRules` and never serves rule files.
- The deploy cache (`site/deploys.json`) only chooses `reuse` entries; losing it costs a full upload. Encrypted deploys are never remembered.

## Operations

- Rate limits are Workers rate-limit bindings in `wrangler.toml` (`DEPLOYS`, `LOOKUPS`, `BULK`), keyed on `cf-connecting-ip` with IPv6 on its /64.
- Deploys without a key get ids starting with `0`, which owned ids never do, so one R2 lifecycle rule removes them after 7 days. It is applied by hand, once per bucket:
  - `pnpm exec wrangler r2 bucket lifecycle add site-files unowned-deploys d/0 --expire-days 7`
  - `pnpm exec wrangler r2 bucket lifecycle add site-staging-files unowned-deploys d/0 --expire-days 7`
- Removals take up to 5 minutes to show everywhere, because indexes and files are cached in isolate memory and the Cache API for 5 minutes.

## Tests

- Tests are end to end: `tests/e2e` runs the real CLI against the real Worker on `site.localhost`, so `http://<label>.site.localhost:<port>` is a secure context for service workers. Cover user workflows, not internals. The local dev proxy decodes gzip and brotli, so check bytes, not `Content-Encoding`.
- `tests/nav` runs every way of navigating a site in Chromium, Firefox and WebKit, each case on a public and an `-e` deploy. `NAV_BROWSERS` picks browsers and `NAV_SHARD=<n>/<count>` runs one share of the cases. Install browsers once with `pnpm exec playwright install chromium firefox webkit`.
- `tests/properties` checks invariants with generated inputs (fast-check): pure rules against `src/` directly, and isolation, limits and past bug fixes against the real Worker and CLI. A fix whose effect shows in a response gets a property there that fails on the commit before the fix; browser-only fixes stay in the Playwright tests.
- `tests/faults` puts a misbehaving proxy between the CLI and the Worker; it takes about two minutes and runs apart: `SITE_FAULTS=1 vp test run`. Run it for any change to the CLI's networking or retries.
- `vp run check` runs everything locally with `--max-http-header-size=65536`, so responses near the 32 KB header budget pass the local proxy as they pass Cloudflare. GitHub Actions is for deployment and releases only (`deploy.yml` builds, deploys from `main`, and runs a live smoke test).

## CI runs on Jog

Jobs whose `runs-on` is `jog`, `jog-4vcpu`, `jog-8vcpu`, `jog-16vcpu`, or `jog-32vcpu` run on Jog (`https://usejog.com`), not on GitHub-hosted machines.
Keep them on Jog: never switch a failing job back to `ubuntu-latest` to make it pass.
If a job fails because a tool is missing, add a step that installs it.
Sizes, prices, and preinstalled tools: https://usejog.com/llms.txt
