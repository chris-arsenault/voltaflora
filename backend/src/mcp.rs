use crate::agent_text::{bank_badge, module_badge};
use crate::api::ApiState;
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::mcp_docs::{doc_url, list_resources, read_guide, read_module_reference, read_resource};
use crate::models::{
    CatalogItemDetail, CatalogItemSummary, CatalogListQuery, CreateCategoryRequest,
    CreateItemRequest, CreateModuleCategoryRequest, CreateModuleTagRequest, CreateTagRequest,
    UpdateCategoryRequest, UpdateItemRequest, UpdateModuleCategoryRequest, UpdateModuleMetaRequest,
    UpdateModuleTagRequest, UpdateTagRequest,
};
use crate::store_documents::Document;
use crate::store_query::Viewer;
use serde_json::{Map, Value, json};

pub const MCP_PROTOCOL_VERSION: &str = "2025-06-18";

const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2025-06-18", "2025-11-25"];

fn server_instructions(app_base_url: &str) -> String {
    let integration_url = doc_url(app_base_url, "INTEGRATION.md");
    let guide_url = doc_url(app_base_url, "agent-guide.md");
    let reference_url = doc_url(app_base_url, "agent-reference.md");
    format!(
        "Voltaflora Seedbank MCP server (Voltaflora modular synth, sequencer marketplace and offline MP3 rendering). \
All seven document kinds (project, patch, fx, kit, sketch, notes, drums) are authored in Voltaflora 1 plain agent text. \
Every project and sketch has a drum machine: up to 32 pads with built-in kick, snare, hats, clap, tom and rim, \
programmed as hits. No kit, patch or recording is needed. Call get_guide with topic='drums' for beats, kits and drums that play themselves, \
and topic='sequencers' for bass lines and melodies that play themselves. \
Projects can also declare dynamic modular rigs (Bench, Transitions, States, Cues, Layers) for adaptive or interactive music. \
Follow the modular-first philosophy: modulate via macros first, shift patterns/tempo/mixer second, and hot-swap bench components third. \
Call get_guide with topic='rig' for rig syntax and validation rules, and topic='example_rig' for a complete playable example. \
For browser integration, call get_guide with topic='integration' or read {integration_url} for Vite setup, headless playback, live knob bindings and React rack exercises. \
Before creating or editing content, call get_guide (for syntax/examples), get_module_reference (by module code or family) \
for exact module codes, sockets, and control ranges, list_categories for valid categories per document kind, \
list_tags for managed Seedbank item tags, and list_modules for module categories, module tags, and deterministic capability flags \
(isGenerator, isControl, isModulator, isProcessor, isUtility). \
Documentation is also exposed as MCP resources (resources/list, resources/read) \
and published at {guide_url} (authoring guide) and {reference_url} (module reference). \
Use validate_document to check agent text before saving, get_item to read existing plain agent text before updating, \
and create_item / update_item / delete_item / set_star to manage Seedbank entries (admins can also use manage_category, manage_tag, and manage_module). \
Use render_mp3 with id_or_slug or unsaved agent_text for an inline preview or a full download. \
New items default to visibility='private'. Use visibility='link' to share an item with someone without listing it, and visibility='public' to list it in Seedbank."
    )
}

const READ_ONLY_TOOLS: &[&str] = &[
    "get_guide",
    "get_module_reference",
    "validate_document",
    "get_me",
    "list_categories",
    "list_tags",
    "list_modules",
    "list_items",
    "get_item",
    "get_item_part",
];

const DELETE_TOOLS: &[&str] = &[
    "delete_item",
    "manage_category",
    "manage_tag",
    "manage_module",
];

pub enum McpHttpReply {
    Accepted,
    Json {
        body: Value,
        protocol_version: &'static str,
    },
}

fn schema(properties: Value, required: &[&str]) -> Value {
    let mut obj = Map::new();
    obj.insert("type".into(), json!("object"));
    obj.insert("properties".into(), properties);
    obj.insert("additionalProperties".into(), json!(false));
    if !required.is_empty() {
        obj.insert("required".into(), json!(required));
    }
    Value::Object(obj)
}

fn tool(name: &str, description: &str, input_schema: Value) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
        "annotations": {
            "readOnlyHint": READ_ONLY_TOOLS.contains(&name),
            "destructiveHint": DELETE_TOOLS.contains(&name),
            "openWorldHint": false,
        }
    })
}

pub fn tools() -> Vec<Value> {
    let mut list = doc_and_validation_tools();
    list.extend(read_tools());
    list.extend(write_tools());
    list
}

fn doc_and_validation_tools() -> Vec<Value> {
    vec![
        tool(
            "get_guide",
            "Read the browser integration guide, Voltaflora 1 authoring guide (including dynamic modular rigs), or complete examples, with public documentation URLs.",
            schema(
                json!({
                    "topic": {
                        "type": "string",
                        "enum": [
                            "overview", "kinds", "voice", "rack", "signals",
                            "sources", "sequencers", "music", "drums", "kits", "rig", "errors",
                            "example_patch", "example_project", "example_rig", "integration", "all"
                        ],
                        "description": "Choose integration for browser apps, headless synth control and React embeds, or rig for dynamic modular rigs (Bench, Transitions, States, Cues, Layers). Default: overview. drums: the drum machine, kits and self-playing drums. music: timing, melody and drum commands. sequencers: rack sequencers and music that plays itself."
                    }
                }),
                &[],
            ),
        ),
        tool(
            "get_module_reference",
            "Look up exact Voltaflora module codes, sockets, signal types, control ranges, options, rates, music names, or sample banks, with full public documentation URLs.",
            schema(
                json!({
                    "modules": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Module codes to fetch (e.g. ['osc', 'filter', 'env', 'vca'])."
                    },
                    "family": {
                        "type": "string",
                        "description": "Module family heading to fetch (e.g. 'Sound sources', 'Effects', 'Tone & dynamics')."
                    },
                    "section": {
                        "type": "string",
                        "enum": ["index", "rates", "music", "samples"],
                        "description": "Reference table to fetch when modules/family are omitted (default: index)."
                    }
                }),
                &[],
            ),
        ),
        tool(
            "render_mp3",
            "Render exactly one accessible Seedbank item (id_or_slug) or unsaved Voltaflora 1 document (agent_text). Preview returns inline MP3 audio up to 10 seconds. Download renders the arrangement up to five minutes and reports its loudness. A long download first returns status rendering and a renderId: call again with only render_id until it is ready. Patches, effects and kits use audition phrases. Downloads use a private 15-minute link. S3 schedules the MP3 for deletion after one day. Never saves to Seedbank.",
            schema(
                json!({
                    "id_or_slug": {"type":"string", "description":"Seedbank slug or UUID."},
                    "agent_text": {"type":"string", "description":"Complete Voltaflora 1 document."},
                    "mode": {"type":"string", "enum":["preview","download"], "default":"preview"},
                    "normalize": {"type":"boolean", "default":false, "description":"Download only. Raises or lowers the whole piece toward -14 LUFS, with true peaks at or below -1 dB. One gain for the whole piece, no limiting, so strong peaks can keep it quieter."},
                    "render_id": {"type":"string", "description":"Collect a download that was still rendering. Send it alone."}
                }),
                &[],
            ),
        ),
        tool(
            "validate_document",
            "Validate Voltaflora 1 plain agent text without saving. Returns parsed kind, metrics, modules, and the parts that can be loaded on their own, or line-numbered diagnostics.",
            schema(
                json!({
                    "agent_text": {
                        "type": "string",
                        "description": "Full Voltaflora 1 plain-text document starting with 'Voltaflora <kind> 1 \"<Name>\"'."
                    }
                }),
                &["agent_text"],
            ),
        ),
    ]
}

