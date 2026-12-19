use crate::error::{Error, Result};
use serde_json::{Value, json};

const AGENT_GUIDE_MD: &str = include_str!("../../frontend/public/agent-guide.md");
const AGENT_REFERENCE_MD: &str = include_str!("../../frontend/public/agent-reference.md");
const EXAMPLE_PATCH_MD: &str = include_str!("../../frontend/public/example.patch.md");
const EXAMPLE_PROJECT_MD: &str = include_str!("../../frontend/public/example.project.md");

pub fn read_guide(topic: Option<&str>) -> Result<Value> {
    let key = topic.unwrap_or("overview").trim().to_ascii_lowercase();
    let (resolved_topic, markdown) = match key.as_str() {
        "all" => ("all", AGENT_GUIDE_MD.to_owned()),
        "example_patch" => ("example_patch", EXAMPLE_PATCH_MD.to_owned()),
        "example_project" => ("example_project", EXAMPLE_PROJECT_MD.to_owned()),
        "overview" => (
            "overview",
            slice_sections(
                AGENT_GUIDE_MD,
                "## 1. Output contract",
                Some("## 4. Rack commands"),
            ),
        ),
        "kinds" => ("kinds", slice_h2(AGENT_GUIDE_MD, "## 2. Document kinds")),
        "voice" => ("voice", slice_h2(AGENT_GUIDE_MD, "## 3. The basic voice")),
        "rack" => ("rack", slice_h2(AGENT_GUIDE_MD, "## 4. Rack commands")),
        "signals" => ("signals", slice_h2(AGENT_GUIDE_MD, "## 5. Signal types")),
        "sources" => ("sources", slice_h2(AGENT_GUIDE_MD, "## 6. Sound sources")),
        "sequencers" => (
            "sequencers",
            slice_h2(AGENT_GUIDE_MD, "## 7. Rack sequencers"),
        ),
        "music" => ("music", slice_h2(AGENT_GUIDE_MD, "## 8. Music commands")),
        "kits" => ("kits", slice_h2(AGENT_GUIDE_MD, "## 9. Kits")),
        "errors" => (
            "errors",
            slice_sections(AGENT_GUIDE_MD, "## 10. Import errors", None),
        ),
        other => {
            return Err(Error::BadRequest(format!(
                "Unknown guide topic '{other}'. Valid topics: overview, kinds, voice, rack, signals, sources, sequencers, music, kits, errors, example_patch, example_project, all."
            )));
        }
    };
    Ok(json!({
        "topic": resolved_topic,
        "markdown": markdown,
    }))
}

pub fn read_module_reference(
    modules: &[String],
    family: Option<&str>,
    section: Option<&str>,
) -> Result<Value> {
    if !modules.is_empty() {
        return lookup_modules(modules);
    }
    if let Some(fam) = family.map(str::trim).filter(|s| !s.is_empty()) {
        return lookup_family(fam);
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
        "markdown": md,
    }))
}

fn lookup_modules(requested: &[String]) -> Result<Value> {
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
        "markdown": found.join("\n\n"),
        "missing": missing,
    }))
}

fn lookup_family(family: &str) -> Result<Value> {
    let needle = family.to_ascii_lowercase();
    for line in AGENT_REFERENCE_MD.lines() {
        if let Some(h2) = line.strip_prefix("## ")
            && h2.trim().eq_ignore_ascii_case(&needle)
        {
            let full_heading = format!("## {}", h2.trim());
            let md = slice_h2(AGENT_REFERENCE_MD, &full_heading);
            return Ok(json!({
                "family": h2.trim(),
                "markdown": md,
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
