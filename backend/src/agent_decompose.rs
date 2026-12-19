use crate::agent_parser::{PadSection, ParsedDocument, RackSection, parse_and_validate_agent_text};
use crate::agent_text::{
    InspectedBundle, encode_base64url, gzip_text, inspect_and_validate_bundle, role_index,
};
use crate::error::Result;
use crate::models::{ComponentBundle, ComponentRecord, ComponentRef};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

pub struct BuiltAgentBundle {
    pub parsed: ParsedDocument,
    pub bundle: ComponentBundle,
    pub inspected: InspectedBundle,
}

#[derive(Default)]
struct BundleBuilder {
    seen: HashSet<String>,
    components: Vec<ComponentRecord>,
}

impl BundleBuilder {
    fn add_component(
        &mut self,
        kind: &str,
        text: &str,
        mut refs: Vec<ComponentRef>,
    ) -> Result<String> {
        let sha256 = hex::encode(Sha256::digest(text.as_bytes()));
        if self.seen.insert(sha256.clone()) {
            refs.sort_by_key(|r| (role_index(&r.role), r.slot));
            refs.dedup_by(|a, b| a.role == b.role && a.slot == b.slot);
            let gz = gzip_text(text)?;
            self.components.push(ComponentRecord {
                sha256: sha256.clone(),
                kind: kind.to_owned(),
                own_bytes_b64: encode_base64url(&gz),
                raw_size: text.len(),
                refs,
            });
        }
        Ok(sha256)
    }
}

pub fn build_bundle_from_agent_text(raw: &str) -> Result<BuiltAgentBundle> {
    let parsed = parse_and_validate_agent_text(raw)?;
    let mut builder = BundleBuilder::default();
    let refs = match parsed.kind.as_str() {
        "project" => decompose_project(&mut builder, &parsed)?,
        "kit" => decompose_kit(
            &mut builder,
            &parsed.sections.kit_pads,
            parsed.sections.kit_bus.as_ref(),
        )?,
        "sketch" => decompose_sketch(
            &mut builder,
            &parsed.sections.sketch_lines,
            parsed.sections.bars,
            &parsed.sections.meter,
        )?,
        _ => Vec::new(),
    };
    let root_sha256 = builder.add_component(&parsed.kind, &parsed.normalized_text, refs)?;
    let bundle = ComponentBundle {
        version: 2,
        root_sha256,
        name: parsed.name.clone(),
        components: builder.components,
    };
    let inspected = inspect_and_validate_bundle(&bundle)?;
    Ok(BuiltAgentBundle {
        parsed,
        bundle,
        inspected,
    })
}

fn format_header(kind: &str, name: &str) -> String {
    let quoted = serde_json::to_string(name).unwrap_or_else(|_| "\"Component\"".to_owned());
    format!("Voltaflora {kind} 1 {quoted}")
}

fn join_doc(header: String, lines: &[String]) -> String {
    let mut out = String::new();
    out.push_str(&header);
    out.push('\n');
    for line in lines {
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn decompose_project(
    builder: &mut BundleBuilder,
    parsed: &ParsedDocument,
) -> Result<Vec<ComponentRef>> {
    let mut refs = Vec::new();
    if let Some(main_patch) = &parsed.sections.main_patch {
        let pure_lines = strip_session_lines(main_patch);
        let text = join_doc(format_header("patch", &main_patch.name), &pure_lines);
        let sha = builder.add_component("patch", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "inst_a".into(),
            slot: 0,
            child_sha256: sha,
        });
        decompose_project_sends(builder, main_patch, &mut refs)?;
    }
    if let Some(alt) = &parsed.sections.alt_patch {
        let text = join_doc(format_header("patch", &alt.name), &alt.lines);
        let sha = builder.add_component("patch", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "inst_b".into(),
            slot: 0,
            child_sha256: sha,
        });
    }
    decompose_extra_instruments(builder, &parsed.sections.extra_instruments, &mut refs)?;
    decompose_project_kit(builder, parsed, &mut refs)?;
    decompose_project_sketch(builder, parsed, &mut refs)?;
    Ok(refs)
}

fn decompose_extra_instruments(
    builder: &mut BundleBuilder,
    extras: &[(u8, RackSection)],
    refs: &mut Vec<ComponentRef>,
) -> Result<()> {
    for (num, rack) in extras {
        let (role, slot) = if *num >= 12 {
            ("inst_b", *num - 11)
        } else {
            ("inst_a", *num - 1)
        };
        let text = join_doc(format_header("patch", &rack.name), &rack.lines);
        let sha = builder.add_component("patch", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: role.into(),
            slot,
            child_sha256: sha,
        });
    }
    Ok(())
}