fn read_tools() -> Vec<Value> {
    vec![
        tool(
            "get_me",
            "Return the signed-in user's Voltaflora profile (sub, handle, displayName, role).",
            schema(json!({}), &[]),
        ),
        tool(
            "list_categories",
            "List the valid Seedbank categories (admin-managed per document kind) with their descriptions/criteria and item counts. Call this before create_item or update_item to choose a valid category.",
            schema(
                json!({
                    "kind": {
                        "type": "string",
                        "enum": ["project", "patch", "fx", "kit", "sketch", "notes", "drums"],
                        "description": "Optional document kind filter."
                    }
                }),
                &[],
            ),
        ),
        tool(
            "list_tags",
            "List all admin-managed Seedbank item tags (grouped by dimension) with their descriptions and item counts. Call this before create_item or update_item to choose valid tag slugs.",
            schema(json!({}), &[]),
        ),
        tool(
            "list_modules",
            "List all Voltaflora modules with their admin-managed category, module tags, item counts, and deterministic capability flags (isGenerator, isControl, isModulator, isProcessor, isUtility), plus managed module categories and module tags.",
            schema(json!({}), &[]),
        ),
        tool(
            "list_items",
            "Search and browse Seedbank catalog items visible to the signed-in user (public items plus the user's private items). A patch and its variations count as one item, except in scopes 'mine' and 'starred': variationCount says how many there are, matchedVariation names the one a search found, and get_item on the original lists them. Advance offset until fewer than limit items return.",
            schema(
                json!({
                    "scope": {
                        "type": "string",
                        "enum": ["all_accessible", "mine", "starred", "official", "community"],
                        "description": "Catalog slice to browse (default: all_accessible)."
                    },
                    "q": { "type": "string", "description": "Full-text search query." },
                    "kind": {
                        "type": "string",
                        "enum": ["project", "patch", "fx", "kit", "sketch", "notes", "drums"],
                        "description": "Filter by document kind."
                    },
                    "category": { "type": "string", "description": "Filter by category name." },
                    "tag": { "type": "string", "description": "Filter by a single tag slug." },
                    "tags": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Require items matching all specified tag slugs."
                    },
                    "modules": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Require items containing all specified module codes."
                    },
                    "generators": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Require items utilizing all specified generator module codes (e.g. ['mycelium', 'osc'])."
                    },
                    "controls": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Require items utilizing all specified control module codes (e.g. ['arp', 'stepseq', 'eu'])."
                    },
                    "has_control": {
                        "type": "boolean",
                        "description": "Filter items by whether they include any deterministic control module (sequencer, arp, clock, Euclidean, Turing, etc.)."
                    },
                    "is_tutorial": {
                        "type": "boolean",
                        "description": "Filter items by tutorial status. True returns only tutorial items; false excludes them (default: tutorial items are excluded)."
                    },
                    "include_tutorials": {
                        "type": "boolean",
                        "description": "Include tutorial items alongside normal items (default: false; tutorial items are excluded unless include_tutorials=true or is_tutorial=true)."
                    },
                    "module_category": {
                        "type": "string",
                        "description": "Filter items containing at least one module in this managed module category."
                    },
                    "module_tag": {
                        "type": "string",
                        "description": "Filter items containing at least one module with this managed module tag slug."
                    },
                    "bank": { "type": "string", "description": "Filter by sample bank ID." },
                    "author": { "type": "string", "description": "Filter by author handle (or 'voltaflora' for official)." },
                    "sort": {
                        "type": "string",
                        "enum": ["featured", "newest", "popular", "title"],
                        "description": "Sort order (default: featured)."
                    },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Page size (default: 24)." },
                    "offset": { "type": "integer", "minimum": 0, "description": "Pagination offset (default: 0)." }
                }),
                &[],
            ),
        ),
        tool(
            "get_item",
            "Fetch a Seedbank item by slug or UUID, including metadata, its loadable parts, the variations of a patch and what each one changes, clickable URLs, and plain agent text.",
            schema(
                json!({
                    "id_or_slug": { "type": "string", "description": "Item slug or UUID." },
                    "include_text": {
                        "type": "boolean",
                        "description": "Include the plain agent text in the response (default: true)."
                    }
                }),
                &["id_or_slug"],
            ),
        ),
        tool(
            "get_item_part",
            "Fetch one part of a composite Seedbank item (an instrument, send effect, kit, pad, sequence, or note or drum track) as plain agent text that loads on its own. Call get_item first: each entry of 'parts' has its address in 'part'.",
            schema(
                json!({
                    "id_or_slug": { "type": "string", "description": "Slug or UUID of the item that includes the part." },
                    "part": { "type": "string", "description": "Part address from get_item, such as 'instrument-1', 'send-a', 'kit', 'pad-3', 'sketch', 'notes-1', or 'drums'." }
                }),
                &["id_or_slug", "part"],
            ),
        ),
    ]
}

