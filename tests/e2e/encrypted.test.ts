import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "vite-plus/test";
import { apiKeyOf, deploy, folder, hostOf, idUrl, keyOf, newHome, runCli, uniqueName, upload, visit } from "../helpers/site";

const linkShape = /^https:\/\/([a-z0-9-]+)\.site\.localhost\/#[A-Za-z0-9_-]{43}$/;

test("an encrypted deploy stores and serves no file names, types or contents", async () => {
  const secret = "the-launch-date-is-friday";
  const photo = randomBytes(4000);
  const root = folder({ "index.html": `<h1>${secret}</h1>`.repeat(50), "secret-plans.txt": secret, "photo.png": photo });
  const { url, run } = await deploy(["--no-copy", "-e", root]);
  assert.match(url, linkShape);
  assert.match(run.stderr, /3 files/);
  const host = hostOf(url);

  const meta = await visit(host, "/__site/meta");
  assert.equal(meta.status, 200);
  assert.equal(meta.headers["cache-control"], "no-cache, no-transform");
  const { id, encrypted, entries } = JSON.parse(meta.text) as { id: string; encrypted: Record<string, string>; entries: number[] };
  assert.equal(`https://${id}.site.localhost`, host);
  assert.deepEqual(Object.keys(encrypted).sort(), ["contentSalt", "linkSalt"]);
  assert.equal(entries.length, 4);

  const stored = [meta.body];
  for (const [number, length] of entries.entries()) {
    const entry = await visit(host, `/__site/entries/${number}`);
    assert.equal(entry.status, 200);
    assert.equal(entry.headers["content-type"], "application/octet-stream");
    assert.equal(entry.headers["cache-control"], "public, max-age=31536000, immutable, no-transform");
    assert.equal(entry.body.byteLength, length);
    stored.push(entry.body);
  }
  const everything = Buffer.concat(stored);
  for (const needle of [secret, "index.html", "secret-plans", "photo.png", "text/html", "image/png", "<h1>"]) {
    assert.equal(everything.includes(needle), false, `${needle} is not stored in the clear`);
  }
  assert.equal(everything.includes(photo.subarray(1000, 1032)), false, "the photo is not stored in the clear");

  const range = await visit(host, "/__site/entries/3", { headers: { range: "bytes=0-9" } });
  assert.equal(range.status, 206);
  assert.equal(range.body.byteLength, 10);
});

test("every path without the key gets the same private bootstrap page", async () => {
  const { url } = await deploy(["--no-copy", "-e", folder({ "index.html": "<h1>Hidden</h1>", "about.html": "about" })]);
  const host = hostOf(url);
  for (const path of ["/", "/about", "/index.html", "/nowhere/at/all"]) {
    const page = await visit(host, path, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200);
    assert.equal(page.headers["cache-control"], "no-cache, no-transform");
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    assert.match(page.text, /This site is private/);
    assert.match(page.text, /<script src="\/__site\/boot\.js"><\/script>/);
    assert.doesNotMatch(page.text, /Hidden|about/);
  }

  const worker = await visit(host, "/__site/sw.js");
  assert.equal(worker.headers["content-type"], "text/javascript; charset=utf-8");
  assert.equal(worker.headers["service-worker-allowed"], "/");
  assert.equal((await visit(host, "/__site/entries/9")).status, 404);
});

test("a link preview of a private site shows its name and icon and nothing from inside it", async () => {
  const name = uniqueName("preview");
  const { url } = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "<title>Quarterly numbers</title><h1>Hidden</h1>" })]);
  const host = hostOf(url);
  const page = await visit(host, "/");
  assert.match(page.text, new RegExp(`<title>${name}</title>`));
  assert.match(page.text, new RegExp(`<meta property="og:title" content="${name}">`));
  assert.match(page.text, /<meta property="og:description" content="A private site\. Only the full link, with its key after #, opens it\.">/);
  assert.match(page.text, new RegExp(`<meta property="og:image" content="http://${name}\\.site\\.localhost/apple-touch-icon\\.png">`));
  assert.match(page.text, /<meta name="twitter:card" content="summary">/);
  assert.doesNotMatch(page.text, /Quarterly|Hidden|og:url|canonical/);

  const icon = await visit(host, "/apple-touch-icon.png");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers["content-type"], "image/png");

  const { url: unnamed } = await deploy(["--no-copy", "-e", folder({ "index.html": "<h1>Hidden</h1>" })]);
  assert.match((await visit(hostOf(unnamed), "/")).text, /<meta property="og:title" content="Private site">/);
});

