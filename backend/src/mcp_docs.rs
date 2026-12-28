use crate::error::{Error, Result};
use serde_json::{Value, json};

const INTEGRATION_MD: &str = include_str!("../../INTEGRATION.md");
const AGENT_GUIDE_MD: &str = include_str!("../../frontend/public/agent-guide.md");
const AGENT_REFERENCE_MD: &str = include_str!("../../frontend/public/agent-reference.md");
const EXAMPLE_PATCH_MD: &str = include_str!("../../frontend/public/example.patch.md");
const EXAMPLE_PROJECT_MD: &str = include_str!("../../frontend/public/example.project.md");

struct DocResource {
    file: &'static str,
    title: &'static str,
    description: &'static str,
    content: &'static str,
}

const DOC_RESOURCES: &[DocResource] = &[
    DocResource {
        file: "agent-guide.md",
        title: "Voltaflora 1 authoring guide",
        description: "Plain-text authoring guide covering document kinds, rack commands, signals, sequencers, music, drums, kits, and import rules.",
        content: AGENT_GUIDE_MD,
    },
    DocResource {
        file: "agent-reference.md",
        title: "Voltaflora 1 module reference",
        description: "Complete reference of every Voltaflora module (sockets, controls, ranges, defaults, options), rate names, music names, and sample banks.",
        content: AGENT_REFERENCE_MD,
    },
    DocResource {
        file: "example.patch.md",
        title: "Voltaflora 1 example patch",
        description: "Complete, commented Voltaflora 1 patch document.",
        content: EXAMPLE_PATCH_MD,
    },
    DocResource {
        file: "example.project.md",
        title: "Voltaflora 1 example project",
        description: "Complete, commented Voltaflora 1 project document.",
        content: EXAMPLE_PROJECT_MD,
    },
    DocResource {
        file: "INTEGRATION.md",
        title: "Voltaflora browser integration guide",
        description: "Use the headless engine or embed a React rack. Includes Vite setup, live knob bindings, Seedbank loading and standalone HTML.",
        content: INTEGRATION_MD,
    },
];

pub fn doc_url(app_base_url: &str, file: &str) -> String {
    let base = app_base_url.trim_end_matches('/');
    format!("{base}/{file}")
}

fn rewrite_doc_links(md: &str, app_base_url: &str) -> String {
    let mut out = md.to_owned();
    for doc in DOC_RESOURCES {
        let relative = format!("]({})", doc.file);
        let absolute = format!("]({})", doc_url(app_base_url, doc.file));
        out = out.replace(&relative, &absolute);
    }
    out
}

pub fn list_resources(app_base_url: &str) -> Vec<Value> {
    DOC_RESOURCES
        .iter()
        .map(|doc| {
            json!({
                "uri": doc_url(app_base_url, doc.file),
                "name": doc.file,
                "title": doc.title,
                "description": doc.description,
                "mimeType": "text/markdown",
            })
        })
        .collect()
}

pub fn read_resource(uri: &str, app_base_url: &str) -> Option<Value> {
    let trimmed = uri.trim();
    for doc in DOC_RESOURCES {
        let expected = doc_url(app_base_url, doc.file);
        if trimmed == expected {
            return Some(json!({
                "contents": [{
                    "uri": expected,
                    "mimeType": "text/markdown",
                    "text": rewrite_doc_links(doc.content, app_base_url),
                }]
            }));
        }
    }
    None
}

pub fn read_guide(topic: Option<&str>, app_base_url: &str) -> Result<Value> {
    let key = topic.unwrap_or("overview").trim().to_ascii_lowercase();
    let (resolved_topic, source_file, markdown) = match key.as_str() {
        "integration" => ("integration", "INTEGRATION.md", INTEGRATION_MD.to_owned()),
        "all" => ("all", "agent-guide.md", AGENT_GUIDE_MD.to_owned()),
        "example_patch" => (
            "example_patch",
            "example.patch.md",
            EXAMPLE_PATCH_MD.to_owned(),
        ),
        "example_project" => (
            "example_project",
            "example.project.md",
            EXAMPLE_PROJECT_MD.to_owned(),
        ),
        "overview" => (
            "overview",
            "agent-guide.md",
            slice_sections(
                AGENT_GUIDE_MD,
                "## 1. Output contract",
                Some("## 4. Rack commands"),
            ),
        ),
        "kinds" => (
            "kinds",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 2. Document kinds"),
        ),
        "voice" => (
            "voice",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 3. The basic voice"),
        ),
        "rack" => (
            "rack",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 4. Rack commands"),
        ),
        "signals" => (
            "signals",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 5. Signal types"),
        ),
        "sources" => (
            "sources",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 6. Sound sources"),
        ),
        "sequencers" => (
            "sequencers",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 7. Rack sequencers"),
        ),
        "music" => (
            "music",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 8. Music commands"),
        ),
        "drums" => (
            "drums",
            "agent-guide.md",
            [
                slice_sections(AGENT_GUIDE_MD, "### Drums", Some("### Scratchpad")),
                slice_sections(
                    AGENT_GUIDE_MD,
                    "### Music that plays itself",
                    Some("## 8. "),
                ),
                slice_h2(AGENT_GUIDE_MD, "## 9. Kits"),
            ]
            .join("\n\n"),
        ),
        "kits" => (
            "kits",
            "agent-guide.md",
            slice_h2(AGENT_GUIDE_MD, "## 9. Kits"),
        ),
        "errors" => (
            "errors",
            "agent-guide.md",
            slice_sections(AGENT_GUIDE_MD, "## 10. Import errors", None),
        ),
        other => {
            return Err(Error::BadRequest(format!(
                "Unknown guide topic '{other}'. Valid topics: overview, kinds, voice, rack, signals, sources, sequencers, music, drums, kits, errors, example_patch, example_project, integration, all."
            )));
        }
    };
    Ok(json!({
        "topic": resolved_topic,
        "url": doc_url(app_base_url, source_file),
        "guideUrl": doc_url(app_base_url, "agent-guide.md"),
        "referenceUrl": doc_url(app_base_url, "agent-reference.md"),
        "markdown": rewrite_doc_links(&markdown, app_base_url),
    }))
}