fn write_tools() -> Vec<Value> {
    vec![
        tool(
            "create_item",
            "Create a new Seedbank catalog item from Voltaflora 1 plain agent text. To save a tweaked version of an existing patch, start from its get_item text and keep the From line: with the same modules it is stored as a variation and shares one listing with the original. Validates syntax and wiring, then saves under the signed-in user (or as Official Voltaflora content when is_official is true for admin accounts).",
            schema(
                json!({
                    "title": { "type": "string", "minLength": 1, "maxLength": 96, "description": "Display title (1-96 characters)." },
                    "agent_text": { "type": "string", "description": "Complete Voltaflora 1 plain-text document." },
                    "summary": { "type": "string", "maxLength": 500, "description": "Short description (up to 500 characters)." },
                    "category": { "type": "string", "maxLength": 48, "description": "Valid category name for this document kind (call list_categories; defaults to the kind's first category if omitted)." },
                    "visibility": {
                        "type": "string",
                        "enum": ["private", "link", "public"],
                        "description": "Who can open it: 'private' (only the owner), 'link' (anyone with the link, not listed in Seedbank), or 'public' (listed in Seedbank). Use 'link' to share something with a person; use 'public' only when the user asks to list it. Default: 'private', or 'public' when is_official is true."
                    },
                    "is_official": {
                        "type": "boolean",
                        "description": "Publish as Official Voltaflora content (admin only; requires visibility='public'; default: false)."
                    },
                    "is_tutorial": {
                        "type": "boolean",
                        "description": "Mark as a tutorial/lesson item (excluded from default Seedbank listings unless explicitly requested; default: false)."
                    },
                    "tags": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Up to 12 managed tag slugs (call list_tags first; free-text tags are rejected)."
                    },
                    "audition_notes": {
                        "type": "string",
                        "maxLength": 2048,
                        "description": "Optional 1-bar audition phrase in Voltaflora agent sequencer syntax ('Play <pitch> at <time> for <length> [<modifiers>]', optional 'Tempo <bpm>', 0 <= time < 16, time + length <= 16). Leave empty for default 1-bar C minor scale."
                    },
                    "play_hint": { "type": "string", "maxLength": 120, "description": "Optional short playing cue." }
                }),
                &["title", "agent_text"],
            ),
        ),
        tool(
            "update_item",
            "Partially update a Seedbank item (own personal items for users; any official or community item for admins). Omitted fields are preserved; providing agent_text validates it and replaces the item's document.",
            schema(
                json!({
                    "id_or_slug": { "type": "string", "description": "Item slug or UUID." },
                    "title": { "type": "string", "minLength": 1, "maxLength": 96 },
                    "agent_text": { "type": "string", "description": "Replacement Voltaflora 1 plain-text document." },
                    "summary": { "type": "string", "maxLength": 500 },
                    "category": { "type": "string", "maxLength": 48 },
                    "visibility": { "type": "string", "enum": ["private", "link", "public"], "description": "'private' (only the owner), 'link' (anyone with the link, not listed), or 'public' (listed in Seedbank)." },
                    "is_official": {
                        "type": "boolean",
                        "description": "Toggle Official Voltaflora status (admin only; requires visibility='public')."
                    },
                    "is_tutorial": {
                        "type": "boolean",
                        "description": "Toggle tutorial/lesson status (tutorial items are excluded from default Seedbank listings)."
                    },
                    "sort_rank": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9999,
                        "description": "Featured ordering rank (lower appears first; admin only)."
                    },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Managed tag slugs from list_tags." },
                    "audition_notes": { "type": "string", "maxLength": 2048, "description": "Optional 1-bar audition phrase ('Play <pitch> at <time> for <length>'). Pass '' to reset to default C minor scale." },
                    "play_hint": { "type": "string", "maxLength": 120 }
                }),
                &["id_or_slug"],
            ),
        ),
        tool(
            "delete_item",
            "Permanently delete a Seedbank item (own personal items for users; official or community items for admins).",
            schema(
                json!({
                    "id_or_slug": { "type": "string", "description": "Item slug or UUID." }
                }),
                &["id_or_slug"],
            ),
        ),
        tool(
            "set_star",
            "Star or unstar any accessible Seedbank item for the signed-in user.",
            schema(
                json!({
                    "id_or_slug": { "type": "string", "description": "Item slug or UUID." },
                    "starred": { "type": "boolean", "description": "True to star, false to unstar." }
                }),
                &["id_or_slug", "starred"],
            ),
        ),
        tool(
            "manage_category",
            "Create, rename/reorder, or delete/merge a Seedbank category (admin only). Renaming cascades to existing items; deleting an in-use category requires reassign_to.",
            schema(
                json!({
                    "action": {
                        "type": "string",
                        "enum": ["create", "update", "delete"],
                        "description": "Category management operation."
                    },
                    "id": { "type": "string", "description": "Category UUID (required for update and delete)." },
                    "kind": {
                        "type": "string",
                        "enum": ["project", "patch", "fx", "kit", "sketch", "notes", "drums"],
                        "description": "Document kind (required for create)."
                    },
                    "name": { "type": "string", "minLength": 1, "maxLength": 48, "description": "Category label (required for create; optional for update)." },
                    "description": { "type": "string", "maxLength": 500, "description": "Classification guidance / criteria for what belongs in this category." },
                    "sort_order": { "type": "integer", "minimum": 0, "maximum": 9999, "description": "Display sort order (lower appears first)." },
                    "reassign_to": { "type": "string", "description": "Target category UUID of the same kind to move existing items into before deleting." }
                }),
                &["action"],
            ),
        ),
        tool(
            "manage_tag",
            "Create, update, or delete/merge a Seedbank item tag (admin only). Renaming slug cascades to items; delete with reassign_to merges into target tag.",
            schema(
                json!({
                    "action": { "type": "string", "enum": ["create", "update", "delete"] },
                    "id": { "type": "string", "description": "Tag UUID (required for update and delete)." },
                    "slug": { "type": "string", "description": "Tag slug (1-32 lowercase a-z0-9_-; derived from label if omitted on create)." },
                    "label": { "type": "string", "description": "Display label (required for create)." },
                    "group": { "type": "string", "description": "Dimension group name (e.g. Character, Playability, Mood & Style; required for create)." },
                    "description": { "type": "string", "maxLength": 500, "description": "Guidance for when to apply this tag." },
                    "sort_order": { "type": "integer", "minimum": 0, "maximum": 9999 },
                    "reassign_to": { "type": "string", "description": "Optional target tag UUID to merge existing items into before deleting." }
                }),
                &["action"],
            ),
        ),
        tool(
            "manage_module",
            "Manage module categories, module tags, or a module's assigned category/tags (admin only). Deterministic capability flags (isGenerator, isControl, isModulator, isProcessor, isUtility) are code-derived and read-only.",
            schema(
                json!({
                    "action": {
                        "type": "string",
                        "enum": [
                            "update_module",
                            "create_category",
                            "update_category",
                            "delete_category",
                            "create_tag",
                            "update_tag",
                            "delete_tag"
                        ]
                    },
                    "slug": { "type": "string", "description": "Module slug (for update_module) or module tag slug." },
                    "id": { "type": "string", "description": "Module category or tag UUID (for update/delete)." },
                    "name": { "type": "string", "description": "Module category name." },
                    "label": { "type": "string", "description": "Module tag label." },
                    "description": { "type": "string", "maxLength": 500, "description": "Description / criteria for a module category or module tag." },
                    "category": { "type": "string", "description": "Target module category name (for update_module)." },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Managed module tag slugs (for update_module)." },
                    "sort_order": { "type": "integer", "minimum": 0, "maximum": 9999 },
                    "reassign_to": { "type": "string", "description": "Target UUID when deleting an in-use module category or merging a module tag." }
                }),
                &["action"],
            ),
        ),
    ]
}

fn negotiate_protocol_version(params: &Value) -> &'static str {
    let requested = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(MCP_PROTOCOL_VERSION);
    SUPPORTED_PROTOCOL_VERSIONS
        .iter()
        .copied()
        .find(|&v| v == requested)
        .unwrap_or(MCP_PROTOCOL_VERSION)
}

fn initialize_result(protocol_version: &'static str, app_base_url: &str) -> Value {
    json!({
        "protocolVersion": protocol_version,
        "capabilities": {
            "tools": {
                "listChanged": false
            },
            "resources": {
                "subscribe": false,
                "listChanged": false
            }
        },
        "serverInfo": {
            "name": "voltaflora",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "instructions": server_instructions(app_base_url),
    })
}

fn rpc_result(id: Value, result: Value, protocol_version: &'static str) -> McpHttpReply {
    McpHttpReply::Json {
        body: json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }),
        protocol_version,
    }
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> McpHttpReply {
    McpHttpReply::Json {
        body: json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": code,
                "message": message.into(),
            }
        }),
        protocol_version: MCP_PROTOCOL_VERSION,
    }
}

fn rpc_error_with_data(
    id: Value,
    code: i64,
    message: impl Into<String>,
    data: Value,
) -> McpHttpReply {
    McpHttpReply::Json {
        body: json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": code,
                "message": message.into(),
                "data": data,
            }
        }),
        protocol_version: MCP_PROTOCOL_VERSION,
    }
}

