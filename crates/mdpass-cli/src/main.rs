//! Standalone `mdpass` CLI & MCP Server (zero `filepass-*` dependency).

use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use axum::extract::Json;
use axum::routing::post;
use axum::{Router, response::IntoResponse};
use clap::{Parser, Subcommand};
use mdpass::{MdPass, MdPassOptions, StreamInfo, probe_local_backends, supported_formats};
use serde_json::{Value, json};
use walkdir::WalkDir;

#[derive(Parser, Debug)]
#[command(
    name = "mdpass",
    version,
    about = "MDPass — Pure-Rust MarkItDown document-to-Markdown CLI & MCP server"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,

    /// Input file path, URL (with --allow-network), or `-` for stdin.
    input: Option<String>,

    /// Output Markdown file path (stdout if omitted).
    #[arg(short, long)]
    output: Option<PathBuf>,

    /// Output full JSON metadata + Markdown.
    #[arg(long)]
    json: bool,

    /// File extension hint when reading from stdin (e.g. csv, html, pdf).
    #[arg(long)]
    ext: Option<String>,

    /// Enable local OCR/Vision (Tesseract / Ollama Vision).
    #[arg(long)]
    ocr: bool,

    /// Local Ollama Vision model name (e.g. qwen2.5vl:7b).
    #[arg(long)]
    vision_model: Option<String>,

    /// Ollama base URL (default: http://127.0.0.1:11434).
    #[arg(long)]
    ollama_url: Option<String>,

    /// Enable local audio transcription (requires ffmpeg + whisper).
    #[arg(long)]
    transcribe: bool,

    /// Allow SSRF-checked HTTP(S) URL fetching.
    #[arg(long)]
    allow_network: bool,

    /// Disable recursive conversion of generic ZIP entries.
    #[arg(long)]
    no_zip_recurse: bool,

    /// Maximum rows rendered per Markdown table.
    #[arg(long, default_value_t = 5000)]
    max_rows: usize,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Batch-convert a directory of documents into mirrored `.md` files.
    Batch {
        dir: PathBuf,
        #[arg(short, long)]
        output: PathBuf,
        #[arg(short, long)]
        recursive: bool,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        ocr: bool,
    },
    /// List supported formats and local OCR/audio backend availability.
    Formats {
        #[arg(long)]
        json: bool,
    },
    /// Start an MCP JSON-RPC 2.0 server over stdio or HTTP.
    Mcp {
        #[arg(long, default_value = "stdio")]
        transport: String,
        #[arg(long, default_value = "127.0.0.1:8788")]
        bind: String,
    },
}

fn build_engine(
    ocr: bool,
    vision_model: Option<String>,
    ollama_url: Option<String>,
    transcribe: bool,
    allow_network: bool,
    no_zip_recurse: bool,
    max_rows: usize,
) -> MdPass {
    MdPass::new(MdPassOptions {
        enable_ocr: ocr,
        vision_model,
        ollama_url,
        enable_audio_transcription: transcribe,
        allow_network,
        recurse_zip: !no_zip_recurse,
        max_table_rows: max_rows,
        ..Default::default()
    })
}

fn run_batch(dir: &Path, output_dir: &Path, recursive: bool, ocr: bool) -> Result<Value> {
    if !dir.is_dir() {
        anyhow::bail!("batch input is not a directory: {}", dir.display());
    }
    fs::create_dir_all(output_dir)?;
    let engine = build_engine(ocr, None, None, false, false, false, 5000);
    let walker = WalkDir::new(dir)
        .follow_links(false)
        .max_depth(if recursive { 8 } else { 1 });

    let mut converted = 0usize;
    let mut failed = 0usize;
    let mut items = Vec::new();

    for entry in walker.into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !mdpass::is_supported_extension(&ext) {
            continue;
        }
        let rel = p.strip_prefix(dir).unwrap_or(p);
        let mut out_path = output_dir.join(rel);
        let new_name = format!(
            "{}.md",
            out_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "doc".into())
        );
        out_path.set_file_name(new_name);
        if let Some(parent) = out_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        match engine.convert_path(p) {
            Ok(res) => {
                fs::write(&out_path, res.markdown.as_bytes())?;
                converted += 1;
                items.push(json!({
                    "source": p.display().to_string(),
                    "output": out_path.display().to_string(),
                    "converter": res.converter,
                    "chars": res.char_count,
                    "tokens": res.token_estimate,
                    "ocr_candidate": res.ocr_candidate
                }));
            }
            Err(e) => {
                failed += 1;
                items.push(json!({
                    "source": p.display().to_string(),
                    "error": format!("{e:#}")
                }));
            }
        }
    }

    Ok(json!({
        "ok": true,
        "converted": converted,
        "failed": failed,
        "output_dir": output_dir.display().to_string(),
        "items": items
    }))
}