fn decompose_project_sends(
    builder: &mut BundleBuilder,
    main_patch: &RackSection,
    refs: &mut Vec<ComponentRef>,
) -> Result<()> {
    for (slot, bus) in [(0u8, 'A'), (1u8, 'B'), (2u8, 'C')] {
        let Some(names) = main_patch.send_modules.get(&bus) else {
            continue;
        };
        if names.is_empty() {
            continue;
        }
        let fx_lines = extract_send_fx_lines(&main_patch.lines, bus, names);
        if fx_lines.is_empty() {
            continue;
        }
        let text = join_doc(format_header("fx", &format!("Send {bus}")), &fx_lines);
        let sha = builder.add_component("fx", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "send_fx".into(),
            slot,
            child_sha256: sha,
        });
    }
    Ok(())
}

fn decompose_project_kit(
    builder: &mut BundleBuilder,
    parsed: &ParsedDocument,
    refs: &mut Vec<ComponentRef>,
) -> Result<()> {
    let Some(bus) = &parsed.sections.kit_bus else {
        return Ok(());
    };
    let kit_name = parsed.sections.kit_name.as_deref().unwrap_or("Kit");
    let kit_refs = decompose_kit(builder, &parsed.sections.kit_pads, Some(bus))?;
    let kit_text = assemble_kit_text(kit_name, &parsed.sections.kit_pads, bus);
    let kit_sha = builder.add_component("kit", &kit_text, kit_refs)?;
    refs.push(ComponentRef {
        role: "kit".into(),
        slot: 0,
        child_sha256: kit_sha,
    });
    Ok(())
}

fn decompose_project_sketch(
    builder: &mut BundleBuilder,
    parsed: &ParsedDocument,
    refs: &mut Vec<ComponentRef>,
) -> Result<()> {
    let sketch_name = parsed.sections.sketch_name.as_deref().unwrap_or("Sequence");
    let sketch_refs = decompose_sketch(
        builder,
        &parsed.sections.sketch_lines,
        parsed.sections.bars,
        &parsed.sections.meter,
    )?;
    let sketch_text = join_doc(
        format_header("sketch", sketch_name),
        &parsed.sections.sketch_lines,
    );
    let sketch_sha = builder.add_component("sketch", &sketch_text, sketch_refs)?;
    refs.push(ComponentRef {
        role: "sketch".into(),
        slot: 0,
        child_sha256: sketch_sha,
    });
    Ok(())
}

fn decompose_kit(
    builder: &mut BundleBuilder,
    pads: &[PadSection],
    bus: Option<&RackSection>,
) -> Result<Vec<ComponentRef>> {
    let mut refs = Vec::new();
    for pad in pads {
        if !is_multi_module_synth_pad(&pad.rack.user_module_slugs) {
            continue;
        }
        let text = join_doc(format_header("patch", &pad.name), &pad.rack.lines);
        let sha = builder.add_component("patch", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "kit_pad".into(),
            slot: pad.slot,
            child_sha256: sha,
        });
    }
    if let Some(bus_rack) = bus
        && !bus_rack.user_module_slugs.is_empty()
    {
        let fx_lines = rewrite_kit_bus_as_fx(&bus_rack.lines);
        let text = join_doc(format_header("fx", &bus_rack.name), &fx_lines);
        let sha = builder.add_component("fx", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "kit_bus".into(),
            slot: 0,
            child_sha256: sha,
        });
    }
    Ok(refs)
}

fn is_multi_module_synth_pad(slugs: &[String]) -> bool {
    slugs.len() > 1 || (slugs.len() == 1 && slugs[0] != "sampler")
}