pub(crate) fn tool_ok(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_owned());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": { "result": value },
        "isError": false,
    })
}

fn tool_err(err: &Error) -> Value {
    let recovery = err.recovery_payload();
    let text = serde_json::to_string_pretty(&recovery).unwrap_or_else(|_| "{}".to_owned());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": recovery,
        "isError": true,
    })
}

pub async fn handle_request(payload: Value, state: &ApiState, claims: &UserClaims) -> McpHttpReply {
    let Some(obj) = payload.as_object() else {
        return rpc_error(Value::Null, -32600, "Invalid request: expected JSON object");
    };
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        let id = obj.get("id").cloned().unwrap_or(Value::Null);
        return rpc_error(id, -32600, "Invalid request: jsonrpc must be '2.0'");
    }
    let Some(method) = obj
        .get("method")
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty())
    else {
        let id = obj.get("id").cloned().unwrap_or(Value::Null);
        return rpc_error(id, -32600, "Invalid request: missing method");
    };

    // Notifications omit `id` and receive HTTP 202 Accepted with an empty body.
    let Some(id) = obj.get("id").cloned() else {
        return McpHttpReply::Accepted;
    };

    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));
    match method {
        "initialize" => {
            let version = negotiate_protocol_version(&params);
            rpc_result(id, initialize_result(version, &state.app_base_url), version)
        }
        "ping" => rpc_result(id, json!({}), MCP_PROTOCOL_VERSION),
        "tools/list" => rpc_result(id, json!({ "tools": tools() }), MCP_PROTOCOL_VERSION),
        "tools/call" => handle_tool_call(id, &params, state, claims).await,
        "resources/list" => rpc_result(
            id,
            json!({ "resources": list_resources(&state.app_base_url) }),
            MCP_PROTOCOL_VERSION,
        ),
        "resources/templates/list" => {
            rpc_result(id, json!({ "resourceTemplates": [] }), MCP_PROTOCOL_VERSION)
        }
        "resources/read" => handle_resource_read(id, &params, &state.app_base_url),
        other => rpc_error(id, -32601, format!("Method not found: {other}")),
    }
}

fn handle_resource_read(id: Value, params: &Value, app_base_url: &str) -> McpHttpReply {
    let Some(uri) = params.get("uri").and_then(Value::as_str) else {
        return rpc_error(id, -32602, "resources/read requires a string 'uri'");
    };
    match read_resource(uri, app_base_url) {
        Some(result) => rpc_result(id, result, MCP_PROTOCOL_VERSION),
        None => rpc_error_with_data(
            id,
            -32002,
            format!("Resource not found: {uri}"),
            json!({ "uri": uri }),
        ),
    }
}

async fn handle_tool_call(
    id: Value,
    params: &Value,
    state: &ApiState,
    claims: &UserClaims,
) -> McpHttpReply {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return rpc_error(id, -32602, "tools/call requires a string 'name'");
    };
    let args = match params.get("arguments") {
        Some(Value::Object(map)) => map.clone(),
        Some(Value::Null) | None => Map::new(),
        Some(_) => {
            return rpc_error(id, -32602, "tools/call 'arguments' must be an object");
        }
    };
    let is_known = tools()
        .iter()
        .any(|t| t.get("name").and_then(Value::as_str) == Some(name));
    if !is_known {
        return rpc_error(id, -32602, format!("Unknown tool: {name}"));
    }

    let result = if name == "render_mp3" {
        crate::render::call(&args, state, claims).await
    } else {
        dispatch_tool(name, &args, state, claims).await.map(tool_ok)
    }
    .unwrap_or_else(|err| tool_err(&err));
    rpc_result(id, result, MCP_PROTOCOL_VERSION)
}

async fn dispatch_tool(
    name: &str,
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match name {
        "get_guide" => call_get_guide(args, &state.app_base_url),
        "get_module_reference" => call_get_module_reference(args, &state.app_base_url),
        "validate_document" => call_validate_document(args),
        "get_me" => call_get_me(state, claims).await,
        "list_categories" => call_list_categories(args, state).await,
        "list_tags" => call_list_tags(state).await,
        "list_modules" => call_list_modules(state).await,
        "list_items" => call_list_items(args, state, claims).await,
        "get_item" => call_get_item(args, state, claims).await,
        "get_item_part" => call_get_item_part(args, state, claims).await,
        _ => dispatch_write_tool(name, args, state, claims).await,
    }
}

async fn dispatch_write_tool(
    name: &str,
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match name {
        "create_item" => call_create_item(args, state, claims).await,
        "update_item" => call_update_item(args, state, claims).await,
        "delete_item" => call_delete_item(args, state, claims).await,
        "set_star" => call_set_star(args, state, claims).await,
        "manage_category" => call_manage_category(args, state, claims).await,
        "manage_tag" => call_manage_tag(args, state, claims).await,
        "manage_module" => call_manage_module(args, state, claims).await,
        other => Err(Error::BadRequest(format!("Unknown tool: {other}"))),
    }
}

// ── Tool handlers ───────────────────────────────────────────────────────────

fn call_get_guide(args: &Map<String, Value>, app_base_url: &str) -> Result<Value> {
    let topic = opt_str(args, "topic")?;
    read_guide(topic, app_base_url)
}

fn call_get_module_reference(args: &Map<String, Value>, app_base_url: &str) -> Result<Value> {
    let modules = opt_string_vec(args, "modules")?.unwrap_or_default();
    let family = opt_str(args, "family")?;
    let section = opt_str(args, "section")?;
    read_module_reference(&modules, family, section, app_base_url)
}

fn call_validate_document(args: &Map<String, Value>) -> Result<Value> {
    let text = req_str(args, "agent_text")?;
    let doc = Document::checked(text)?;
    let metrics = doc.metrics();
    let modules: Vec<_> = metrics.modules.iter().map(|s| module_badge(s)).collect();
    let sample_banks: Vec<_> = metrics.banks.iter().map(|s| bank_badge(s)).collect();
    let parts: Vec<Value> = doc
        .parts()
        .iter()
        .map(|p| json!({ "part": p.part, "kind": p.kind, "name": p.name }))
        .collect();

    Ok(json!({
        "valid": true,
        "kind": doc.kind,
        "name": doc.name,
        "modules": modules,
        "sampleBanks": sample_banks,
        "metrics": {
            "instrumentCount": metrics.instrument_count,
            "voiceCount": metrics.voice_count,
            "moduleCount": metrics.module_count,
            "wireCount": metrics.wire_count,
            "modCount": metrics.mod_count,
            "padCount": metrics.pad_count,
            "bars": metrics.bars,
            "bpm": f64::from(metrics.bpm_x100) / 100.0,
            "noteCount": metrics.note_count,
        },
        "parts": parts,
    }))
}

async fn call_get_me(state: &ApiState, claims: &UserClaims) -> Result<Value> {
    let user = state.store.upsert_user(claims).await?;
    Ok(json!({ "user": user }))
}

async fn call_list_categories(args: &Map<String, Value>, state: &ApiState) -> Result<Value> {
    let kind = opt_str(args, "kind")?;
    let categories = state.store.list_categories(kind).await?;
    Ok(json!({ "categories": categories }))
}

async fn call_list_tags(state: &ApiState) -> Result<Value> {
    let tags = state.store.list_tags().await?;
    Ok(json!({ "tags": tags }))
}