pub fn mcp_tool_definitions() -> Value {
    json!({
        "tools": [
            {
                "name": "convert_to_markdown",
                "description": "Convert a local file path, file:// URI, data: URI, or (when allow_network=true) SSRF-checked HTTP(S) URL into clean Markdown via pure-Rust MDPass.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "uri": { "type": "string", "description": "File path, file:// URI, data: URI, or URL." },
                        "path": { "type": "string", "description": "Alias for uri." },
                        "enable_ocr": { "type": "boolean" },
                        "allow_network": { "type": "boolean" },
                        "vision_model": { "type": "string" }
                    }
                }
            },
            {
                "name": "mdpass_supported_formats",
                "description": "List all document formats supported by MDPass and local OCR/audio backend availability.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "mdpass_convert_batch",
                "description": "Batch-convert all supported files in a directory into mirrored `.md` files.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "dir": { "type": "string" },
                        "output_dir": { "type": "string" },
                        "recursive": { "type": "boolean" },
                        "enable_ocr": { "type": "boolean" }
                    },
                    "required": ["dir", "output_dir"]
                }
            }
        ]
    })
}

pub fn handle_mcp_request(req: &Value) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(json!({}));

    if method == "notifications/initialized" || id.is_none() {
        return None;
    }

    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "mdpass-mcp",
                "version": env!("CARGO_PKG_VERSION")
            }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(mcp_tool_definitions()),
        "tools/call" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match name {
                "convert_to_markdown" => {
                    let target = args
                        .get("uri")
                        .or_else(|| args.get("path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let enable_ocr = args.get("enable_ocr").and_then(|v| v.as_bool()).unwrap_or(false);
                    let allow_network = args.get("allow_network").and_then(|v| v.as_bool()).unwrap_or(false);
                    let vision_model = args
                        .get("vision_model")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    let engine = build_engine(enable_ocr, vision_model, None, false, allow_network, false, 5000);
                    match engine.convert_uri(target) {
                        Ok(res) => Ok(json!({
                            "content": [{ "type": "text", "text": res.markdown }],
                            "isError": false,
                            "_meta": {
                                "converter": res.converter,
                                "char_count": res.char_count,
                                "token_estimate": res.token_estimate,
                                "ocr_candidate": res.ocr_candidate
                            }
                        })),
                        Err(e) => Ok(json!({
                            "content": [{ "type": "text", "text": format!("MDPass error: {e:#}") }],
                            "isError": true
                        })),
                    }
                }
                "mdpass_supported_formats" => {
                    let payload = json!({
                        "formats": supported_formats(),
                        "local_backends": probe_local_backends()
                    });
                    Ok(json!({
                        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }],
                        "isError": false
                    }))
                }
                "mdpass_convert_batch" => {
                    let dir = args.get("dir").and_then(|v| v.as_str()).unwrap_or("");
                    let out = args.get("output_dir").and_then(|v| v.as_str()).unwrap_or("");
                    let rec = args.get("recursive").and_then(|v| v.as_bool()).unwrap_or(true);
                    let ocr = args.get("enable_ocr").and_then(|v| v.as_bool()).unwrap_or(false);
                    match run_batch(Path::new(dir), Path::new(out), rec, ocr) {
                        Ok(val) => Ok(json!({
                            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_default() }],
                            "isError": false
                        })),
                        Err(e) => Ok(json!({
                            "content": [{ "type": "text", "text": format!("MDPass batch error: {e:#}") }],
                            "isError": true
                        })),
                    }
                }
                other => Err((-32601, format!("Unknown tool: {other}"))),
            }
        }
        other => Err((-32601, format!("Method not found: {other}"))),
    };

    Some(match result {
        Ok(res) => json!({ "jsonrpc": "2.0", "id": id.unwrap(), "result": res }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id.unwrap(),
            "error": { "code": code, "message": message }
        }),
    })
}

