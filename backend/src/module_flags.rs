use crate::agent_text::agent_registry;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// Deterministic DSP/signal capability flags for a module.
/// Derived solely from code/schema — intentionally outside admin-editable categories and tags.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleCapabilities {
    pub is_generator: bool,
    pub is_control: bool,
    pub is_modulator: bool,
    pub is_processor: bool,
    pub is_utility: bool,
}

impl ModuleCapabilities {
    pub fn any(self) -> bool {
        self.is_generator
            || self.is_control
            || self.is_modulator
            || self.is_processor
            || self.is_utility
    }
}

pub const GENERATOR_SLUGS: &[&str] = &[
    // Sound sources
    "additive",
    "chordvoice",
    "complex",
    "distortion",
    "excite",
    "fluid",
    "formant",
    "mycelium",
    "noise",
    "osc",
    "osc3",
    "reed",
    "subharm",
    "terrain",
    "vector",
    "wavetable",
    // Resonators / physical modeling bodies & exciters
    "cavity",
    "exciter",
    "membrane",
    "resonator",
    "string",
    "tract",
    // Samples & drum synths
    "crash",
    "kick",
    "metal",
    "sampler",
    "snare",
];

pub const CONTROL_SLUGS: &[&str] = &[
    // Sequencing
    "allocator",
    "arp",
    "cartesian",
    "cvseq",
    "seqswitch",
    "stepseq",
    // Timing, clocks & generative gate/pattern drivers
    "bernoulli",
    "burst",
    "busclock",
    "dejavu",
    "divider",
    "eu",
    "glitch",
    "turing",
    // Pitch/chord/event control
    "chordread",
    "eventmap",
    "quant",
    // Effects with built-in pattern sequencing
    "trancegate",
];

pub const MODULATOR_SLUGS: &[&str] = &[
    "burst",
    "chaos",
    "cvseq",
    "dejavu",
    "env",
    "envfilter",
    "envvca",
    "fadelfo",
    "glitch",
    "hold",
    "lfo",
    "macro",
    "mseg",
    "slew",
    "slope",
    "stochastic",
];

pub const PROCESSOR_SLUGS: &[&str] = &[
    // Effects
    "bitcrush",
    "chorus",
    "clouds",
    "convolver",
    "corrupt",
    "delay",
    "ensemble",
    "flanger",
    "freqshift",
    "phaser",
    "pitchshift",
    "resbank",
    "reverb",
    "ringmod",
    "rotary",
    "scratch",
    "shimmer",
    "specmorph",
    "stutter",
    "tape",
    "trancegate",
    "tremolo",
    "vocoder",
    "wah",
    // Tone & dynamics
    "amp",
    "compressor",
    "drive",
    "envfilter",
    "envvca",
    "eq",
    "filter",
    "fold",
    "lpg",
    "stereofilter",
    "vca",
    // Resonators also process external audio input
    "cavity",
    "membrane",
    "resonator",
    "string",
    "tract",
];

pub const UTILITY_SLUGS: &[&str] = &[
    // Analysis
    "band",
    "buffer",
    "scope",
    "spectrum",
    // Mix & routing / bus I/O
    "bus",
    "busin",
    "compin",
    "compout",
    "cvselect",
    "mix",
    "notes",
    "out",
    "sidechain",
    "split",
    "stereo",
    "stereoout",
    "unitdelay",
    // Timing & gate plumbing
    "cmp",
    "edge",
    "gateselect",
    "triggermerge",
    // Notes & pitch plumbing
    "clip",
    "event",
    "freq",
    "hzpitch",
    "p2cv",
    "pitchselect",
    "unpack",
    // Voice plumbing
    "collect",
    "gatereduce",
    "spread",
    "stereosum",
    "voicecount",
    "voicereduce",
    "voiceselect",
    "voicesum",
    // Signal scaling & switching
    "allocator",
    "map",
    "seqswitch",
];

pub fn module_capabilities(slug: &str) -> ModuleCapabilities {
    ModuleCapabilities {
        is_generator: GENERATOR_SLUGS.contains(&slug),
        is_control: CONTROL_SLUGS.contains(&slug),
        is_modulator: MODULATOR_SLUGS.contains(&slug),
        is_processor: PROCESSOR_SLUGS.contains(&slug),
        is_utility: UTILITY_SLUGS.contains(&slug),
    }
}

pub fn generator_slugs_vec() -> &'static [String] {
    static SLUGS: OnceLock<Vec<String>> = OnceLock::new();
    SLUGS.get_or_init(|| GENERATOR_SLUGS.iter().map(|s| (*s).to_owned()).collect())
}

pub fn control_slugs_vec() -> &'static [String] {
    static SLUGS: OnceLock<Vec<String>> = OnceLock::new();
    SLUGS.get_or_init(|| CONTROL_SLUGS.iter().map(|s| (*s).to_owned()).collect())
}

pub fn modulator_slugs_vec() -> &'static [String] {
    static SLUGS: OnceLock<Vec<String>> = OnceLock::new();
    SLUGS.get_or_init(|| MODULATOR_SLUGS.iter().map(|s| (*s).to_owned()).collect())
}

pub fn processor_slugs_vec() -> &'static [String] {
    static SLUGS: OnceLock<Vec<String>> = OnceLock::new();
    SLUGS.get_or_init(|| PROCESSOR_SLUGS.iter().map(|s| (*s).to_owned()).collect())
}

pub fn utility_slugs_vec() -> &'static [String] {
    static SLUGS: OnceLock<Vec<String>> = OnceLock::new();
    SLUGS.get_or_init(|| UTILITY_SLUGS.iter().map(|s| (*s).to_owned()).collect())
}

pub fn all_non_builtin_slugs() -> Vec<String> {
    agent_registry()
        .modules
        .iter()
        .filter(|(_, schema)| !schema.builtin)
        .map(|(slug, _)| slug.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_non_builtin_module_has_deterministic_capability_flags() {
        let reg = agent_registry();
        let mut missing = Vec::new();
        for (slug, schema) in &reg.modules {
            if schema.builtin {
                continue;
            }
            if !module_capabilities(slug).any() {
                missing.push(slug.as_str());
            }
        }
        assert!(
            missing.is_empty(),
            "Modules missing deterministic capability flags: {missing:?}"
        );
    }

    #[test]
    fn capability_lists_only_reference_known_non_builtin_modules() {
        let reg = agent_registry();
        for list in [
            GENERATOR_SLUGS,
            CONTROL_SLUGS,
            MODULATOR_SLUGS,
            PROCESSOR_SLUGS,
            UTILITY_SLUGS,
        ] {
            for slug in list {
                let schema = reg
                    .modules
                    .get(*slug)
                    .unwrap_or_else(|| panic!("Unknown module slug in capability list: {slug}"));
                assert!(
                    !schema.builtin,
                    "Builtin module should not appear in capability list: {slug}"
                );
            }
        }
    }
}