test("a private link carries a preview key in its path that shows the page's own title, sealed at rest", async () => {
  const home = newHome();
  const name = uniqueName("sealed");
  const page = `<!doctype html><head><meta name="keywords" content="How the <body> element works"><title>Fallback</title><meta property="og:title" content="Q3 &amp; &quot;plans&quot; <draft>"><meta name="description" content="For the team only"></head><h1>Hidden body</h1><script>const fake = '<meta property="og:description" content="Body script">';</script>`;
  const { url, run } = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": page })], { home });
  const shape = new RegExp(`^https://${name}\\.site\\.localhost/([A-Za-z0-9_-]{16})#[A-Za-z0-9_-]{43}$`);
  const token = shape.exec(url)?.[1] as string;
  assert.ok(token, url);
  assert.match(run.stderr, new RegExp(`^https://[a-z0-9]{8}\\.site\\.localhost/${token}#`, "m"));
  const origin = new URL(url).origin;

  const previewed = await visit(origin, `/${token}`);
  assert.match(previewed.text, /<meta property="og:title" content="Q3 &amp; &quot;plans&quot; &lt;draft&gt;">/);
  assert.match(previewed.text, /<meta property="og:description" content="For the team only">/);
  assert.equal(previewed.headers["cache-control"], "private, no-store, no-transform");
  assert.doesNotMatch(previewed.text, /Hidden body|Fallback|Body script/);

  for (const path of ["/", `/${token.slice(0, 15)}${token.endsWith("A") ? "B" : "A"}`, "/about"]) {
    const bare = (await visit(origin, path)).text;
    assert.match(bare, new RegExp(`<meta property="og:title" content="${name}">`), path);
    assert.doesNotMatch(bare, /Q3|For the team/, path);
  }
  const meta = await visit(origin, "/__site/meta");
  assert.doesNotMatch(meta.text, /preview|Q3|For the team/);

  const listed = (await runCli(["ls"], { home })).stdout;
  assert.ok(listed.includes(url), listed);
  const id = /https:\/\/([a-z0-9]{8})\./.exec(run.stderr)?.[1] as string;
  assert.ok(listed.includes(`${idUrl(id)}/${token}#`), listed);
  const emptyOg = await deploy(
    [
      "--no-copy",
      "-e",
      folder({ "index.html": `<meta property="og:title" content=" "><title>Plain title</title><h1>Body</h1><script>const fake = '<meta name="description" content="Script text">';</script>` })
    ],
    { home }
  );
  const emptyOgToken = /\/([A-Za-z0-9_-]{16})#/.exec(emptyOg.url)?.[1] as string;
  assert.match((await visit(new URL(emptyOg.url).origin, `/${emptyOgToken}`)).text, /<meta property="og:title" content="Plain title">\n<meta property="og:description" content="A private site\./);
  for (const body of [
    '<meta-panel name="description" content="Panel text"></meta-panel>',
    '<meta_panel name="description" content="Panel text">',
    'Loose words <meta name="description" content="Panel text">',
    '\u00a0<meta name="description" content="Panel text">'
  ]) {
    const loose = await deploy(["--no-copy", "-e", folder({ "index.html": `\ufeff<title>Loose</title>${body}` })], { home });
    const looseToken = /\/([A-Za-z0-9_-]{16})#/.exec(loose.url)?.[1] as string;
    const loosePage = (await visit(new URL(loose.url).origin, `/${looseToken}`)).text;
    assert.match(loosePage, /<meta property="og:title" content="Loose">/);
    assert.doesNotMatch(loosePage, /Panel text/);
  }
  const untitled = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "<h1>No title</h1>" })], { home });
  assert.equal(untitled.url, url.replace(`/${token}#`, "/#"));
  const pointed = await runCli(["point", name, id], { home });
  assert.equal(pointed.stdout.trim(), url);
});