async fn call_list_modules(state: &ApiState) -> Result<Value> {
    let catalog = state.store.list_modules_catalog().await?;
    Ok(serde_json::to_value(catalog).unwrap_or_else(|_| json!({})))
}

async fn call_list_items(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let scope = opt_str(args, "scope")?.unwrap_or("all_accessible");
    let sort = opt_str(args, "sort")?.unwrap_or("featured");
    let limit = opt_i64(args, "limit")?.unwrap_or(24).clamp(1, 100);
    let offset = opt_i64(args, "offset")?.unwrap_or(0).max(0);
    let mut tags = opt_string_vec(args, "tags")?.unwrap_or_default();
    if let Some(single) = opt_str(args, "tag")? {
        tags.push(single.to_owned());
    }
    let query = CatalogListQuery {
        q: opt_str(args, "q")?.map(str::to_owned),
        kind: opt_str(args, "kind")?.map(str::to_owned),
        category: opt_str(args, "category")?.map(str::to_owned),
        tags,
        modules: opt_string_vec(args, "modules")?.unwrap_or_default(),
        generators: opt_string_vec(args, "generators")?.unwrap_or_default(),
        controls: opt_string_vec(args, "controls")?.unwrap_or_default(),
        has_control: opt_bool(args, "has_control")?,
        is_tutorial: opt_bool(args, "is_tutorial")?,
        include_tutorials: opt_bool(args, "include_tutorials")?,
        tutorial_workspace: opt_str(args, "tutorial_workspace")?.map(str::to_owned),
        module_category: opt_str(args, "module_category")?.map(str::to_owned),
        module_tag: opt_str(args, "module_tag")?.map(str::to_owned),
        bank: opt_str(args, "bank")?.map(str::to_owned),
        author: opt_str(args, "author")?.map(str::to_owned),
        scope: Some(scope.to_owned()),
        sort: sort.to_owned(),
        limit,
        offset,
    };
    let resp = state
        .store
        .list_items(&query, Some(Viewer::from_claims(claims)))
        .await?;
    let next_offset = if offset + (resp.items.len() as i64) < resp.total {
        Some(offset + (resp.items.len() as i64))
    } else {
        None
    };
    let items: Vec<Value> = resp
        .items
        .iter()
        .map(|item| item_summary_with_urls(item, &state.app_base_url))
        .collect();
    Ok(json!({
        "items": items,
        "total": resp.total,
        "limit": limit,
        "offset": offset,
        "nextOffset": next_offset,
        "facets": resp.facets,
    }))
}

async fn call_get_item(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let id_or_slug = req_str(args, "id_or_slug")?;
    let include_text = opt_bool(args, "include_text")?.unwrap_or(true);
    let viewer = Viewer::from_claims(claims);
    let detail = state
        .store
        .get_item_detail(id_or_slug, Some(viewer))
        .await?;
    let mut payload = item_detail_with_urls(&detail, &state.app_base_url);
    if include_text {
        let doc = state.store.get_document(id_or_slug, Some(viewer)).await?;
        let text = doc.text();
        payload
            .as_object_mut()
            .expect("detail object")
            .insert("agentText".into(), json!(text));
    }
    Ok(payload)
}

async fn call_get_item_part(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let id_or_slug = req_str(args, "id_or_slug")?;
    let part = req_str(args, "part")?;
    let viewer = Viewer::from_claims(claims);
    let text = state
        .store
        .get_document_text(id_or_slug, Some(part), Some(viewer))
        .await?;
    Ok(json!({
        "part": part,
        "kind": text.kind,
        "name": text.name,
        "agentText": text.agent_text,
    }))
}

async fn call_create_item(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let title = req_str(args, "title")?.to_owned();
    let agent_text = req_str(args, "agent_text")?.to_owned();
    let doc = Document::checked(&agent_text)?;
    let is_official = opt_bool(args, "is_official")?.unwrap_or(false);
    let default_vis = if is_official { "public" } else { "private" };
    let req = CreateItemRequest {
        title,
        summary: opt_str(args, "summary")?.unwrap_or("").to_owned(),
        category: opt_str(args, "category")?.unwrap_or("").to_owned(),
        audition_notes: opt_str(args, "audition_notes")?.unwrap_or("").to_owned(),
        play_hint: opt_str(args, "play_hint")?.unwrap_or("").to_owned(),
        visibility: opt_str(args, "visibility")?
            .unwrap_or(default_vis)
            .to_owned(),
        is_official,
        is_tutorial: opt_bool(args, "is_tutorial")?.unwrap_or(false),
        tutorial_workspace: opt_str(args, "tutorial_workspace")?.map(str::to_owned),
        tags: opt_string_vec(args, "tags")?.unwrap_or_default(),
        agent_text,
    };
    let created = state.store.create_item(claims, req, doc).await?;
    Ok(item_detail_with_urls(&created, &state.app_base_url))
}

async fn call_update_item(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let id_or_slug = req_str(args, "id_or_slug")?;
    let agent_text = opt_str(args, "agent_text")?.map(str::to_owned);
    let doc = agent_text.as_deref().map(Document::checked).transpose()?;
    let req = UpdateItemRequest {
        title: opt_str(args, "title")?.map(str::to_owned),
        summary: opt_str(args, "summary")?.map(str::to_owned),
        category: opt_str(args, "category")?.map(str::to_owned),
        audition_notes: opt_str(args, "audition_notes")?.map(str::to_owned),
        play_hint: opt_str(args, "play_hint")?.map(str::to_owned),
        visibility: opt_str(args, "visibility")?.map(str::to_owned),
        is_official: opt_bool(args, "is_official")?,
        is_tutorial: opt_bool(args, "is_tutorial")?,
        tutorial_workspace: opt_str(args, "tutorial_workspace")?.map(str::to_owned),
        sort_rank: opt_i16(args, "sort_rank")?,
        tags: opt_string_vec(args, "tags")?,
        agent_text,
    };
    let updated = state
        .store
        .update_item(claims, id_or_slug, req, doc)
        .await?;
    Ok(item_detail_with_urls(&updated, &state.app_base_url))
}

async fn call_delete_item(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let id_or_slug = req_str(args, "id_or_slug")?;
    let existing = state
        .store
        .get_item_detail(id_or_slug, Some(Viewer::from_claims(claims)))
        .await?;
    state.store.delete_item(claims, id_or_slug).await?;
    Ok(json!({
        "deleted": true,
        "id": existing.item.id,
        "slug": existing.item.slug,
        "title": existing.item.title,
    }))
}

async fn call_set_star(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let id_or_slug = req_str(args, "id_or_slug")?;
    let starred = req_bool(args, "starred")?;
    let res = state.store.set_star(claims, id_or_slug, starred).await?;
    Ok(serde_json::to_value(res).unwrap_or_else(|_| json!({})))
}