fn run_mcp_stdio() -> Result<()> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                });
                writeln!(stdout, "{err}")?;
                stdout.flush()?;
                continue;
            }
        };
        if let Some(resp) = handle_mcp_request(&req) {
            writeln!(stdout, "{resp}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

async fn run_mcp_http(bind: &str) -> Result<()> {
    async fn mcp_post(Json(req): Json<Value>) -> impl IntoResponse {
        match handle_mcp_request(&req) {
            Some(resp) => Json(resp),
            None => Json(json!({ "ok": true })),
        }
    }
    let app = Router::new().route("/mcp", post(mcp_post));
    let listener = tokio::net::TcpListener::bind(bind).await?;
    eprintln!("MDPass MCP HTTP server listening on http://{bind}/mcp");
    axum::serve(listener, app).await?;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Some(Commands::Formats { json: as_json }) => {
            let fmts = supported_formats();
            let backends = probe_local_backends();
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "engine": "mdpass-rust",
                        "version": env!("CARGO_PKG_VERSION"),
                        "formats": fmts,
                        "local_backends": backends
                    }))?
                );
            } else {
                println!("MDPass v{} (Pure-Rust MarkItDown)", env!("CARGO_PKG_VERSION"));
                println!(
                    "Local backends: tesseract={} ffmpeg={} whisper={} pdftoppm={} textutil={}\n",
                    backends.has_tesseract,
                    backends.has_ffmpeg,
                    backends.has_whisper,
                    backends.has_pdftoppm,
                    backends.has_textutil
                );
                for f in fmts {
                    println!(
                        "{:<12} [{}] {}",
                        f.converter,
                        f.extensions.join(", "),
                        f.notes
                    );
                }
            }
            Ok(())
        }
        Some(Commands::Batch {
            dir,
            output,
            recursive,
            json: as_json,
            ocr,
        }) => {
            let summary = run_batch(&dir, &output, recursive, ocr)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&summary)?);
            } else {
                println!(
                    "Converted {} file(s) ({} failed) -> {}",
                    summary["converted"], summary["failed"], summary["output_dir"]
                );
            }
            Ok(())
        }
        Some(Commands::Mcp { transport, bind }) => match transport.as_str() {
            "stdio" => run_mcp_stdio(),
            "http" => run_mcp_http(&bind).await,
            other => anyhow::bail!("unsupported MCP transport '{other}' (use stdio or http)"),
        },
        None => {
            let input = cli
                .input
                .context("missing input path/URL/`-` (try `mdpass --help`)")?;
            let engine = build_engine(
                cli.ocr,
                cli.vision_model,
                cli.ollama_url,
                cli.transcribe,
                cli.allow_network,
                cli.no_zip_recurse,
                cli.max_rows,
            );
            let res = if input == "-" {
                let mut buf = Vec::new();
                io::stdin().read_to_end(&mut buf)?;
                let info = cli
                    .ext
                    .as_deref()
                    .map(StreamInfo::from_ext)
                    .unwrap_or_default();
                engine.convert_bytes(&buf, info)?
            } else {
                engine.convert_uri(&input)?
            };
            if let Some(out) = cli.output {
                let body = if cli.json {
                    serde_json::to_string_pretty(&res)?
                } else {
                    res.markdown
                };
                fs::write(&out, body.as_bytes())?;
            } else if cli.json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                print!("{}", res.markdown);
                if !res.markdown.ends_with('\n') {
                    println!();
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_initialize_list_and_convert_roundtrip() {
        let init = handle_mcp_request(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {}
        }))
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "mdpass-mcp");

        let list = handle_mcp_request(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "convert_to_markdown"));

        let call = handle_mcp_request(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "convert_to_markdown",
                "arguments": {
                    "uri": "data:text/csv,a,b\n1,2"
                }
            }
        }))
        .unwrap();
        assert_eq!(call["result"]["isError"], false);
        let text = call["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("| a | b |"));
        assert!(text.contains("| 1 | 2 |"));
    }

    #[test]
    fn cli_parses_single_and_mcp() {
        let cli = Cli::try_parse_from(["mdpass", "report.pdf", "--ocr", "--json"]).unwrap();
        assert_eq!(cli.input.as_deref(), Some("report.pdf"));
        assert!(cli.ocr);
        assert!(cli.json);

        let mcp = Cli::try_parse_from(["mdpass", "mcp", "--transport", "stdio"]).unwrap();
        assert!(matches!(mcp.command, Some(Commands::Mcp { .. })));
    }
}