test("a named encrypted link is the same after every redeploy and on a second machine", async () => {
  const laptop = newHome();
  const name = uniqueName("private");
  const first = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "one" })], { home: laptop });
  assert.match(first.url, new RegExp(`^https://${name}\\.site\\.localhost/#[A-Za-z0-9_-]{43}$`));
  const fragment = first.url.split("#")[1];
  assert.match(first.run.stderr, new RegExp(`^https://[a-z0-9]{8}\\.site\\.localhost/#${fragment} · 1 file`, "m"));

  const second = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "two" })], { home: laptop });
  assert.equal(second.url, first.url);

  const desktop = newHome();
  await runCli(["key", await keyOf(laptop)], { home: desktop });
  const third = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "three" })], { home: desktop });
  assert.equal(third.url, first.url);

  const unnamed = await deploy(["--no-copy", "-e", folder({ "index.html": "x" })], { home: laptop });
  const again = await deploy(["--no-copy", "-e", folder({ "index.html": "x" })], { home: laptop });
  assert.notEqual(unnamed.url.split("#")[1], again.url.split("#")[1], "unnamed deploys get their own keys");
});

test("--new-link replaces the link of a named private site, later deploys keep it, and point brings an earlier link back", async () => {
  const laptop = newHome();
  const name = uniqueName("relinked");
  const first = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "one" })], { home: laptop });
  const firstId = /https:\/\/([a-z0-9]{8})\./.exec(first.run.stderr)?.[1] as string;

  const replaced = await deploy(["--no-copy", "-e", "-n", name, "--new-link", folder({ "index.html": "two" })], { home: laptop });
  assert.match(replaced.url, new RegExp(`^https://${name}\\.site\\.localhost/#[A-Za-z0-9_-]{43}$`));
  assert.notEqual(replaced.url, first.url);
  const replacedId = /https:\/\/([a-z0-9]{8})\./.exec(replaced.run.stderr)?.[1] as string;
  const meta = JSON.parse((await visit(hostOf(replaced.url), "/__site/meta")).text) as { encrypted: Record<string, string> };
  assert.deepEqual(Object.keys(meta.encrypted), ["name", "linkSalt", "contentSalt"]);

  const kept = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "three" })], { home: laptop });
  assert.equal(kept.url, replaced.url);
  const desktop = newHome();
  await runCli(["key", await keyOf(laptop)], { home: desktop });
  const elsewhere = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "four" })], { home: desktop });
  assert.equal(elsewhere.url, replaced.url);

  const listed = await runCli(["ls"], { home: laptop });
  assert.equal(listed.code, 0, listed.stderr);
  const lines = listed.stdout.split("\n");
  assert.ok(
    lines.some((line) => line.startsWith(`${replaced.url} `) && line.endsWith("encrypted")),
    listed.stdout
  );
  assert.ok(
    lines.some((line) => line.startsWith(`${idUrl(replacedId)}/#${replaced.url.split("#")[1]} `)),
    listed.stdout
  );
  assert.ok(
    lines.some((line) => line.startsWith(`${idUrl(firstId)}/#${first.url.split("#")[1]} `)),
    listed.stdout
  );
  assert.equal(listed.stdout.includes(first.url), false, "the name is never listed with its old link");

  const packFor = (hint: Record<string, string>) => {
    const index = Buffer.from(
      JSON.stringify({
        encrypted: { ...hint, contentSalt: "A".repeat(22) },
        files: [
          { offset: 0, length: 20 },
          { offset: 20, length: 20 }
        ]
      })
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(index.byteLength);
    return Buffer.concat([Buffer.from("SITEPACK1\n"), length, index, randomBytes(40)]);
  };
  const authorization = `Bearer ${await apiKeyOf(laptop)}`;
  const refused = await upload(`/?name=${name}`, packFor({ name }), { authorization }, "POST");
  assert.equal(refused.status, 409);
  assert.equal(refused.text, `The link for ${name} was replaced with --new-link; update the site CLI and deploy again to keep the new link.\n`);
  const stale = await upload(`/?name=${name}`, packFor({ name, linkSalt: "B".repeat(22) }), { authorization }, "POST");
  assert.equal(stale.status, 409);
  assert.equal(stale.text, `The link for ${name} changed while this deploy was uploading; deploy again to use the current link.\n`);
  const after = await runCli(["ls"], { home: laptop });
  assert.equal(after.stdout.split("\n").filter((line) => line.includes("encrypted")).length, lines.filter((line) => line.includes("encrypted")).length, "the refused deploy is not kept");

  const back = await runCli(["point", name, firstId], { home: laptop });
  assert.equal(back.code, 0, back.stderr);
  assert.equal(back.stdout, `${first.url}\n`);
  const forward = await runCli(["point", name, replacedId], { home: laptop });
  assert.equal(forward.code, 0, forward.stderr);
  assert.equal(forward.stdout, `${replaced.url}\n`);
});