async fn call_manage_category(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    let action = req_str(args, "action")?;
    match action {
        "create" => {
            let req = CreateCategoryRequest {
                kind: req_str(args, "kind")?.to_owned(),
                name: req_str(args, "name")?.to_owned(),
                description: opt_str(args, "description")?.unwrap_or("").to_owned(),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let created = state.store.create_category(claims, req).await?;
            Ok(serde_json::to_value(created).unwrap_or_else(|_| json!({})))
        }
        "update" => {
            let id = req_str(args, "id")?;
            let req = UpdateCategoryRequest {
                name: opt_str(args, "name")?.map(str::to_owned),
                description: opt_str(args, "description")?.map(str::to_owned),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let updated = state.store.update_category(claims, id, req).await?;
            Ok(serde_json::to_value(updated).unwrap_or_else(|_| json!({})))
        }
        "delete" => {
            let id = req_str(args, "id")?;
            let reassign_to = opt_str(args, "reassign_to")?;
            let moved = state.store.delete_category(claims, id, reassign_to).await?;
            Ok(json!({ "deleted": true, "reassignedCount": moved }))
        }
        other => Err(Error::BadRequest(format!(
            "Unknown manage_category action '{other}'. Expected 'create', 'update', or 'delete'."
        ))),
    }
}

async fn call_manage_tag(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match req_str(args, "action")? {
        "create" => {
            let req = CreateTagRequest {
                slug: opt_str(args, "slug")?.map(str::to_owned),
                label: req_str(args, "label")?.to_owned(),
                group: req_str(args, "group")?.to_owned(),
                description: opt_str(args, "description")?.unwrap_or("").to_owned(),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let created = state.store.create_tag(claims, req).await?;
            Ok(serde_json::to_value(created).unwrap_or_else(|_| json!({})))
        }
        "update" => {
            let id = req_str(args, "id")?;
            let req = UpdateTagRequest {
                slug: opt_str(args, "slug")?.map(str::to_owned),
                label: opt_str(args, "label")?.map(str::to_owned),
                group: opt_str(args, "group")?.map(str::to_owned),
                description: opt_str(args, "description")?.map(str::to_owned),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let updated = state.store.update_tag(claims, id, req).await?;
            Ok(serde_json::to_value(updated).unwrap_or_else(|_| json!({})))
        }
        "delete" => {
            let id = req_str(args, "id")?;
            let moved = state
                .store
                .delete_tag(claims, id, opt_str(args, "reassign_to")?)
                .await?;
            Ok(json!({ "deleted": true, "reassignedCount": moved }))
        }
        other => Err(Error::BadRequest(format!(
            "Unknown manage_tag action '{other}'. Expected 'create', 'update', or 'delete'."
        ))),
    }
}

async fn call_manage_module(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match req_str(args, "action")? {
        "update_module" => {
            let slug = req_str(args, "slug")?;
            let req = UpdateModuleMetaRequest {
                category: opt_str(args, "category")?.map(str::to_owned),
                sort_order: opt_i16(args, "sort_order")?,
                tags: opt_string_vec(args, "tags")?,
            };
            let updated = state.store.update_module_meta(claims, slug, req).await?;
            Ok(serde_json::to_value(updated).unwrap_or_else(|_| json!({})))
        }
        "create_category" | "update_category" | "delete_category" => {
            call_manage_module_category(args, state, claims).await
        }
        "create_tag" | "update_tag" | "delete_tag" => {
            call_manage_module_tag(args, state, claims).await
        }
        other => Err(Error::BadRequest(format!(
            "Unknown manage_module action '{other}'"
        ))),
    }
}

async fn call_manage_module_category(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match req_str(args, "action")? {
        "create_category" => {
            let req = CreateModuleCategoryRequest {
                name: req_str(args, "name")?.to_owned(),
                description: opt_str(args, "description")?.unwrap_or("").to_owned(),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let created = state.store.create_module_category(claims, req).await?;
            Ok(serde_json::to_value(created).unwrap_or_else(|_| json!({})))
        }
        "update_category" => {
            let id = req_str(args, "id")?;
            let req = UpdateModuleCategoryRequest {
                name: opt_str(args, "name")?.map(str::to_owned),
                description: opt_str(args, "description")?.map(str::to_owned),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let updated = state.store.update_module_category(claims, id, req).await?;
            Ok(serde_json::to_value(updated).unwrap_or_else(|_| json!({})))
        }
        _ => {
            let id = req_str(args, "id")?;
            let moved = state
                .store
                .delete_module_category(claims, id, opt_str(args, "reassign_to")?)
                .await?;
            Ok(json!({ "deleted": true, "reassignedCount": moved }))
        }
    }
}

async fn call_manage_module_tag(
    args: &Map<String, Value>,
    state: &ApiState,
    claims: &UserClaims,
) -> Result<Value> {
    match req_str(args, "action")? {
        "create_tag" => {
            let req = CreateModuleTagRequest {
                slug: opt_str(args, "slug")?.map(str::to_owned),
                label: req_str(args, "label")?.to_owned(),
                description: opt_str(args, "description")?.unwrap_or("").to_owned(),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let created = state.store.create_module_tag(claims, req).await?;
            Ok(serde_json::to_value(created).unwrap_or_else(|_| json!({})))
        }
        "update_tag" => {
            let id = req_str(args, "id")?;
            let req = UpdateModuleTagRequest {
                slug: opt_str(args, "slug")?.map(str::to_owned),
                label: opt_str(args, "label")?.map(str::to_owned),
                description: opt_str(args, "description")?.map(str::to_owned),
                sort_order: opt_i16(args, "sort_order")?,
            };
            let updated = state.store.update_module_tag(claims, id, req).await?;
            Ok(serde_json::to_value(updated).unwrap_or_else(|_| json!({})))
        }
        _ => {
            let id = req_str(args, "id")?;
            let moved = state
                .store
                .delete_module_tag(claims, id, opt_str(args, "reassign_to")?)
                .await?;
            Ok(json!({ "deleted": true, "reassignedCount": moved }))
        }
    }
}

// ── Response & argument helpers ─────────────────────────────────────────────

fn item_urls(slug: &str, app_base_url: &str) -> (String, String) {
    let base = app_base_url.trim_end_matches('/');
    let seedbank = format!("{base}/seedbank/items/{slug}");
    let studio = format!("{base}/?open={slug}");
    (seedbank, studio)
}

fn item_summary_with_urls(item: &CatalogItemSummary, app_base_url: &str) -> Value {
    let mut val = serde_json::to_value(item).unwrap_or_else(|_| json!({}));
    let (seedbank_url, studio_url) = item_urls(&item.slug, app_base_url);
    if let Some(obj) = val.as_object_mut() {
        obj.insert("seedbankUrl".into(), json!(seedbank_url));
        obj.insert("studioUrl".into(), json!(studio_url));
    }
    val
}

fn item_detail_with_urls(detail: &CatalogItemDetail, app_base_url: &str) -> Value {
    let (seedbank_url, studio_url) = item_urls(&detail.item.slug, app_base_url);
    json!({
        "item": detail.item,
        "seedbankUrl": seedbank_url,
        "studioUrl": studio_url,
        "parts": detail.parts,
        "variations": detail.variations,
        "changes": detail.changes,
    })
}

fn req_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| Error::BadRequest(format!("missing required string parameter '{key}'")))
}

pub(crate) fn opt_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(Error::BadRequest(format!(
            "parameter '{key}' must be a string"
        ))),
    }
}

fn req_bool(args: &Map<String, Value>, key: &str) -> Result<bool> {
    args.get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| Error::BadRequest(format!("missing required boolean parameter '{key}'")))
}

fn opt_bool(args: &Map<String, Value>, key: &str) -> Result<Option<bool>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(Error::BadRequest(format!(
            "parameter '{key}' must be a boolean"
        ))),
    }
}

