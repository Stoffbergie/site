use serde::Serialize;

pub const PAGE_HEAD_BYTES: u64 = 65_536;
const MAX_TITLE: usize = 200;
const MAX_DESCRIPTION: usize = 300;

#[derive(Serialize)]
pub struct Preview {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Default)]
struct Found {
    title: Option<String>,
    og_title: Option<String>,
    description: Option<String>,
    og_description: Option<String>,
}

pub fn from_page(head: &[u8]) -> Option<Preview> {
    let page = String::from_utf8_lossy(head);
    let text = page.strip_prefix('\u{feff}').unwrap_or(&page);
    let lower = text.to_ascii_lowercase();
    let mut found = Found::default();
    let mut position = 0;
    while let Some(offset) = lower[position..].find('<') {
        let start = position + offset;
        if !lower[position..start]
            .chars()
            .all(|character| character.is_ascii_whitespace())
        {
            break;
        }
        let rest = &lower[start..];
        if rest.starts_with("<!--") {
            let Some(end) = rest.find("-->") else {
                break;
            };
            position = start + end + "-->".len();
            continue;
        }
        let Some(length) = tag_length(rest) else {
            break;
        };
        position = start + length + 1;
        if rest.starts_with("</head") {
            break;
        }
        if rest.starts_with("<!") || rest.starts_with("</") {
            continue;
        }
        let name: String = rest[1..]
            .chars()
            .take_while(|character| {
                !character.is_ascii_whitespace() && *character != '/' && *character != '>'
            })
            .collect();
        match name.as_str() {
            "meta" => read_meta(&text[start + "<meta".len()..start + length], &mut found),
            "title" | "script" | "style" | "noscript" | "template" => {
                let closing = format!("</{name}");
                let Some(end) = lower[position..].find(&closing) else {
                    break;
                };
                if name == "title" && found.title.is_none() {
                    found.title = Some(decode_entities(&text[position..position + end]));
                }
                position += end;
            }
            "" | "html" | "head" | "link" | "base" => {}
            _ => break,
        }
    }
    let title = clean(found.og_title, MAX_TITLE).or_else(|| clean(found.title, MAX_TITLE));
    let description = clean(found.og_description, MAX_DESCRIPTION)
        .or_else(|| clean(found.description, MAX_DESCRIPTION));
    if title.is_none() && description.is_none() {
        return None;
    }
    Some(Preview { title, description })
}

fn read_meta(tag: &str, found: &mut Found) {
    let attributes = attributes(tag);
    let key = attribute(&attributes, "property").or_else(|| attribute(&attributes, "name"));
    let Some(content) = attribute(&attributes, "content") else {
        return;
    };
    let slot = match key.map(|key| key.to_ascii_lowercase()).as_deref() {
        Some("og:title") => &mut found.og_title,
        Some("description") => &mut found.description,
        Some("og:description") => &mut found.og_description,
        _ => return,
    };
    if slot.is_none() && !content.trim().is_empty() {
        *slot = Some(content.to_string());
    }
}

fn tag_length(tag: &str) -> Option<usize> {
    let mut quote = None;
    let mut after_equals = false;
    for (offset, character) in tag.char_indices() {
        match (quote, character) {
            (Some(open), _) if character == open => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') if after_equals => quote = Some(character),
            (None, '>') => return Some(offset),
            _ => {}
        }
        if quote.is_none() && !character.is_whitespace() {
            after_equals = character == '=';
        }
    }
    None
}

fn attributes(tag: &str) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut characters = tag.chars().peekable();
    loop {
        while characters
            .next_if(|character| character.is_whitespace() || *character == '/')
            .is_some()
        {}
        let mut name = String::new();
        while let Some(character) =
            characters.next_if(|character| !character.is_whitespace() && *character != '=')
        {
            name.push(character.to_ascii_lowercase());
        }
        if name.is_empty() {
            return found;
        }
        while characters
            .next_if(|character| character.is_whitespace())
            .is_some()
        {}
        let mut value = String::new();
        if characters.next_if_eq(&'=').is_some() {
            while characters
                .next_if(|character| character.is_whitespace())
                .is_some()
            {}
            match characters.next_if(|character| *character == '"' || *character == '\'') {
                Some(quote) => {
                    for character in characters.by_ref() {
                        if character == quote {
                            break;
                        }
                        value.push(character);
                    }
                }
                None => {
                    while let Some(character) =
                        characters.next_if(|character| !character.is_whitespace())
                    {
                        value.push(character);
                    }
                }
            }
        }
        found.push((name, decode_entities(&value)));
    }
}

fn attribute<'a>(attributes: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attributes
        .iter()
        .find(|(found, _)| found == name)
        .map(|(_, value)| value.as_str())
}

fn decode_entities(text: &str) -> String {
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        decoded.push_str(&rest[..start]);
        rest = &rest[start..];
        let entity = rest[1..]
            .find(';')
            .filter(|end| *end <= 10)
            .and_then(|end| entity_character(&rest[1..=end]).map(|character| (character, end + 2)));
        match entity {
            Some((character, length)) => {
                decoded.push(character);
                rest = &rest[length..];
            }
            None => {
                decoded.push('&');
                rest = &rest[1..];
            }
        }
    }
    decoded.push_str(rest);
    decoded
}

fn entity_character(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
        return u32::from_str_radix(number, 16)
            .ok()
            .and_then(char::from_u32);
    }
    if let Some(number) = name.strip_prefix('#') {
        return number.parse().ok().and_then(char::from_u32);
    }
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => None,
    }
}

fn clean(text: Option<String>, limit: usize) -> Option<String> {
    let text = text?;
    let words: Vec<&str> = text.split_whitespace().collect();
    let joined: String = words
        .join(" ")
        .chars()
        .filter(|character| !character.is_control())
        .take(limit)
        .collect();
    if joined.is_empty() {
        return None;
    }
    Some(joined)
}