test("a name holding an encrypted site refuses a public deploy, and a public name can become encrypted", async () => {
  const home = newHome();
  const name = uniqueName("locked");
  const { url } = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "private" })], { home });

  const refused = await runCli(["--no-copy", "-n", name, folder({ "index.html": "public" })], { home });
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr, `site: ${name} holds an encrypted site; deploy with -e to keep it private, or release it with site rm ${name} first\n`);
  assert.match((await visit(hostOf(url), "/")).text, /This site is private/);

  const opened = uniqueName("opened");
  await deploy(["--no-copy", "-n", opened, folder({ "index.html": "public first" })], { home });
  const encrypted = await deploy(["--no-copy", "-e", "-n", opened, folder({ "index.html": "private now" })], { home });
  assert.match(encrypted.url, linkShape);
  assert.match((await visit(hostOf(encrypted.url), "/")).text, /This site is private/);
});

test("point moves a name only onto deploys encrypted for that name", async () => {
  const home = newHome();
  const name = uniqueName("pointed");
  const first = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "first" })], { home });
  const firstId = /https:\/\/([a-z0-9]{8})\./.exec(first.run.stderr)?.[1] as string;
  await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "second" })], { home });

  const back = await runCli(["point", name, firstId], { home });
  assert.equal(back.code, 0, back.stderr);
  assert.equal(back.stdout, `${first.url}\n`);

  const unnamed = await deploy(["--no-copy", "-e", folder({ "index.html": "own link" })], { home });
  const unnamedId = new URL(unnamed.url).hostname.split(".")[0];
  const foreign = await runCli(["point", name, unnamedId], { home });
  assert.equal(foreign.code, 1);
  assert.equal(foreign.stderr, `site: ${unnamedId} was encrypted for its own link, so the link for ${name} could not open it; deploy again with site -e -n ${name}\n`);

  const plain = await deploy(["--no-copy", folder({ "index.html": "public" })], { home });
  const publicId = new URL(plain.url).hostname.split(".")[0];
  const exposed = await runCli(["point", name, publicId], { home });
  assert.equal(exposed.code, 1);
  assert.match(exposed.stderr, new RegExp(`site: ${name} holds an encrypted site`));

  const other = uniqueName("other");
  const otherName = await deploy(["--no-copy", "-e", "-n", other, folder({ "index.html": "other" })], { home });
  const otherId = /https:\/\/([a-z0-9]{8})\./.exec(otherName.run.stderr)?.[1] as string;
  const crossed = await runCli(["point", name, otherId], { home });
  assert.equal(crossed.code, 1);
  assert.match(crossed.stderr, /was encrypted for its own link/);
});

test("site ls marks encrypted names and deploys and prints their full links", async () => {
  const home = newHome();
  const name = uniqueName("listed");
  const named = await deploy(["--no-copy", "-e", "-n", name, folder({ "index.html": "named" })], { home });
  const namedId = /https:\/\/([a-z0-9]{8})\./.exec(named.run.stderr)?.[1] as string;
  const unnamed = await deploy(["--no-copy", "-e", folder({ "index.html": "unnamed" })], { home });
  const plain = await deploy(["--no-copy", folder({ "index.html": "plain" })], { home });

  const listed = await runCli(["ls"], { home });
  assert.equal(listed.code, 0, listed.stderr);
  const lines = listed.stdout.split("\n");
  const line = (start: string) => lines.find((candidate) => candidate.startsWith(start)) ?? "";
  assert.match(line(named.url), new RegExp(`→ ${namedId}  encrypted$`));
  assert.match(line(`${idUrl(namedId)}/#${named.url.split("#")[1]}`), /encrypted$/);
  assert.match(line(unnamed.url), /1 file  encrypted$/);
  assert.match(line(plain.url), /1 file$/);
});