fn opt_i64(args: &Map<String, Value>, key: &str) -> Result<Option<i64>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| Error::BadRequest(format!("parameter '{key}' must be an integer"))),
    }
}

fn opt_i16(args: &Map<String, Value>, key: &str) -> Result<Option<i16>> {
    match opt_i64(args, key)? {
        None => Ok(None),
        Some(v) => i16::try_from(v)
            .map(Some)
            .map_err(|_| Error::BadRequest(format!("parameter '{key}' is out of range"))),
    }
}

fn opt_string_vec(args: &Map<String, Value>, key: &str) -> Result<Option<Vec<String>>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let s = item.as_str().ok_or_else(|| {
                    Error::BadRequest(format!("parameter '{key}' must be an array of strings"))
                })?;
                out.push(s.to_owned());
            }
            Ok(Some(out))
        }
        Some(_) => Err(Error::BadRequest(format!(
            "parameter '{key}' must be an array of strings"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn tool_definitions_satisfy_schema_and_annotation_invariants() {
        let list = tools();
        assert_eq!(list.len(), 18);

        let mut names = HashSet::new();
        for item in &list {
            let name = item["name"].as_str().expect("tool name");
            assert!(names.insert(name), "duplicate tool name {name}");
            assert!(!item["description"].as_str().unwrap_or("").is_empty());

            let schema = &item["inputSchema"];
            assert_eq!(schema["type"], "object");
            assert_eq!(schema["additionalProperties"], false);

            let ann = &item["annotations"];
            assert_eq!(ann["openWorldHint"], false);
            assert_eq!(
                ann["readOnlyHint"].as_bool(),
                Some(READ_ONLY_TOOLS.contains(&name))
            );
            assert_eq!(
                ann["destructiveHint"].as_bool(),
                Some(DELETE_TOOLS.contains(&name))
            );
        }
    }

    #[test]
    fn guide_and_module_reference_tools_return_markdown_urls_and_reject_unknowns() {
        let base = "https://voltaflora.ahara.io/";

        let overview = read_guide(None, base).expect("overview");
        assert_eq!(overview["topic"], "overview");
        assert_eq!(
            overview["url"],
            "https://voltaflora.ahara.io/agent-guide.md"
        );
        assert_eq!(
            overview["guideUrl"],
            "https://voltaflora.ahara.io/agent-guide.md"
        );
        assert_eq!(
            overview["referenceUrl"],
            "https://voltaflora.ahara.io/agent-reference.md"
        );
        assert!(
            overview["markdown"]
                .as_str()
                .unwrap()
                .contains("Voltaflora <kind> 1")
        );

        let full_guide = read_guide(Some("all"), base).expect("all");
        let full_md = full_guide["markdown"].as_str().unwrap();
        assert!(full_md.contains("(https://voltaflora.ahara.io/agent-reference.md)"));
        assert!(full_md.contains("(https://voltaflora.ahara.io/example.patch.md)"));
        assert!(full_md.contains("(https://voltaflora.ahara.io/example.project.md)"));
        assert!(full_md.contains("(https://voltaflora.ahara.io/example.rig.md)"));
        assert!(!full_md.contains("](agent-reference.md)"));
        assert!(!full_md.contains("](example.patch.md)"));
        assert!(!full_md.contains("](example.project.md)"));
        assert!(!full_md.contains("](example.rig.md)"));

        let drums = read_guide(Some("drums"), base).expect("drums");
        let drums_md = drums["markdown"].as_str().unwrap();
        for part in [
            "This is the drum machine",
            "Self-playing groove",
            "## 9. Kits",
        ] {
            assert!(drums_md.contains(part), "{part}");
        }
        assert!(!drums_md.contains("## 8. Music commands"));
        assert!(!drums_md.contains("### Scratchpad"));
        assert!(server_instructions(base).contains("drum machine"));

        let example = read_guide(Some("example_patch"), base).expect("example_patch");
        assert_eq!(
            example["url"],
            "https://voltaflora.ahara.io/example.patch.md"
        );
        let example_md = example["markdown"].as_str().unwrap();
        assert!(example_md.contains("Copper Rain"));
        assert!(example_md.contains("(https://voltaflora.ahara.io/agent-guide.md)"));
        assert!(example_md.contains("(https://voltaflora.ahara.io/agent-reference.md)"));
        assert!(!example_md.contains("](agent-guide.md)"));
        assert!(!example_md.contains("](agent-reference.md)"));

        let project_example = read_guide(Some("example_project"), base).expect("example_project");
        assert_eq!(
            project_example["url"],
            "https://voltaflora.ahara.io/example.project.md"
        );
        assert!(
            project_example["markdown"]
                .as_str()
                .unwrap()
                .contains("(https://voltaflora.ahara.io/agent-reference.md)")
        );

        let rig_example = read_guide(Some("example_rig"), base).expect("example_rig");
        assert_eq!(
            rig_example["url"],
            "https://voltaflora.ahara.io/example.rig.md"
        );
        assert!(
            rig_example["markdown"]
                .as_str()
                .unwrap()
                .contains("(https://voltaflora.ahara.io/agent-reference.md)")
        );

        assert!(read_guide(Some("nonexistent"), base).is_err());

        let index = read_module_reference(&[], None, None, base).expect("index");
        assert_eq!(
            index["referenceUrl"],
            "https://voltaflora.ahara.io/agent-reference.md"
        );
        assert_eq!(
            index["guideUrl"],
            "https://voltaflora.ahara.io/agent-guide.md"
        );
        assert!(
            index["markdown"]
                .as_str()
                .unwrap()
                .contains("Modules by purpose")
        );

        let mods = read_module_reference(&["osc".into(), "filter".into()], None, None, base)
            .expect("mods");
        assert_eq!(
            mods["referenceUrl"],
            "https://voltaflora.ahara.io/agent-reference.md"
        );
        assert_eq!(
            mods["guideUrl"],
            "https://voltaflora.ahara.io/agent-guide.md"
        );
        let md = mods["markdown"].as_str().unwrap();
        assert!(md.contains("### osc (Oscillator)"));
        assert!(md.contains("### filter (Filter)"));

        let fam = read_module_reference(&[], Some("Effects"), None, base).expect("family");
        assert_eq!(fam["family"], "Effects");
        assert_eq!(
            fam["referenceUrl"],
            "https://voltaflora.ahara.io/agent-reference.md"
        );
        assert!(fam["markdown"].as_str().unwrap().contains("### reverb"));

        assert!(read_module_reference(&["notamodule".into()], None, None, base).is_err());
        assert!(read_module_reference(&[], Some("NoSuchFamily"), None, base).is_err());
    }

    #[test]
    fn integration_guide_is_discoverable_and_matches_the_resource() {
        let base = "https://host.example/";
        let uri = "https://host.example/INTEGRATION.md";
        let tool = tools()
            .into_iter()
            .find(|t| t["name"] == "get_guide")
            .unwrap();
        assert!(
            tool["inputSchema"]["properties"]["topic"]["enum"]
                .as_array()
                .unwrap()
                .contains(&json!("integration"))
        );
        assert!(
            tool["inputSchema"]["properties"]["topic"]["enum"]
                .as_array()
                .unwrap()
                .contains(&json!("rig"))
        );
        assert!(
            tool["inputSchema"]["properties"]["topic"]["enum"]
                .as_array()
                .unwrap()
                .contains(&json!("example_rig"))
        );
        let rig_args = Map::from_iter([("topic".into(), json!("rig"))]);
        let rig_guide = call_get_guide(&rig_args, base).unwrap();
        assert_eq!(rig_guide["topic"], "rig");
        assert!(
            rig_guide["markdown"]
                .as_str()
                .unwrap()
                .starts_with("## 10. Dynamic rigs")
        );
        let example_rig_args = Map::from_iter([("topic".into(), json!("example_rig"))]);
        let example_rig = call_get_guide(&example_rig_args, base).unwrap();
        assert_eq!(example_rig["topic"], "example_rig");
        assert!(
            example_rig["markdown"]
                .as_str()
                .unwrap()
                .contains("Voltaflora project 1")
        );
        assert!(server_instructions(base).contains("topic='rig'"));
        assert!(server_instructions(base).contains("topic='example_rig'"));
        assert!(server_instructions(base).contains("modular-first"));
        assert!(
            read_guide(None, base).unwrap()["markdown"]
                .as_str()
                .unwrap()
                .contains(uri)
        );
        let args = Map::from_iter([("topic".into(), json!("integration"))]);
        let guide = call_get_guide(&args, base).unwrap();
        assert_eq!(guide["topic"], "integration");
        assert_eq!(guide["url"], uri);
        let resource = read_resource(uri, base).unwrap();
        assert_eq!(guide["markdown"], resource["contents"][0]["text"]);
        let text = guide["markdown"].as_str().unwrap();
        for entry in ["voltaflora/engine", "voltaflora/embed", "voltaflora/vite"] {
            assert!(text.contains(entry));
        }
    }

    #[test]
    fn resources_and_initialize_expose_full_doc_urls() {
        let base = "https://voltaflora.ahara.io";
        let init = initialize_result(MCP_PROTOCOL_VERSION, base);
        assert_eq!(init["capabilities"]["resources"]["subscribe"], false);
        assert_eq!(init["capabilities"]["resources"]["listChanged"], false);
        let instructions = init["instructions"].as_str().unwrap();
        assert!(instructions.contains("https://voltaflora.ahara.io/agent-guide.md"));
        assert!(instructions.contains("https://voltaflora.ahara.io/agent-reference.md"));

        let resources = list_resources(base);
        assert!(instructions.contains("topic='integration'"));
        assert!(instructions.contains("https://voltaflora.ahara.io/INTEGRATION.md"));
        let uris: Vec<&str> = resources
            .iter()
            .map(|r| r["uri"].as_str().unwrap())
            .collect();
        assert_eq!(
            uris,
            vec![
                "https://voltaflora.ahara.io/agent-guide.md",
                "https://voltaflora.ahara.io/agent-reference.md",
                "https://voltaflora.ahara.io/example.patch.md",
                "https://voltaflora.ahara.io/example.project.md",
                "https://voltaflora.ahara.io/example.rig.md",
                "https://voltaflora.ahara.io/INTEGRATION.md",
            ]
        );
        for res in &resources {
            assert_eq!(res["mimeType"], "text/markdown");
            let uri = res["uri"].as_str().unwrap();
            let read = read_resource(uri, base).expect("resource readable");
            let content = &read["contents"][0];
            assert_eq!(content["uri"], uri);
            assert_eq!(content["mimeType"], "text/markdown");
            let text = content["text"].as_str().unwrap();
            assert!(!text.is_empty());
            assert!(!text.contains("](INTEGRATION.md)"));
            assert!(!text.contains("](agent-guide.md)"));
            assert!(!text.contains("](agent-reference.md)"));
            assert!(!text.contains("](example.patch.md)"));
            assert!(!text.contains("](example.project.md)"));
            assert!(!text.contains("](example.rig.md)"));
        }

        let ref_res = read_resource("https://voltaflora.ahara.io/agent-reference.md", base)
            .expect("reference resource");
        assert!(
            ref_res["contents"][0]["text"]
                .as_str()
                .unwrap()
                .contains("(https://voltaflora.ahara.io/agent-guide.md)")
        );
        assert!(read_resource("https://voltaflora.ahara.io/unknown.md", base).is_none());
    }

    #[test]
    fn validate_document_returns_metrics_or_line_numbered_error() {
        let mut ok_args = Map::new();
        ok_args.insert(
            "agent_text".into(),
            json!("Voltaflora patch 1 \"Test\"\nVoices 4\nAdd osc\nAdd env\nAdd vca\nConnect note.Pitch to osc.Pitch\nConnect note.Gate to env.Gate\nConnect osc.Out to vca.In\nConnect env.Env to vca.CV\nConnect vca.Out to instrument\n"),
        );
        let res = call_validate_document(&ok_args).expect("valid patch");
        assert_eq!(res["valid"], true);
        assert_eq!(res["kind"], "patch");
        assert_eq!(res["metrics"]["moduleCount"], 3);

        let mut bad_args = Map::new();
        bad_args.insert(
            "agent_text".into(),
            json!("Voltaflora patch 1 \"Broken\"\nAdd bogus\n"),
        );
        let err = call_validate_document(&bad_args).expect_err("invalid patch");
        assert!(err.to_string().contains("Line 2"));

        let rig_project = "\
Voltaflora project 1 \"Rig MCP Test\"
Master volume 0.7
Active bank A

Patch \"Main\"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument

Sketch \"Main Seq\"
Tempo 120
Bars 4
Meter 4/4
Play C4 at 0 for 4

Bench drums \"fill\"
Bars 1
Meter 4/4
Pad 1 plays kick on 1/16
Hit 1 at 0

Bench sketch \"bridge\"
Tempo 150
Bars 2
Meter 4/4
Play G4 at 0 for 4

State \"drop\" {\"sequence\":\"bridge\",\"drums\":{\"beat\":\"fill\"},\"set\":{\"osc.Tune\":0.5}}
";
        let mut rig_ok = Map::new();
        rig_ok.insert("agent_text".into(), json!(rig_project));
        let rig_res = call_validate_document(&rig_ok).expect("valid rig project");
        assert_eq!(rig_res["valid"], true);
        assert_eq!(rig_res["kind"], "project");
        assert_eq!(rig_res["metrics"]["bars"], 4);
        assert_eq!(rig_res["metrics"]["bpm"], 120.0);
        assert_eq!(rig_res["metrics"]["padCount"], 0);
        let part_names: Vec<&str> = rig_res["parts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["part"].as_str().unwrap())
            .collect();
        assert_eq!(part_names, vec!["instrument-1", "sketch", "notes-1"]);

        let bad_rig = "\
Voltaflora project 1 \"Bad Rig\"
Patch \"Main\"
Add osc
Connect osc.Out to instrument
Sketch \"Seq\"
Play C4 at 0 for 4
State \"oops\" {\"transition\":\"nonexistent\"}
";
        let mut rig_bad = Map::new();
        rig_bad.insert("agent_text".into(), json!(bad_rig));
        let rig_err = call_validate_document(&rig_bad).expect_err("invalid rig project");
        assert!(rig_err.to_string().contains("Line 7"), "{rig_err}");
        assert!(
            rig_err.to_string().contains("Unknown transition"),
            "{rig_err}"
        );
    }
}
