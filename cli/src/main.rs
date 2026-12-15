use anyhow::Result;
use args::Command;
use crypto::LinkKey;
use serde::Serialize;

mod api;
mod args;
mod charset;
mod config;
mod crypto;
mod dotfiles;
mod output;
mod pack;
mod preview;
mod reuse;
mod rules;
mod types;

const PRIVATE_LINKS_NEED_WHOLE_KEY: &str = "Private links need the whole key, including the part after the dot; use the key that made them";
const REMOVE_CACHE_TTL_SECONDS: u64 = 300;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeployOutput {
    id: String,
    url: String,
    deploy_link: String,
    name: Option<String>,
    name_url: Option<String>,
    link: String,
    files: u64,
    size: u64,
    encrypted: bool,
    skipped: Vec<String>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PointOutput {
    name: String,
    id: String,
    url: String,
    link: String,
    encrypted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveOutput {
    target: String,
    action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_ttl_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListedNameOutput {
    name: String,
    url: String,
    link: String,
    id: Option<String>,
    encrypted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListedDeployOutput {
    id: String,
    url: String,
    link: String,
    created_at: String,
    size: u64,
    files: u64,
    encrypted: bool,
}

#[derive(Serialize)]
struct ListOutput {
    names: Vec<ListedNameOutput>,
    deploys: Vec<ListedDeployOutput>,
}

fn main() {
    if let Err(error) = run(args::parse()) {
        eprintln!("site: {error:#}");
        std::process::exit(1);
    }
}

fn run(command: Command) -> Result<()> {
    match command {
        Command::Ls { json } => list(json),
        Command::Point { name, id, json } => {
            let key = config::key()?;
            let pointed = api::point(&key.api, &name, &id)?;
            let mut link = pointed.url.clone();
            if pointed.encrypted {
                match key.secret() {
                    Ok(secret) => {
                        let link_key =
                            LinkKey::for_name(secret, &name, pointed.link_salt.as_deref())?;
                        link = private_link(&pointed.url, &link_key, pointed.preview)?;
                    }
                    Err(_) => output::note(PRIVATE_LINKS_NEED_WHOLE_KEY),
                }
            }
            if json {
                println!(
                    "{}",
                    serde_json::to_string(&PointOutput {
                        name,
                        id,
                        url: pointed.url,
                        link,
                        encrypted: pointed.encrypted,
                    })?
                );
            } else {
                println!("{link}");
            }
            Ok(())
        }
        Command::Rm { target, json } => {
            let key = config::key()?;
            if api::is_deploy_id(&target) {
                api::delete_deploy(&key.api, &target)?;
                reuse::forget_deploy(&target);
                if json {
                    println!(
                        "{}",
                        serde_json::to_string(&RemoveOutput {
                            target,
                            action: "deleted",
                            cache_ttl_seconds: Some(REMOVE_CACHE_TTL_SECONDS),
                            note: Some(
                                "Deleted from storage; cached edge copies expire within 5 minutes."
                            ),
                        })?
                    );
                } else {
                    output::note(&format!(
                        "Deleted {target} (cached copies clear within 5 minutes)"
                    ));
                }
            } else {
                api::release_name(&key.api, &target)?;
                if json {
                    println!(
                        "{}",
                        serde_json::to_string(&RemoveOutput {
                            target,
                            action: "released",
                            cache_ttl_seconds: None,
                            note: None,
                        })?
                    );
                } else {
                    output::note(&format!("Released {target}"));
                }
            }
            Ok(())
        }
        Command::Key { key: None } => {
            println!("{}", config::key()?.full());
            Ok(())
        }
        Command::Key { key: Some(key) } => config::replace(&key),
        Command::Deploy {
            paths,
            name,
            encrypt,
            spa,
            no_copy,
            new_link,
            json,
        } => deploy(paths, name, spa, no_copy, encrypt, new_link, json),
    }
}

fn deploy(
    paths: Vec<String>,
    name: Option<String>,
    spa: bool,
    no_copy: bool,
    encrypt: bool,
    new_link: bool,
    json: bool,
) -> Result<()> {
    let gathered = pack::sources(&paths)?;
    let sources = gathered.files;
    let skipped = gathered.skipped;
    let key = config::key()?;
    let link_key = match (encrypt, &name) {
        (false, _) => None,
        (true, Some(name)) => {
            let secret = key.secret()?;
            let link_salt = if new_link {
                Some(crypto::random_salt()?)
            } else {
                current_link_salt(&key.api, name)?
            };
            Some(LinkKey::for_name(secret, name, link_salt.as_deref())?)
        }
        (true, None) => Some(LinkKey::fresh(key.secret()?)?),
    };
    let server = api::base_url();
    let mut known = reuse::Known::new();
    if link_key.is_none() {
        known = reuse::known(&server, &key.api);
    }
    let pack = pack::Pack::build(&sources, spa, link_key.as_ref(), &known)?;
    let mut files = pack.files.clone();
    let reused = pack.reuses;
    let preview = pack.preview;
    let mut warnings = pack.warnings.clone();
    let mut outcome = api::deploy(&key.api, pack, name.as_deref(), new_link)?;
    if reused && matches!(outcome, api::Outcome::Stale) {
        reuse::forget_all(&server, &key.api);
        let fresh = pack::Pack::build(&sources, spa, None, &reuse::Known::new())?;
        files = fresh.files.clone();
        warnings = fresh.warnings.clone();
        outcome = api::deploy(&key.api, fresh, name.as_deref(), new_link)?;
    }
    let mut deployed = match outcome {
        api::Outcome::Deployed(deployed) => deployed,
        api::Outcome::Stale => anyhow::bail!("the server refused the request; try again"),
    };
    if link_key.is_none() {
        reuse::remember(&server, &key.api, &deployed.id, files);
    }
    let raw_url = deployed.url.clone();
    let raw_name_url = deployed.name_url.clone();
    if let Some(link_key) = &link_key {
        deployed.url = private_link(&deployed.url, link_key, preview)?;
        if let Some(name_url) = &deployed.name_url {
            deployed.name_url = Some(private_link(name_url, link_key, preview)?);
        }
    }
    let summary = format!(
        "{} {} · {}",
        deployed.files,
        if deployed.files == 1 { "file" } else { "files" },
        output::size(deployed.size)
    );
    let link = match &deployed.name_url {
        Some(name_url) => name_url.clone(),
        None => deployed.url.clone(),
    };
    if json {
        println!(
            "{}",
            serde_json::to_string(&DeployOutput {
                id: deployed.id,
                url: raw_url,
                deploy_link: deployed.url,
                name,
                name_url: raw_name_url,
                link: link.clone(),
                files: deployed.files,
                size: deployed.size,
                encrypted: link_key.is_some(),
                skipped,
                warnings,
            })?
        );
    } else {
        match &deployed.name_url {
            Some(_) => output::note(&format!("{} · {summary}", deployed.url)),
            None => output::note(&summary),
        }
        println!("{link}");
    }
    if !no_copy && !json && output::stdout_is_terminal() {
        match output::copy(&link) {
            Ok(()) => output::note("Copied to clipboard"),
            Err(_) => output::note("Clipboard unavailable; copy the link above"),
        }
    }
    Ok(())
}

fn current_link_salt(api_key: &str, name: &str) -> Result<Option<String>> {
    let listing = api::list(api_key)?;
    let current = listing
        .names
        .into_iter()
        .find(|entry| entry.name == name && entry.encrypted);
    Ok(current.and_then(|entry| entry.link_salt))
}

fn private_link(url: &str, link_key: &LinkKey, preview: bool) -> Result<String> {
    let mut path = String::from("/");
    if preview {
        path = link_key.preview_path()?;
    }
    Ok(format!("{url}{path}#{}", link_key.fragment()))
}

fn name_link(name: &api::NameEntry, secret: Option<&str>) -> Result<String> {
    if name.encrypted
        && let Some(secret) = secret
    {
        let link_key = LinkKey::for_name(secret, &name.name, name.link_salt.as_deref())?;
        return private_link(&name.url, &link_key, name.preview);
    }
    Ok(name.url.clone())
}

fn deploy_link(deploy: &api::DeployEntry, secret: Option<&str>) -> Result<String> {
    if let Some(hint) = &deploy.encrypted
        && let Some(secret) = secret
    {
        let link_key = match (&hint.name, &hint.link_salt) {
            (Some(name), link_salt) => LinkKey::for_name(secret, name, link_salt.as_deref())?,
            (None, Some(link_salt)) => LinkKey::for_salt(secret, link_salt)?,
            (None, None) => {
                anyhow::bail!("the server listed {} without its link details", deploy.url)
            }
        };
        return private_link(&deploy.url, &link_key, hint.preview);
    }
    Ok(deploy.url.clone())
}

fn list(json: bool) -> Result<()> {
    let key = config::key()?;
    let listing = api::list(&key.api)?;
    let secret = key.secret().ok();
    let lists_private_sites = listing.names.iter().any(|name| name.encrypted)
        || listing
            .deploys
            .iter()
            .any(|deploy| deploy.encrypted.is_some());
    if secret.is_none() && lists_private_sites {
        output::note(PRIVATE_LINKS_NEED_WHOLE_KEY);
    }
    if json {
        let mut names = Vec::with_capacity(listing.names.len());
        for name in &listing.names {
            names.push(ListedNameOutput {
                name: name.name.clone(),
                url: name.url.clone(),
                link: name_link(name, secret)?,
                id: name.id.clone(),
                encrypted: name.encrypted,
            });
        }
        let mut deploys = Vec::with_capacity(listing.deploys.len());
        for deploy in &listing.deploys {
            deploys.push(ListedDeployOutput {
                id: deploy.id.clone(),
                url: deploy.url.clone(),
                link: deploy_link(deploy, secret)?,
                created_at: deploy.created_at.clone(),
                size: deploy.size,
                files: deploy.files,
                encrypted: deploy.encrypted.is_some(),
            });
        }
        println!("{}", serde_json::to_string(&ListOutput { names, deploys })?);
        return Ok(());
    }
    if listing.names.is_empty() && listing.deploys.is_empty() {
        output::note("No deploys yet. Deploy a folder with: site <folder>");
        return Ok(());
    }
    if !listing.names.is_empty() {
        println!("{}", output::dim("NAMES"));
        for name in &listing.names {
            let target = name.id.as_deref().unwrap_or("-");
            let link = name_link(name, secret)?;
            let details = if name.encrypted {
                format!("→ {target}  encrypted")
            } else {
                format!("→ {target}")
            };
            println!("{link:<40} {}", output::dim(&details));
        }
    }
    if !listing.deploys.is_empty() {
        if !listing.names.is_empty() {
            println!();
        }
        println!("{}", output::dim("DEPLOYS"));
        for deploy in &listing.deploys {
            let files = if deploy.files == 1 { "file" } else { "files" };
            let mut details = format!(
                "{:>8}  {:>9}  {} {files}",
                output::age(&deploy.created_at),
                output::size(deploy.size),
                deploy.files
            );
            let link = deploy_link(deploy, secret)?;
            if deploy.encrypted.is_some() {
                details.push_str("  encrypted");
            }
            println!("{link:<40} {}", output::dim(&details));
        }
    }
    Ok(())
}
