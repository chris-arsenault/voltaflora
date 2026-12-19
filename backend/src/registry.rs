use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

const REGISTRY_JSON: &str = include_str!("../schema/share-registry.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeqFieldSchema {
    pub key: String,
    pub kind: String,
    pub max_len: Option<usize>,
    pub enum_values: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleSchemaEntry {
    pub code: usize,
    pub slug: String,
    pub name: String,
    pub family: String,
    pub builtin: bool,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    pub params: Vec<String>,
    pub dynamic_signature: Option<String>,
    pub seq: Option<Vec<SeqFieldSchema>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleBankEntry {
    pub code: usize,
    pub slug: String,
    pub name: String,
    pub group: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertEffectEntry {
    pub slug: String,
    pub param_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRegistryRaw {
    pub version: u32,
    pub document_kinds: Vec<String>,
    pub component_roles: Vec<String>,
    pub modules: Vec<ModuleSchemaEntry>,
    pub sample_banks: Vec<SampleBankEntry>,
    pub insert_effects: Vec<InsertEffectEntry>,
    pub swing_feels: Vec<String>,
    pub drum_divisions: Vec<String>,
    pub expression_ports: Vec<String>,
    pub main_held_ports: Vec<String>,
    pub pad_ports: Vec<String>,
    pub node_option_keys: Vec<String>,
    pub pad_presets: Vec<String>,
    pub steals: Vec<String>,
}

pub struct ShareRegistry {
    pub raw: ShareRegistryRaw,
    pub module_slugs: Vec<String>,
    pub module_by_slug: HashMap<String, usize>,
    pub bank_slugs: Vec<String>,
    pub bank_by_slug: HashMap<String, usize>,
    pub insert_slugs: Vec<String>,
    pub insert_params: HashMap<String, usize>,
}

static REGISTRY: OnceLock<ShareRegistry> = OnceLock::new();

pub fn registry() -> &'static ShareRegistry {
    REGISTRY.get_or_init(|| {
        let raw: ShareRegistryRaw =
            serde_json::from_str(REGISTRY_JSON).expect("valid embedded share-registry.json");
        assert_eq!(raw.version, 1, "unsupported share-registry version");
        assert!(raw.modules.len() <= 128, "module registry exceeds BIT(128)");
        assert!(
            raw.sample_banks.len() <= 64,
            "sample bank registry exceeds BIT(64)"
        );

        let module_slugs: Vec<String> = raw.modules.iter().map(|m| m.slug.clone()).collect();
        let module_by_slug: HashMap<String, usize> = raw
            .modules
            .iter()
            .map(|m| (m.slug.clone(), m.code))
            .collect();
        let bank_slugs: Vec<String> = raw.sample_banks.iter().map(|b| b.slug.clone()).collect();
        let bank_by_slug: HashMap<String, usize> = raw
            .sample_banks
            .iter()
            .map(|b| (b.slug.clone(), b.code))
            .collect();
        let insert_slugs: Vec<String> = raw.insert_effects.iter().map(|e| e.slug.clone()).collect();
        let insert_params: HashMap<String, usize> = raw
            .insert_effects
            .iter()
            .map(|e| (e.slug.clone(), e.param_count))
            .collect();

        ShareRegistry {
            raw,
            module_slugs,
            module_by_slug,
            bank_slugs,
            bank_by_slug,
            insert_slugs,
            insert_params,
        }
    })
}

impl ShareRegistry {
    pub fn kind_code(&self, slug: &str) -> Option<u8> {
        self.raw
            .document_kinds
            .iter()
            .position(|k| k == slug)
            .and_then(|idx| u8::try_from(idx).ok())
    }

    pub fn kind_slug(&self, code: i16) -> Option<&str> {
        let idx = usize::try_from(code).ok()?;
        self.raw.document_kinds.get(idx).map(String::as_str)
    }

    pub fn role_index(&self, role: &str) -> Option<u8> {
        self.raw
            .component_roles
            .iter()
            .position(|r| r == role)
            .and_then(|idx| u8::try_from(idx).ok())
    }
}
