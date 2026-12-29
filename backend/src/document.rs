//! A document is stored as plain text. A project is stored as its own session
//! lines plus one document for each instrument, send effect, sequence and kit.
//! This module takes a project apart, puts it back together, and extracts the
//! parts that can be loaded on their own.

use crate::agent_parser::{parse_literal, strip_ci_prefix};
use crate::rig_parser::is_rig_header;
use std::collections::{BTreeMap, HashMap, HashSet};

const BUSES: [char; 3] = ['A', 'B', 'C'];

/// A piece of a document that is a complete document in its own right.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    /// Readable address inside the whole document, such as `send-a`.
    pub part: String,
    pub kind: &'static str,
    pub name: String,
    pub body: String,
    pub depth: i32,
}

/// A project taken apart. `body` holds the session lines and a `Part` line
/// where each part belongs.
#[derive(Debug, Clone)]
pub struct SplitProject {
    pub body: String,
    pub parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Section {
    part: String,
    name: String,
    lines: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Sections {
    directives: Vec<String>,
    sections: Vec<Section>,
    rig: Vec<String>,
}

pub fn quoted(name: &str) -> String {
    serde_json::Value::from(name).to_string()
}

pub fn compose_text(kind: &str, name: &str, body: &str) -> String {
    format!("Voltaflora {kind} 1 {}\n{body}", quoted(name))
}

/// Everything after the header line. Comments above the header are kept.
pub fn body_of(text: &str) -> String {
    let mut found = false;
    let mut out = String::new();
    for line in text.lines() {
        let clean = line.trim();
        if !found && !clean.is_empty() && !clean.starts_with('#') {
            found = true;
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn join_lines(lines: &[String]) -> String {
    lines.iter().fold(String::new(), |mut out, line| {
        out.push_str(line);
        out.push('\n');
        out
    })
}

fn is_plain(line: &str) -> bool {
    line.is_empty() || line.starts_with('#')
}

/// Commands of a body without blank lines and comments.
pub fn commands(body: &str) -> impl Iterator<Item = &str> {
    body.lines().map(str::trim).filter(|line| !is_plain(line))
}

fn trim_blank(lines: &[String]) -> Vec<String> {
    let start = lines.iter().position(|l| !l.is_empty()).unwrap_or(0);
    let end = lines
        .iter()
        .rposition(|l| !l.is_empty())
        .map_or(0, |i| i + 1);
    lines.get(start..end).unwrap_or_default().to_vec()
}

fn numbered_section(line: &str, prefix: &str) -> Option<(u8, String)> {
    let (num, name) = strip_ci_prefix(line, prefix)?.split_once(' ')?;
    let num: u8 = num.parse().ok().filter(|n| (2..=4).contains(n))?;
    if strip_ci_prefix(name.trim(), "bank ").is_some() {
        return None;
    }
    Some((num, parse_literal(name).ok()?))
}

fn project_section(line: &str) -> Option<(String, String)> {
    if let Some(name) = strip_ci_prefix(line, "Patch ") {
        return Some(("instrument-1".into(), parse_literal(name).ok()?));
    }
    if let Some(name) = strip_ci_prefix(line, "Alternate patch ") {
        return Some(("instrument-1-b".into(), parse_literal(name).ok()?));
    }
    if let Some(name) = strip_ci_prefix(line, "Sketch ") {
        return Some(("sketch".into(), parse_literal(name).ok()?));
    }
    if let Some((num, name)) = numbered_section(line, "Instrument ") {
        return Some((format!("instrument-{num}"), name));
    }
    let (num, name) = numbered_section(line, "Alternate instrument ")?;
    Some((format!("instrument-{num}-b"), name))
}

fn is_directive(line: &str) -> bool {
    ["Master volume ", "Active bank "]
        .iter()
        .any(|p| strip_ci_prefix(line, p).is_some())
}

fn is_setup_directive(line: &str) -> bool {
    strip_ci_prefix(line, "Instruments ").is_some()
        || strip_ci_prefix(line, "Instrument ")
            .and_then(|rest| rest.split_once(' '))
            .is_some_and(|(_, tail)| strip_ci_prefix(tail.trim(), "bank ").is_some())
}

/// The part and name of the section a line starts, given the section it is in.
fn section_start(line: &str, open: Option<&str>) -> Option<(String, String)> {
    match open {
        Some("kit") => None,
        _ if is_plain(line) => None,
        Some("sketch") => {
            let name = parse_literal(strip_ci_prefix(line, "Kit ")?).ok()?;
            Some(("kit".to_owned(), name))
        }
        _ => project_section(line),
    }
}

fn push_section_line(out: &mut Sections, line: &str) {
    let open = out.sections.last().map(|s| s.part.as_str());
    let in_music = matches!(open, Some("sketch"));
    let in_kit = matches!(open, Some("kit"));
    if let Some((part, name)) = section_start(line, open) {
        out.sections.push(Section {
            part,
            name,
            lines: Vec::new(),
        });
    } else if !in_kit && (is_directive(line) || (!in_music && is_setup_directive(line))) {
        out.directives.push(line.to_owned());
    } else if let Some(section) = out.sections.last_mut() {
        section.lines.push(line.to_owned());
    } else if !line.is_empty() {
        out.directives.push(line.to_owned());
    }
}

fn read_sections(body: &str) -> Sections {
    let mut out = Sections::default();
    let mut in_rig = false;
    for raw in body.lines() {
        let line = raw.trim();
        let open = out.sections.last().map(|s| s.part.as_str());
        if !in_rig && matches!(open, Some("sketch" | "kit")) && is_rig_header(line) {
            in_rig = true;
        }
        if in_rig {
            out.rig.push(line.to_owned());
        } else {
            push_section_line(&mut out, line);
        }
    }
    for section in &mut out.sections {
        section.lines = trim_blank(&section.lines);
    }
    out.rig = trim_blank(&out.rig);
    out
}

/// Module names used as `name.Socket` in a command.
fn references(line: &str) -> Vec<&str> {
    let own_target_only = ["Set ", "Configure ", "Automate "]
        .iter()
        .any(|p| strip_ci_prefix(line, p).is_some());
    if ["Label ", "Voice ", "Add "]
        .iter()
        .any(|p| strip_ci_prefix(line, p).is_some())
    {
        return Vec::new();
    }
    let mut found = Vec::new();
    scan_references(line, |start, end| found.push(&line[start..end]));
    if own_target_only {
        found.truncate(1);
    }
    found
}

fn scan_references(line: &str, mut visit: impl FnMut(usize, usize)) {
    let bytes = line.as_bytes();
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
    let mut i = 0;
    while i < bytes.len() {
        if !is_word(bytes[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && is_word(bytes[i]) {
            i += 1;
        }
        let followed =
            bytes.get(i) == Some(&b'.') && bytes.get(i + 1).is_some_and(u8::is_ascii_alphabetic);
        if followed && bytes[start].is_ascii_alphabetic() {
            visit(start, i);
        }
    }
}

pub(crate) fn rename_references(line: &str, rename: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(line.len());
    let mut last = 0;
    scan_references(line, |start, end| {
        if let Some(name) = rename(&line[start..end]) {
            out.push_str(&line[last..start]);
            out.push_str(&name);
            last = end;
        }
    });
    out.push_str(&line[last..]);
    out
}

pub(crate) fn added_module(line: &str) -> Option<(&str, &str, Option<char>)> {
    let words: Vec<&str> = strip_ci_prefix(line, "Add ")?.split_whitespace().collect();
    let slug = *words.first()?;
    let after = |key: &str| {
        words
            .iter()
            .position(|w| w.eq_ignore_ascii_case(key))
            .and_then(|i| words.get(i + 1).copied())
    };
    let bus = after("in").and_then(|b| b.chars().next());
    Some((slug, after("as").unwrap_or(slug), bus))
}

/// The module types of a rack in the order they were added.
pub fn module_slugs(body: &str) -> Vec<String> {
    commands(body)
        .filter_map(added_module)
        .map(|(slug, _, _)| slug.to_ascii_lowercase())
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Owner {
    Instrument,
    Mixer,
    Send(char),
}

/// The main patch section holds the first instrument, the session mixer and
/// the send effects. A line belongs to a part only when everything it names does.
struct MainSection {
    instrument: Vec<String>,
    mixer: Vec<String>,
    sends: BTreeMap<char, Vec<String>>,
}

struct MainModules {
    own: HashSet<String>,
    sends: BTreeMap<char, HashSet<String>>,
}

impl MainModules {
    fn read(lines: &[String]) -> Self {
        let mut out = Self {
            own: HashSet::new(),
            sends: BTreeMap::new(),
        };
        for (_, name, bus) in lines.iter().filter_map(|l| added_module(l)) {
            match bus {
                Some(bus) => out.sends.entry(bus).or_default().insert(name.to_owned()),
                None => out.own.insert(name.to_owned()),
            };
        }
        out
    }

    fn send_of(&self, name: &str) -> Option<char> {
        BUSES.into_iter().find(|bus| {
            self.sends
                .get(bus)
                .is_some_and(|names| names.contains(name))
        })
    }

    fn port_of(name: &str) -> Option<char> {
        BUSES
            .into_iter()
            .find(|bus| name == format!("{bus}in") || name == format!("{bus}out"))
    }

    fn owner(&self, line: &str) -> Owner {
        if let Some((_, _, bus)) = added_module(line) {
            return bus.map_or(Owner::Instrument, Owner::Send);
        }
        if line.starts_with("Send ")
            || strip_ci_prefix(line, "Channel ").is_some()
            || line.eq_ignore_ascii_case("Clear connections")
        {
            return Owner::Mixer;
        }
        let names = references(line);
        let modules: HashSet<char> = names.iter().filter_map(|n| self.send_of(n)).collect();
        let ports: HashSet<char> = names.iter().filter_map(|n| Self::port_of(n)).collect();
        let mixer = names.iter().any(|n| matches!(*n, "strips" | "summer"));
        if !mixer && modules.is_empty() && ports.is_empty() {
            return Owner::Instrument;
        }
        let outside = names.iter().any(|n| self.own.contains(*n))
            || line.split_whitespace().any(|w| w == "instrument");
        match modules.iter().next() {
            Some(bus) if !mixer && !outside && modules.union(&ports).count() == 1 => {
                Owner::Send(*bus)
            }
            _ => Owner::Mixer,
        }
    }
}

fn send_line_to_effect(line: &str, bus: char) -> String {
    let (input, output, suffix) = (
        format!("{bus}in"),
        format!("{bus}out"),
        format!(" in {bus}"),
    );
    if added_module(line).is_some() {
        return line.strip_suffix(&suffix).unwrap_or(line).to_owned();
    }
    rename_references(line, |name| {
        if name == input {
            Some("fxin".into())
        } else {
            (name == output).then(|| "fxout".into())
        }
    })
}

fn effect_line_to_send(line: &str, bus: char) -> String {
    if added_module(line).is_some() {
        return format!("{line} in {bus}");
    }
    rename_references(line, |name| match name {
        "fxin" => Some(format!("{bus}in")),
        "fxout" => Some(format!("{bus}out")),
        _ => None,
    })
}

fn split_main(lines: &[String]) -> MainSection {
    let modules = MainModules::read(lines);
    let mut out = MainSection {
        instrument: Vec::new(),
        mixer: Vec::new(),
        sends: BTreeMap::new(),
    };
    let mut comments: Vec<String> = Vec::new();
    for line in lines.iter().filter(|l| !l.is_empty()) {
        if line.starts_with('#') {
            comments.push(line.clone());
            continue;
        }
        let (target, line) = match modules.owner(line) {
            Owner::Instrument => (&mut out.instrument, line.clone()),
            Owner::Mixer => (&mut out.mixer, line.clone()),
            Owner::Send(bus) => (
                out.sends.entry(bus).or_default(),
                send_line_to_effect(line, bus),
            ),
        };
        target.append(&mut comments);
        target.push(line);
    }
    out.instrument.append(&mut comments);
    out.instrument = in_reading_order(out.instrument);
    for lines in out.sends.values_mut() {
        *lines = in_reading_order(std::mem::take(lines));
    }
    out
}

/// Settings, then modules, then cables, then modulation. Commands that depend
/// on earlier ones stay in a valid order when several parts are merged.
fn reading_rank(line: &str) -> u8 {
    const RANKS: [(&str, u8); 9] = [
        ("Add ", 1),
        ("Set ", 1),
        ("Configure ", 1),
        ("Connect ", 3),
        ("Map ", 4),
        ("Automate ", 5),
        ("Generate ", 6),
        ("Rack ", 7),
        ("Group ", 8),
    ];
    if line.eq_ignore_ascii_case("Clear connections") {
        return 2;
    }
    RANKS
        .iter()
        .find(|(prefix, _)| strip_ci_prefix(line, prefix).is_some())
        .map_or(0, |(_, rank)| *rank)
}

fn in_reading_order(lines: Vec<String>) -> Vec<String> {
    let mut groups: Vec<(u8, Vec<String>)> = Vec::new();
    let mut open: Vec<String> = Vec::new();
    for line in lines.into_iter().filter(|l| !l.is_empty()) {
        let comment = line.starts_with('#');
        let rank = reading_rank(&line);
        open.push(line);
        if !comment {
            groups.push((rank, std::mem::take(&mut open)));
        }
    }
    groups.sort_by_key(|(rank, _)| *rank);
    let mut out = Vec::new();
    let mut spaced = false;
    for (rank, group) in groups {
        if rank >= 2 && !spaced {
            spaced = true;
            out.push(String::new());
        }
        out.extend(group);
    }
    out.append(&mut open);
    out
}

fn kind_of_section(part: &str) -> &'static str {
    match part {
        "sketch" => "sketch",
        "kit" => "kit",
        _ if part.starts_with("send-") => "fx",
        _ => "patch",
    }
}

fn part_of_section(section: &Section, lines: &[String]) -> Part {
    Part {
        part: section.part.clone(),
        kind: kind_of_section(&section.part),
        name: section.name.clone(),
        body: join_lines(lines),
        depth: 1,
    }
}

fn send_part(bus: char, lines: &[String]) -> Part {
    Part {
        part: format!("send-{}", bus.to_ascii_lowercase()),
        kind: "fx",
        name: format!("Send {bus}"),
        body: join_lines(lines),
        depth: 1,
    }
}

/// Takes a project apart, or returns `None` when the text could not be put
/// back together line for line. The caller then stores it whole.
pub fn split_project(body: &str) -> Option<SplitProject> {
    let read = read_sections(body);
    let mut lines = read.directives.clone();
    let mut parts = Vec::new();
    for section in &read.sections {
        lines.push(format!("Part {}", section.part));
        if section.part != "instrument-1" {
            parts.push(part_of_section(section, &section.lines));
            continue;
        }
        let main = split_main(&section.lines);
        parts.push(part_of_section(section, &main.instrument));
        lines.extend(main.mixer);
        for (bus, effect) in &main.sends {
            let part = send_part(*bus, effect);
            lines.push(format!("Part {}", part.part));
            parts.push(part);
        }
    }
    if !read.rig.is_empty() {
        lines.push(String::new());
        lines.extend(read.rig);
    }
    let split = SplitProject {
        body: join_lines(&lines),
        parts,
    };
    let rebuilt = join_project(&split.body, &split.parts);
    (sorted_sections(&rebuilt) == sorted_sections(body)).then_some(split)
}

fn sorted_sections(body: &str) -> Sections {
    let mut read = read_sections(body);
    for section in &mut read.sections {
        section.lines.retain(|l| !l.is_empty());
        if section.part == "instrument-1" {
            section.lines.sort();
        }
    }
    read.rig.retain(|l| !l.is_empty());
    read
}

fn section_header(part: &str, name: &str) -> String {
    let name = quoted(name);
    match part {
        "instrument-1" => format!("Patch {name}"),
        "instrument-1-b" => format!("Alternate patch {name}"),
        "sketch" => format!("Sketch {name}"),
        "kit" => format!("Kit {name}"),
        _ => {
            let num = part.trim_start_matches("instrument-");
            match num.strip_suffix("-b") {
                Some(num) => format!("Alternate instrument {num} {name}"),
                None => format!("Instrument {num} {name}"),
            }
        }
    }
}

/// Puts a stored project back together from its session lines and parts.
pub fn join_project(body: &str, parts: &[Part]) -> String {
    let by_name: HashMap<&str, &Part> = parts.iter().map(|p| (p.part.as_str(), p)).collect();
    let mut out: Vec<String> = Vec::new();
    let mut main: Option<(Vec<String>, Vec<String>)> = None;
    let close = |out: &mut Vec<String>, main: &mut Option<(Vec<String>, Vec<String>)>| {
        if let Some((mut mixer, rest)) = main.take() {
            mixer.extend(rest);
            out.extend(in_reading_order(mixer));
        }
    };
    for line in body.lines() {
        let Some(part) = line.strip_prefix("Part ").and_then(|p| by_name.get(p)) else {
            match &mut main {
                Some((mixer, _)) => mixer.push(line.to_owned()),
                None => out.push(line.to_owned()),
            }
            continue;
        };
        let lines = part.body.lines().map(str::to_owned);
        if let (Some(bus), Some((_, rest))) = (part.part.strip_prefix("send-"), &mut main) {
            let bus = bus.chars().next().unwrap_or('a').to_ascii_uppercase();
            rest.extend(lines.map(|l| {
                if is_plain(&l) {
                    l
                } else {
                    effect_line_to_send(&l, bus)
                }
            }));
            continue;
        }
        close(&mut out, &mut main);
        out.push(String::new());
        out.push(section_header(&part.part, &part.name));
        if part.part == "instrument-1" {
            main = Some((Vec::new(), lines.collect()));
        } else {
            out.extend(lines);
        }
    }
    close(&mut out, &mut main);
    join_lines(&out)
}

/// The commands that make the sound, for telling whether two documents are the
/// same thing. A patch counts as its instrument: the mixer, sends, display label
/// and lock settings saved around it do not make it a different patch.
pub fn sound_of(kind: &str, body: &str) -> Vec<String> {
    let lines: Vec<String> = commands(body).map(str::to_owned).collect();
    let lines = if kind == "patch" {
        split_main(&lines).instrument
    } else {
        lines
    };
    let aside = [
        "From ",
        "Label ",
        "Rack locks ",
        "Rack lockInit ",
        "Rack level ",
        "Rack send ",
    ];
    lines
        .into_iter()
        .filter(|l| !l.is_empty() && !starts_with_any(l, &aside))
        .collect()
}

/// Every part of a document that can be previewed or loaded on its own.
pub fn loadable_parts(kind: &str, body: &str) -> Vec<Part> {
    match kind {
        "project" => project_parts(body),
        "kit" => kit_parts(body, 1),
        "sketch" => sketch_parts(body, 1),
        _ => Vec::new(),
    }
}

fn project_parts(body: &str) -> Vec<Part> {
    let mut out = Vec::new();
    let mut sends = Vec::new();
    for section in &read_sections(body).sections {
        if section.part == "instrument-1" {
            let main = split_main(&section.lines);
            out.push(part_of_section(section, &main.instrument));
            sends.extend(main.sends.iter().map(|(bus, l)| send_part(*bus, l)));
            continue;
        }
        if section.part == "sketch" {
            out.append(&mut sends);
        }
        let part = part_of_section(section, &section.lines);
        let inner = match part.kind {
            "sketch" => sketch_parts(&part.body, 2),
            "kit" => kit_parts(&part.body, 2),
            _ => Vec::new(),
        };
        out.push(part);
        out.extend(inner);
    }
    out.append(&mut sends);
    out
}

fn kit_parts(body: &str, depth: i32) -> Vec<Part> {
    let mut racks: Vec<Part> = Vec::new();
    for line in commands(body) {
        if let Some((num, json)) = strip_ci_prefix(line, "Pad ").and_then(|r| r.split_once(' ')) {
            let header: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
            racks.push(Part {
                part: format!("pad-{num}"),
                kind: "patch",
                name: header["name"].as_str().unwrap_or("Pad").to_owned(),
                body: String::new(),
                depth,
            });
        } else if let Some(name) = strip_ci_prefix(line, "Kit bus ") {
            racks.push(Part {
                part: "kit-bus".into(),
                kind: "fx",
                name: parse_literal(name).unwrap_or_else(|_| "Kit bus".into()),
                body: String::new(),
                depth,
            });
        } else if let Some(rack) = racks.last_mut() {
            let line = if rack.kind == "fx" {
                bus_line_to_effect(line)
            } else {
                Some(line.to_owned())
            };
            if let Some(line) = line {
                rack.body.push_str(&line);
                rack.body.push('\n');
            }
        }
    }
    racks.retain(|rack| {
        let modules = module_slugs(&rack.body);
        // A pad that only plays a sample is part of the kit, not a sound of its own.
        !modules.is_empty() && (rack.kind == "fx" || modules != ["sampler"])
    });
    for rack in &mut racks {
        let lines = rack.body.lines().map(str::to_owned).collect();
        rack.body = join_lines(&in_reading_order(lines));
    }
    racks
}

fn bus_line_to_effect(line: &str) -> Option<String> {
    let setting = ["Voices ", "Unison ", "Voice "]
        .iter()
        .any(|p| strip_ci_prefix(line, p).is_some());
    let mixer = references(line)
        .iter()
        .any(|n| matches!(*n, "strips" | "summer"));
    if setting || mixer || line.eq_ignore_ascii_case("Clear connections") {
        return None;
    }
    let line = line
        .replace("kit.Pair", "fxin.Stereo")
        .replace("kit.Mono", "fxin.Mono");
    Some(match line.strip_suffix(" to instrument") {
        Some(start) => format!("{start} to fxout.In"),
        None => line,
    })
}

fn sketch_parts(body: &str, depth: i32) -> Vec<Part> {
    let value_of = |prefix: &str, fallback: &str| {
        let found = commands(body).find_map(|l| strip_ci_prefix(l, prefix));
        format!("{prefix}{}", found.map_or(fallback, str::trim))
    };
    let time = [value_of("Bars ", "1"), value_of("Meter ", "4/4")];
    let mut tracks: BTreeMap<u8, Vec<String>> = BTreeMap::new();
    let mut drums = Vec::new();
    let mut track = 0;
    let mut in_scratch = false;
    for line in commands(body) {
        if is_scratch_header(line) {
            in_scratch = true;
        } else if let Some(slot) = notes_header(line) {
            track = slot;
            in_scratch = false;
        } else if starts_with_any(line, &DRUM_COMMANDS) {
            drums.push(line.to_owned());
        } else if !in_scratch && starts_with_any(line, &MELODY_COMMANDS) {
            tracks.entry(track).or_default().push(line.to_owned());
        }
    }
    let with_time = |lines: Vec<String>| {
        let all: Vec<String> = time.iter().cloned().chain(lines).collect();
        join_lines(&all)
    };
    let mut out: Vec<Part> = tracks
        .into_iter()
        .filter(|(_, lines)| {
            lines
                .iter()
                .any(|l| starts_with_any(l, &["Play ", "Instrument order ", "Pattern "]))
        })
        .map(|(slot, lines)| Part {
            part: format!("notes-{}", slot + 1),
            kind: "notes",
            name: format!("Track {}", slot + 1),
            body: with_time(lines),
            depth,
        })
        .collect();
    if drums.iter().any(|l| starts_with_any(l, &["Hit ", "Hits "])) {
        out.push(Part {
            part: "drums".into(),
            kind: "drums",
            name: "Drums".into(),
            body: with_time(drums),
            depth,
        });
    }
    out
}

const DRUM_COMMANDS: [&str; 6] = ["Drums ", "Pad ", "Drum order ", "Beat ", "Hits ", "Hit "];
const MELODY_COMMANDS: [&str; 9] = [
    "Notes ",
    "Key ",
    "Playback ",
    "Phrase ",
    "Offset ",
    "Repeats ",
    "Instrument order ",
    "Pattern ",
    "Play ",
];

fn starts_with_any(line: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|p| line.starts_with(p))
}

fn is_scratch_header(line: &str) -> bool {
    line.eq_ignore_ascii_case("Scratchpad")
        || line.eq_ignore_ascii_case("Stored loop")
        || line.starts_with("Stored loop ")
}

fn notes_header(line: &str) -> Option<u8> {
    let rest = line.strip_prefix("Instrument ")?.trim();
    let num: u8 = rest
        .strip_suffix(" notes")
        .unwrap_or(rest)
        .trim()
        .parse()
        .ok()?;
    (2..=4).contains(&num).then_some(num - 1)
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// Module names are local to a rack. The sequence plays the main patch, so its
/// stored loops use the names of that patch.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum NameScope {
    MainPatch,
    OtherRack,
    Sequence,
}

fn scope_start(line: &str) -> Option<NameScope> {
    let starts = |prefixes: &[&str]| prefixes.iter().any(|p| line.starts_with(p));
    if starts(&["Voltaflora ", "Patch "]) {
        Some(NameScope::MainPatch)
    } else if starts(&["Alternate ", "Instrument ", "Pad ", "Kit bus "])
        || is_rig_header(line.trim())
    {
        Some(NameScope::OtherRack)
    } else {
        starts(&["Sketch "]).then_some(NameScope::Sequence)
    }
}

pub(crate) fn split_words(line: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut rest = line;
    while let Some(first) = rest.chars().next() {
        let same = is_word(first);
        let end = rest.find(|c| is_word(c) != same).unwrap_or(rest.len());
        let (word, tail) = rest.split_at(end);
        words.push(word);
        rest = tail;
    }
    words
}

fn is_pad_rack(line: &str) -> bool {
    line.starts_with("Pad ") && line.contains("\"name\"")
}

/// Splits text wherever module names start to mean something else.
pub(crate) fn rack_sections<'a, 'b>(lines: &'b [&'a str]) -> Vec<(NameScope, &'b [&'a str])> {
    let mut sections = Vec::new();
    let mut scope = NameScope::MainPatch;
    let mut start = 0;
    while start < lines.len() {
        // Rows of the sequence start with the same words as racks do.
        let next = lines[start + 1..].iter().position(|l| {
            scope_start(l).is_some()
                && (scope != NameScope::Sequence
                    || is_pad_rack(l)
                    || l.starts_with("Kit bus ")
                    || is_rig_header(l.trim()))
        });
        let end = next.map_or(lines.len(), |i| start + 1 + i);
        sections.push((scope, &lines[start..end]));
        scope = lines.get(end).and_then(|l| scope_start(l)).unwrap_or(scope);
        start = end;
    }
    sections
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_parser::parse_and_validate_agent_text;

    const PROJECT: &str = r#"Master volume 0.6
# My song
Active bank A
Instruments 2

Patch "Glass"
Voices 4
Channel In4
Send A
Set strips.MainSendA to 0.4
Add osc
Set osc.Wave to Saw
Add chorus in A
# Slow and wide
Set chorus.Rate to 0.3
Add lfo

Clear connections
Connect kit.Pair to strips.Drums
Connect note.Pitch to osc.Pitch
Connect osc.Out to instrument
Connect Ain.Stereo to chorus.In
Connect chorus.Out to Aout.In
Map lfo.Out to chorus.Rate by 0.2
Map lfo.Out to osc.Tune by 0.1

Instrument 2 bank B

Instrument 2 "Low"
Add sub

Connect sub.Out to instrument

Sketch "Verse"
Tempo 120
Bars 2
Meter 3/4
Play C4 at 1
Instrument 2 notes
Play C2 at 1
Pad 1 {"level":1}
Hit 1

Kit "Room"

Pad 1 {"name":"Tone"}
Add osc
Add vca

Pad 2 {"name":"Tick"}
Add sampler

Kit bus "Glue"
Voices 1
Add reverb

Clear connections
Connect kit.Pair to reverb.In
Connect reverb.Out to instrument
"#;

    #[test]
    fn a_project_comes_back_together_line_for_line() {
        let split = split_project(PROJECT).expect("reversible");
        let names: Vec<&str> = split.parts.iter().map(|p| p.part.as_str()).collect();
        assert_eq!(
            names,
            ["instrument-1", "send-a", "instrument-2", "sketch", "kit"]
        );
        let session: Vec<&str> = commands(&split.body).collect();
        assert_eq!(
            session,
            [
                "Master volume 0.6",
                "Active bank A",
                "Instruments 2",
                "Instrument 2 bank B",
                "Part instrument-1",
                "Channel In4",
                "Send A",
                "Set strips.MainSendA to 0.4",
                "Clear connections",
                "Connect kit.Pair to strips.Drums",
                "Map lfo.Out to chorus.Rate by 0.2",
                "Part send-a",
                "Part instrument-2",
                "Part sketch",
                "Part kit",
            ]
        );
        assert_eq!(
            split.parts[1].body,
            "Add chorus\n# Slow and wide\nSet chorus.Rate to 0.3\n\n\
             Connect fxin.Stereo to chorus.In\nConnect chorus.Out to fxout.In\n"
        );
        let whole = join_project(&split.body, &split.parts);
        assert_eq!(sorted_sections(&whole), sorted_sections(PROJECT));
        let at = |line: &str| whole.find(line).unwrap_or_else(|| panic!("missing {line}"));
        assert!(at("Send A") < at("Add chorus in A"));
        assert!(at("Clear connections") < at("Connect osc.Out"));
        assert!(whole.contains("# My song"));
        // A second trip changes nothing at all.
        let again = split_project(&whole).expect("reversible");
        assert_eq!(join_project(&again.body, &again.parts), whole);
    }

    #[test]
    fn parts_load_on_their_own_and_carry_their_own_names() {
        let parts = loadable_parts("project", PROJECT);
        let listed: Vec<(&str, &str, &str, i32)> = parts
            .iter()
            .map(|p| (p.part.as_str(), p.kind, p.name.as_str(), p.depth))
            .collect();
        assert_eq!(
            listed,
            [
                ("instrument-1", "patch", "Glass", 1),
                ("instrument-2", "patch", "Low", 1),
                ("send-a", "fx", "Send A", 1),
                ("sketch", "sketch", "Verse", 1),
                ("notes-1", "notes", "Track 1", 2),
                ("notes-2", "notes", "Track 2", 2),
                ("drums", "drums", "Drums", 2),
                ("kit", "kit", "Room", 1),
                ("pad-1", "patch", "Tone", 2),
                ("kit-bus", "fx", "Glue", 2),
            ]
        );
        assert_eq!(parts[4].body, "Bars 2\nMeter 3/4\nPlay C4 at 1\n");
        assert_eq!(
            parts[9].body,
            "Add reverb\n\nConnect fxin.Stereo to reverb.In\nConnect reverb.Out to fxout.In\n"
        );
    }

    #[test]
    fn text_that_cannot_be_split_safely_is_left_whole() {
        // Two sections with one address would lose one of them.
        assert!(split_project("Patch \"A\"\nAdd osc\n\nPatch \"B\"\nAdd noise\n").is_none());
    }

    #[test]
    fn the_published_example_project_and_all_its_parts_stay_valid() {
        let markdown = include_str!("../../frontend/public/example.project.md");
        let start = markdown.find("```").unwrap();
        let start = start + markdown[start..].find('\n').unwrap() + 1;
        let end = start + markdown[start..].find("\n```").unwrap();
        let body = body_of(&markdown[start..end]);
        let split = split_project(&body).expect("reversible");
        let whole = compose_text("project", "Whole", &join_project(&split.body, &split.parts));
        parse_and_validate_agent_text(&whole).expect("rebuilt project is valid");
        let parts = loadable_parts("project", &body);
        assert!(parts.len() >= split.parts.len());
        for part in parts {
            let text = compose_text(part.kind, &part.name, &part.body);
            parse_and_validate_agent_text(&text)
                .unwrap_or_else(|e| panic!("{} is not valid: {e}\n{text}", part.part));
        }
    }

    #[test]
    fn project_with_kit_and_rig_round_trips_through_split_and_join() {
        let project_with_rig = format!(
            "{}\n\
# Rig section
Bench patch \"lead_bright\"
Voices 4
Add osc
Connect osc.Out to instrument

Bench fx \"dub_space\"
Add reverb
Connect fxin.Stereo to reverb.In
Connect reverb.Out to fxout.In

Transition \"build\" {{\"quantize\":\"bar\",\"fade\":1.5,\"steps\":[{{\"atBar\":0,\"apply\":[\"set\",\"fxA\"]}}]}}
State \"drop\" {{\"transition\":\"build\",\"tempo\":128,\"inst\":{{\"1\":{{\"patch\":\"lead_bright\"}}}},\"fx\":{{\"A\":\"dub_space\"}},\"set\":{{\"osc.Tune\":0.5}}}}
Cue \"fill\" {{\"quantize\":\"beat\",\"fade\":0.25,\"set\":{{\"osc.Tune\":0.7}}}}
Layer \"wash\" {{\"fx\":{{\"A\":\"dub_space\"}}}}
",
            PROJECT
        );

        let split = split_project(&project_with_rig).expect("reversible with rig");
        let names: Vec<&str> = split.parts.iter().map(|p| p.part.as_str()).collect();
        assert_eq!(
            names,
            ["instrument-1", "send-a", "instrument-2", "sketch", "kit"]
        );
        // Kit part must not contain rig lines.
        let kit_part = split.parts.iter().find(|p| p.part == "kit").unwrap();
        assert!(!kit_part.body.contains("Bench patch"));
        assert!(!kit_part.body.contains("State \"drop\""));
        // Rebuilt text preserves rig lines and is idempotent on second round-trip.
        let whole = join_project(&split.body, &split.parts);
        assert_eq!(sorted_sections(&whole), sorted_sections(&project_with_rig));
        assert!(whole.contains("Bench patch \"lead_bright\""));
        assert!(whole.contains("Transition \"build\""));
        assert!(whole.contains("State \"drop\""));
        assert!(whole.contains("Cue \"fill\""));
        assert!(whole.contains("Layer \"wash\""));

        let again = split_project(&whole).expect("idempotent second split");
        assert_eq!(join_project(&again.body, &again.parts), whole);

        // Rig project without Kit also round-trips cleanly and keeps sketch part valid.
        let no_kit_rig = "\
Voltaflora project 1 \"Rig Only\"
Master volume 0.6
Active bank A

Patch \"Main\"
Voices 4
Add osc
Connect osc.Out to instrument

Sketch \"Seq\"
Tempo 120
Bars 1
Meter 4/4
Play C4 at 0 for 4

Bench fx \"space\"
Add reverb
Connect fxin.Stereo to reverb.In
Connect reverb.Out to fxout.In

State \"open\" {\"tempo\":124,\"fx\":{\"A\":\"space\"}}
";
        let body = body_of(no_kit_rig);
        let split_nk = split_project(&body).expect("reversible without kit");
        let rebuilt_nk = compose_text(
            "project",
            "Rig Only",
            &join_project(&split_nk.body, &split_nk.parts),
        );
        parse_and_validate_agent_text(&rebuilt_nk).expect("rebuilt rig project is valid");
        for part in loadable_parts("project", &body) {
            let text = compose_text(part.kind, &part.name, &part.body);
            parse_and_validate_agent_text(&text)
                .unwrap_or_else(|e| panic!("{} invalid: {e}\n{text}", part.part));
        }

        // Bench kit, bench sketch, bench notes, and bench drums stay isolated both with and without a top-level Kit.
        let bench_heavy_tail = "\
Bench kit \"alt_kit\"
Pad 1 {\"name\":\"BenchKick\"}
Add osc
Connect osc.Out to instrument
Kit bus \"BenchGlue\"
Voices 1
Add reverb
Clear connections
Connect kit.Pair to reverb.In
Connect reverb.Out to instrument

Bench sketch \"alt_seq\"
Tempo 142
Bars 2
Meter 4/4
Play D4 at 0 for 4

Bench notes \"alt_notes\"
Bars 1
Meter 4/4
Play E4 at 0 for 4

Bench drums \"alt_drums\"
Bars 1
Meter 4/4
Pad 1 plays kick on 1/16
Hit 1 at 0

State \"alt\" {\"sequence\":\"alt_seq\",\"inst\":{\"1\":{\"notes\":\"alt_notes\"}},\"drums\":{\"beat\":\"alt_drums\",\"kit\":\"alt_kit\"}}
";
        // With top-level Kit:
        let with_top_kit = format!("{PROJECT}\n{bench_heavy_tail}");
        let split_wk = split_project(&with_top_kit).expect("split with kit + bench kit");
        let rebuilt_wk = join_project(&split_wk.body, &split_wk.parts);
        assert_eq!(sorted_sections(&rebuilt_wk), sorted_sections(&with_top_kit));
        let parts_wk = loadable_parts("project", &with_top_kit);
        assert!(
            parts_wk
                .iter()
                .all(|p| p.name != "BenchKick" && p.name != "BenchGlue")
        );
        assert_eq!(parts_wk.iter().filter(|p| p.part == "kit").count(), 1);
        assert_eq!(parts_wk.iter().filter(|p| p.part == "kit-bus").count(), 1);

        // Without top-level Kit:
        let without_top_kit = format!(
            "\
Voltaflora project 1 \"Bench Heavy No Kit\"
Master volume 0.6
Active bank A

Patch \"Main\"
Voices 4
Add osc
Connect osc.Out to instrument

Sketch \"Base Seq\"
Tempo 120
Bars 1
Meter 4/4
Play C4 at 0 for 4

{bench_heavy_tail}"
        );
        let body_ntk = body_of(&without_top_kit);
        let split_ntk = split_project(&body_ntk).expect("split without kit + bench kit");
        let rebuilt_ntk = compose_text(
            "project",
            "Bench Heavy No Kit",
            &join_project(&split_ntk.body, &split_ntk.parts),
        );
        parse_and_validate_agent_text(&rebuilt_ntk).expect("rebuilt bench-heavy project valid");
        let parts_ntk = loadable_parts("project", &body_ntk);
        assert!(
            parts_ntk
                .iter()
                .all(|p| p.part != "kit" && p.part != "kit-bus" && p.part != "drums")
        );
        for part in parts_ntk {
            let text = compose_text(part.kind, &part.name, &part.body);
            parse_and_validate_agent_text(&text)
                .unwrap_or_else(|e| panic!("{} invalid: {e}\n{text}", part.part));
        }
    }

    #[test]
    fn project_key_lines_survive_split_join_and_loadable_parts() {
        let project_text = "\
Voltaflora project 1 \"Keyed Project\"
Master volume 0.7
Active bank A
Instruments 2

Patch \"Main\"
Voices 4
Add osc
Connect osc.Out to instrument

Instrument 2 \"Lead\"
Voices 2
Add osc
Connect osc.Out to instrument

Sketch \"Dual Key\"
Bars 1
Meter 4/4
Tempo 120
Key D Minor
Playback clip
Play D3 at 0 for 4

Instrument 2 notes
Key F# Harmonic minor
Playback clip
Play F#4 at 0 for 4
";
        let body = body_of(project_text);
        let split = split_project(&body).expect("split keyed project");
        let rebuilt = compose_text(
            "project",
            "Keyed Project",
            &join_project(&split.body, &split.parts),
        );
        let parsed = parse_and_validate_agent_text(&rebuilt).expect("rebuilt keyed project valid");
        assert_eq!(
            parsed.sections.key,
            Some(serde_json::json!({ "root": 2, "scale": "Minor" }))
        );
        assert_eq!(
            parsed.sections.track_keys.get(&1),
            Some(&serde_json::json!({ "root": 6, "scale": "Harmonic minor" }))
        );

        let parts = loadable_parts("project", &body);
        let notes1 = parts
            .iter()
            .find(|p| p.part == "notes-1")
            .expect("notes-1 part");
        let notes2 = parts
            .iter()
            .find(|p| p.part == "notes-2")
            .expect("notes-2 part");
        assert!(notes1.body.contains("Key D Minor"), "{}", notes1.body);
        assert!(
            notes2.body.contains("Key F# Harmonic minor"),
            "{}",
            notes2.body
        );
        for part in [notes1, notes2] {
            let text = compose_text(part.kind, &part.name, &part.body);
            parse_and_validate_agent_text(&text)
                .unwrap_or_else(|e| panic!("{} invalid: {e}\n{text}", part.part));
        }
    }
}