fn assemble_kit_text(kit_name: &str, pads: &[PadSection], bus: &RackSection) -> String {
    let mut out = format_header("kit", kit_name);
    out.push('\n');
    for pad in pads {
        out.push_str(&format!("\nPad {} {}\n", pad.slot + 1, pad.header_json));
        for line in &pad.rack.lines {
            out.push_str(line);
            out.push('\n');
        }
    }
    let quoted_bus = serde_json::to_string(&bus.name).unwrap_or_else(|_| "\"Kit Bus\"".to_owned());
    out.push_str(&format!("\nKit bus {quoted_bus}\n"));
    for line in &bus.lines {
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn decompose_sketch(
    builder: &mut BundleBuilder,
    lines: &[String],
    bars: u8,
    meter: &str,
) -> Result<Vec<ComponentRef>> {
    let (tracks, drum_lines, has_hits) = partition_sketch_lines(lines);
    let mut refs = Vec::new();
    for (slot, track_lines) in tracks {
        let has_content = track_lines.iter().any(|l| {
            l.starts_with("Play ")
                || l.starts_with("Instrument order ")
                || l.starts_with("Pattern ")
        });
        if !has_content {
            continue;
        }
        let mut full = vec![format!("Bars {bars}"), format!("Meter {meter}")];
        full.extend(track_lines);
        let text = join_doc(
            format_header("notes", &format!("Track {}", slot + 1)),
            &full,
        );
        let sha = builder.add_component("notes", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "notes_track".into(),
            slot,
            child_sha256: sha,
        });
    }
    if has_hits {
        let mut full = vec![format!("Bars {bars}"), format!("Meter {meter}")];
        full.extend(drum_lines);
        let text = join_doc(format_header("drums", "Drums"), &full);
        let sha = builder.add_component("drums", &text, Vec::new())?;
        refs.push(ComponentRef {
            role: "drums_track".into(),
            slot: 0,
            child_sha256: sha,
        });
    }
    Ok(refs)
}

fn partition_sketch_lines(lines: &[String]) -> (BTreeMap<u8, Vec<String>>, Vec<String>, bool) {
    let mut tracks: BTreeMap<u8, Vec<String>> = BTreeMap::new();
    let mut drums = Vec::new();
    let mut has_hits = false;
    let mut cur_track: u8 = 0;
    let mut in_scratch = false;

    for line in lines {
        if is_scratch_header(line) {
            in_scratch = true;
            continue;
        }
        if let Some(slot) = parse_instrument_notes_slot(line) {
            cur_track = slot;
            in_scratch = false;
            continue;
        }
        if is_drum_line(line) {
            if line.starts_with("Hit ") || line.starts_with("Hits ") {
                has_hits = true;
            }
            drums.push(line.clone());
            continue;
        }
        if !in_scratch && is_melody_line(line) {
            tracks.entry(cur_track).or_default().push(line.clone());
        }
    }
    (tracks, drums, has_hits)
}

fn is_scratch_header(line: &str) -> bool {
    line.eq_ignore_ascii_case("Scratchpad")
        || line.eq_ignore_ascii_case("Stored loop")
        || line.starts_with("Stored loop ")
}

fn parse_instrument_notes_slot(line: &str) -> Option<u8> {
    let rest = line.strip_prefix("Instrument ")?;
    let trimmed = rest.trim().strip_suffix(" notes").unwrap_or(rest.trim());
    let num: u8 = trimmed.trim().parse().ok()?;
    (2..=4).contains(&num).then_some(num - 1)
}

fn is_drum_line(line: &str) -> bool {
    line.starts_with("Drums ")
        || line.starts_with("Pad ")
        || line.starts_with("Drum order ")
        || line.starts_with("Beat ")
        || line.starts_with("Hits ")
        || line.starts_with("Hit ")
}

fn is_melody_line(line: &str) -> bool {
    line.starts_with("Notes ")
        || line.starts_with("Playback ")
        || line.starts_with("Phrase ")
        || line.starts_with("Offset ")
        || line.starts_with("Repeats ")
        || line.starts_with("Instrument order ")
        || line.starts_with("Pattern ")
        || line.starts_with("Play ")
}

fn strip_session_lines(rack: &RackSection) -> Vec<String> {
    let send_names: HashSet<&str> = rack
        .send_modules
        .values()
        .flatten()
        .map(String::as_str)
        .collect();
    rack.lines
        .iter()
        .filter(|line| !is_session_only_line(line, &send_names))
        .cloned()
        .collect()
}

fn is_session_only_line(line: &str, send_names: &HashSet<&str>) -> bool {
    if line.starts_with("Send ") || line.starts_with("Channel ") {
        return true;
    }
    if line.starts_with("Add ")
        && (line.ends_with(" in A") || line.ends_with(" in B") || line.ends_with(" in C"))
    {
        return true;
    }
    line_mentions_any(line, send_names)
        || line.contains("strips.")
        || line.contains("summer.")
        || line.contains("Ain.")
        || line.contains("Aout.")
        || line.contains("Bin.")
        || line.contains("Bout.")
        || line.contains("Cin.")
        || line.contains("Cout.")
}

fn line_mentions_any(line: &str, names: &HashSet<&str>) -> bool {
    names.iter().any(|name| {
        let prefix = format!("{name}.");
        line.split_whitespace().any(|tok| tok.starts_with(&prefix))
    })
}

fn extract_send_fx_lines(lines: &[String], bus: char, names: &[String]) -> Vec<String> {
    let name_set: HashSet<&str> = names.iter().map(String::as_str).collect();
    let in_prefix = format!("{bus}in.");
    let out_prefix = format!("{bus}out.");
    let in_suffix = format!(" in {bus}");
    let mut out = Vec::new();
    for line in lines {
        if line.starts_with("Add ") && line.ends_with(&in_suffix) {
            out.push(line[..line.len() - in_suffix.len()].to_owned());
        } else if line_mentions_any(line, &name_set) {
            let rewritten = line
                .replace(&in_prefix, "fxin.")
                .replace(&out_prefix, "fxout.");
            out.push(rewritten);
        }
    }
    out
}

fn rewrite_kit_bus_as_fx(lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .filter(|l| {
            !l.starts_with("Voices ") && !l.starts_with("Unison ") && !l.starts_with("Voice ")
        })
        .map(|l| {
            let s = l.replace("kit.Pair", "fxin.Stereo");
            if let Some(prefix) = s.strip_suffix(" to instrument") {
                format!("{prefix} to fxout.In")
            } else {
                s
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_text::gunzip_bounded;

    const EXAMPLE_PATCH_MD: &str = include_str!("../../frontend/public/example.patch.md");
    const EXAMPLE_PROJECT_MD: &str = include_str!("../../frontend/public/example.project.md");
    const MIG_003: &str = include_str!("../../db/migrations/003_gzip_agent_text.sql");

    fn extract_fenced(md: &str) -> &str {
        let open = md.find("```").expect("fence open");
        let start = md[open..].find('\n').expect("newline") + open + 1;
        let end = md[start..].find("\n```").expect("fence close") + start;
        &md[start..end]
    }

    #[test]
    fn parses_and_decomposes_example_patch_and_project() {
        let patch_text = extract_fenced(EXAMPLE_PATCH_MD);
        let built_patch = build_bundle_from_agent_text(patch_text).expect("example patch valid");
        assert_eq!(built_patch.parsed.kind, "patch");
        assert_eq!(built_patch.parsed.name, "Copper Rain");
        assert_eq!(built_patch.bundle.components.len(), 1);

        let proj_text = extract_fenced(EXAMPLE_PROJECT_MD);
        let built_proj = build_bundle_from_agent_text(proj_text).expect("example project valid");
        assert_eq!(built_proj.parsed.kind, "project");
        assert_eq!(built_proj.parsed.name, "Steps at dusk");
        let root = built_proj
            .bundle
            .components
            .iter()
            .find(|c| c.sha256 == built_proj.bundle.root_sha256)
            .expect("root");
        let roles: Vec<&str> = root.refs.iter().map(|r| r.role.as_str()).collect();
        assert!(roles.contains(&"inst_a"), "roles={roles:?}");
        assert!(roles.contains(&"sketch"), "roles={roles:?}");
    }

    #[test]
    fn parses_every_official_preset_in_migration_003() {
        let mut count = 0usize;
        for line in MIG_003.lines() {
            let Some(pos) = line.find("'\\x1f8b") else {
                continue;
            };
            let rest = &line[pos + 3..];
            let end = rest.find("'::bytea").expect("closing bytea");
            let gz_bytes = hex::decode(&rest[..end]).expect("hex decode");
            let text = gunzip_bounded(&gz_bytes).expect("gunzip");
            let res = build_bundle_from_agent_text(&text);
            assert!(
                res.is_ok(),
                "failed parsing official preset #{count}: {:?}\nfirst 3 lines:\n{}",
                res.err(),
                text.lines().take(5).collect::<Vec<_>>().join("\n")
            );
            count += 1;
        }
        assert!(
            count >= 40,
            "expected >= 40 official components, got {count}"
        );
    }

    #[test]
    fn rejects_invalid_module_socket_and_control_range() {
        let bad_mod = "Voltaflora patch 1 \"Bad\"\nAdd bogusmod\n";
        assert!(build_bundle_from_agent_text(bad_mod).is_err());

        let bad_wire = "Voltaflora patch 1 \"Bad\"\nAdd osc\nAdd vca\nConnect osc.Nope to vca.In\n";
        assert!(build_bundle_from_agent_text(bad_wire).is_err());

        let bad_range = "Voltaflora patch 1 \"Bad\"\nAdd osc\nSet osc.Tune to 999 st\n";
        assert!(build_bundle_from_agent_text(bad_range).is_err());

        let bad_type = "Voltaflora patch 1 \"Bad\"\nAdd osc\nConnect note.Gate to osc.Pitch\n";
        assert!(build_bundle_from_agent_text(bad_type).is_err());
    }
}