test("the server refuses encrypted packs that carry anything but offsets and lengths", async () => {
  const salt = "A".repeat(22);
  const pack = (index: unknown, data: Buffer) => {
    const json = Buffer.from(JSON.stringify(index));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.byteLength);
    return Buffer.concat([Buffer.from("SITEPACK1\n"), length, json, data]);
  };
  const leaky = {
    encrypted: { linkSalt: salt, contentSalt: salt },
    files: [
      { offset: 0, length: 20 },
      { offset: 20, length: 20, path: "index.html" }
    ]
  };
  const leakyReply = await upload("/", pack(leaky, randomBytes(40)), {}, "POST");
  assert.equal(leakyReply.status, 400);
  assert.match(leakyReply.text, /must have only an offset and a length/);

  const misaligned = {
    encrypted: { linkSalt: salt, contentSalt: salt },
    files: [
      { offset: 0, length: 20 },
      { offset: 21, length: 19 }
    ]
  };
  assert.equal((await upload("/", pack(misaligned, randomBytes(40)), {}, "POST")).status, 400);

  const short = {
    encrypted: { linkSalt: salt, contentSalt: salt },
    files: [
      { offset: 0, length: 20 },
      { offset: 20, length: 30 }
    ]
  };
  assert.equal((await upload("/", pack(short, randomBytes(40)), {}, "POST")).status, 400);
});

test("the part of the key that makes private links is never sent to the server", async () => {
  const home = newHome();
  const key = await keyOf(home);
  const [apiPart, privatePart] = key.split(".");
  const seen: string[] = [];
  const recorder = createServer((request, response) => {
    seen.push(`${request.url} ${JSON.stringify(request.headers)}`);
    request.resume();
    request.on("end", () => response.writeHead(400).end("stop here\n"));
  });
  await new Promise<void>((resolve) => recorder.listen(0, "127.0.0.1", resolve));
  const recorderUrl = `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`;
  try {
    const root = folder({ "index.html": "x" });
    await runCli(["--no-copy", "-e", "-n", uniqueName("quiet"), root], { home, env: { SITE_URL: recorderUrl } });
    await runCli(["ls"], { home, env: { SITE_URL: recorderUrl } });
  } finally {
    await new Promise((resolve) => recorder.close(resolve));
  }
  assert.equal(seen.length, 2);
  for (const request of seen) {
    assert.ok(request.includes(`Bearer ${apiPart}"`), "the login part authenticates");
    assert.ok(!request.includes(privatePart), "the private part stays on the machine");
  }
});

test("the CLI never follows a redirect, so a request is never sent twice or somewhere else", async () => {
  const elsewhere: string[] = [];
  const target = createServer((request, response) => {
    elsewhere.push(`${request.method} ${request.url}`);
    request.resume();
    request.on("end", () => response.writeHead(200).end("released\n"));
  });
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
  const redirecting: string[] = [];
  const redirector = createServer((request, response) => {
    redirecting.push(`${request.method} ${request.url}`);
    request.resume();
    request.on("end", () => response.writeHead(303, { Location: `${targetUrl}/names/moved` }).end());
  });
  await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", resolve));
  const redirectorUrl = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;
  try {
    const removed = await runCli(["rm", "some-name"], { env: { SITE_URL: redirectorUrl } });
    assert.equal(removed.code, 1);
    const pointed = await runCli(["point", "some-name", "abcd1234"], { env: { SITE_URL: redirectorUrl } });
    assert.equal(pointed.code, 1);
  } finally {
    await new Promise((resolve) => target.close(resolve));
    await new Promise((resolve) => redirector.close(resolve));
  }
  assert.deepEqual(redirecting, ["DELETE /names/some-name", "PUT /names/some-name"]);
  assert.deepEqual(elsewhere, []);
});