pub fn read_module_reference(
    modules: &[String],
    family: Option<&str>,
    section: Option<&str>,
    app_base_url: &str,
) -> Result<Value> {
    if !modules.is_empty() {
        return lookup_modules(modules, app_base_url);
    }
    if let Some(fam) = family.map(str::trim).filter(|s| !s.is_empty()) {
        return lookup_family(fam, app_base_url);
    }
    let sec = section.unwrap_or("index").trim().to_ascii_lowercase();
    let heading = match sec.as_str() {
        "index" => "## Modules by purpose",
        "rates" => "## Rate names",
        "music" => "## Music names",
        "samples" => "## Sample banks",
        other => {
            return Err(Error::BadRequest(format!(
                "Unknown reference section '{other}'. Valid sections: index, rates, music, samples."
            )));
        }
    };
    let md = slice_h2(AGENT_REFERENCE_MD, heading);
    Ok(json!({
        "section": sec,
        "referenceUrl": doc_url(app_base_url, "agent-reference.md"),
        "guideUrl": doc_url(app_base_url, "agent-guide.md"),
        "markdown": rewrite_doc_links(&md, app_base_url),
    }))
}

fn lookup_modules(requested: &[String], app_base_url: &str) -> Result<Value> {
    let mut found = Vec::new();
    let mut missing = Vec::new();
    for raw in requested {
        let code = raw.trim().to_ascii_lowercase();
        if code.is_empty() {
            continue;
        }
        match slice_h3_module(AGENT_REFERENCE_MD, &code) {
            Some(entry) => found.push(entry),
            None => missing.push(code),
        }
    }
    if found.is_empty() && !missing.is_empty() {
        return Err(Error::NotFound(format!(
            "Unknown module code(s): {}. Call get_module_reference with section=\"index\" to list all module codes.",
            missing.join(", ")
        )));
    }
    Ok(json!({
        "referenceUrl": doc_url(app_base_url, "agent-reference.md"),
        "guideUrl": doc_url(app_base_url, "agent-guide.md"),
        "markdown": rewrite_doc_links(&found.join("\n\n"), app_base_url),
        "missing": missing,
    }))
}

fn lookup_family(family: &str, app_base_url: &str) -> Result<Value> {
    let needle = family.to_ascii_lowercase();
    for line in AGENT_REFERENCE_MD.lines() {
        if let Some(h2) = line.strip_prefix("## ")
            && h2.trim().eq_ignore_ascii_case(&needle)
        {
            let full_heading = format!("## {}", h2.trim());
            let md = slice_h2(AGENT_REFERENCE_MD, &full_heading);
            return Ok(json!({
                "family": h2.trim(),
                "referenceUrl": doc_url(app_base_url, "agent-reference.md"),
                "guideUrl": doc_url(app_base_url, "agent-guide.md"),
                "markdown": rewrite_doc_links(&md, app_base_url),
            }));
        }
    }
    Err(Error::NotFound(format!(
        "Unknown module family '{family}'. Call get_module_reference with section=\"index\" to see available families."
    )))
}

fn slice_sections(doc: &str, start_heading: &str, end_heading: Option<&str>) -> String {
    let Some(start) = doc.find(start_heading) else {
        return doc.to_owned();
    };
    let tail = &doc[start..];
    match end_heading.and_then(|end| tail.find(end)) {
        Some(end_idx) => tail[..end_idx].trim_end().to_owned(),
        None => tail.trim_end().to_owned(),
    }
}

fn slice_h2(doc: &str, heading: &str) -> String {
    let Some(start) = doc.find(heading) else {
        return String::new();
    };
    let after_heading = &doc[start + heading.len()..];
    let end = after_heading
        .find("\n## ")
        .map(|i| start + heading.len() + i)
        .unwrap_or(doc.len());
    doc[start..end].trim_end().to_owned()
}

fn slice_h3_module(doc: &str, code: &str) -> Option<String> {
    let prefix = format!("\n### {code} ");
    let start = doc.find(&prefix).map(|i| i + 1)?;
    let tail = &doc[start + 4..];
    let next_h3 = tail.find("\n### ");
    let next_h2 = tail.find("\n## ");
    let rel_end = match (next_h3, next_h2) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => tail.len(),
    };
    Some(doc[start..start + 4 + rel_end].trim_end().to_owned())
}
