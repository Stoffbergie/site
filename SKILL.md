---
name: site
description: Deploys static files to a live URL with the site CLI, including naming a site, redeploying, rolling back and removing deploys. Use when a request involves site.stoff.dev, publishing a built folder, an HTML page or a preview link for static files. Not for developing, deploying, or releasing the site repository.
---

# Site

Produce a working URL for static files. A key on this machine owns deploys and names; deploys made with it stay until removed, and uploads without one expire after 7 days.

## Deploy

```sh
site --no-copy dist
site --no-copy dist -n todo
site --no-copy index.html style.css
make report | site --no-copy -
url=$(site --no-copy dist)
```

- Deploy the built output the request is about (`dist`, `build`, a single page), not the source tree. site builds nothing; build first if the request implies it.
- Pass `--no-copy` on every deploy unless the user asks to copy the link.
- Stdout holds one link; details go to stderr. Check the exit status before using it. With `-n`, stdout is the named URL and the deploy's own URL is on stderr.
- Read what you deploy first: the URL is public to anyone who has it.
- Deploy build output as it is. Clean URLs, `404.html`, `200.html`, base paths, `.well-known/`, `_redirects`, `_headers`, precompressed files and legacy text encodings all work, and a site without a favicon gets one drawn for it, so add no placeholder. A single-page app gets `index.html` on its routes without a flag when that is its only page, it ships a script file and there is no `404.html`; otherwise pass `--spa`. Names starting with a dot never deploy, except `.well-known/`; read the stderr notes, which also list skipped rules. The README's "What gets served" section has the details.
- Over 100 MB or 5000 files is refused before upload; leave out large files rather than retrying.
- Check `command -v site`. If absent, install with `brew install stoffbergie/tap/site`, or use a binary from the [releases](https://github.com/Stoffbergie/site/releases). Without the CLI, `curl -T page.html https://site.stoff.dev` deploys one file. Keep any existing `SITE_URL` and `SITE_KEY`.

## Private sites

Pass `-e` when the content is private or the user asks. Only the full link, with the key after `#`, opens the site, in a browser with JavaScript. The link is the secret: give it only to the user and never log it. Plain fetches of a private site get a "this site is private" page, so verify it in a browser or say that only the deploy was verified. Link previews show only the name, or what `--title` and `--description` set; those two are not encrypted, so leave them out unless the user asks for a preview, and never put private details in them.

## Names

`-n todo` points `https://todo.site.stoff.dev` at the deploy; later deploys with the same key move it, visible on the next load. Use a name when the user wants a stable URL or the site keeps sign-ins, storage or service workers; one-off previews need none. "That name is taken" means another key owns it: pick another name. A name holding an encrypted site refuses a deploy without `-e`. To cut off holders of a named private link, deploy with `-e -n <name> --new-link`, then remove the deploys made under the old link (`site ls` lists them). Names are 3 to 40 lowercase letters, digits and hyphens, and brand or credential words are refused.

## List, roll back and remove

```sh
site ls
site point todo k3m9xq2a
site rm k3m9xq2a
site rm todo
```

`site point` on a private name only moves it to deploys encrypted for that name, and moving it back to one from before `--new-link` makes the old link work again. `site ls` prints private links with their keys, so treat its output as secret. `site rm` deletes a deploy or releases a name; a deploy a name points at is refused until the name moves. Remove deploys you made for a one-off task or for verification. Do not remove anything the request does not cover. A removed deploy may serve from cache for up to 5 minutes.

## Keys

`site key` prints the key. Never print, log or share it unless the user asks to move it to another machine, where `site key <key>` saves it. Do not delete the config file to force a new key: the old key's sites would become unmanageable. In CI, set `SITE_KEY`.

## Verify

Fetch the printed URL and a page or asset that matters, and check the status and content before reporting it works. For a named redeploy, fetch the named URL; it is never stale. If a deploy fails, check `site ls` before deploying again, since an earlier attempt may have landed even when the last one was refused; then fix the cause the error names. Report the URL, what you verified and any remaining blocker.
