//! Jupyter Notebook (`.ipynb`) converter.

use anyhow::Result;
use serde_json::Value;

use crate::converters::normalize_blank_lines;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct IpynbConverter;

fn join_source(val: Option<&Value>) -> String {
    match val {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| v.as_str())
            .collect::<Vec<_>>()
            .join(""),
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

impl DocumentConverter for IpynbConverter {
    fn name(&self) -> &'static str {
        "ipynb"
    }

    fn priority(&self) -> i32 {
        300
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        info.ext_clean() == "ipynb" || info.mime_clean() == "application/x-ipynb+json"
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        _ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let nb: Value = serde_json::from_slice(data)?;
        let lang = nb
            .pointer("/metadata/kernelspec/language")
            .and_then(|v| v.as_str())
            .or_else(|| nb.pointer("/metadata/language_info/name").and_then(|v| v.as_str()))
            .unwrap_or("python");

        let mut parts = Vec::new();
        let mut cell_count = 0usize;
        if let Some(cells) = nb.get("cells").and_then(|v| v.as_array()) {
            for cell in cells {
                cell_count += 1;
                let ctype = cell.get("cell_type").and_then(|v| v.as_str()).unwrap_or("code");
                let src = join_source(cell.get("source"));
                match ctype {
                    "markdown" => {
                        if !src.trim().is_empty() {
                            parts.push(src.trim().to_string());
                        }
                    }
                    "raw" => {
                        if !src.trim().is_empty() {
                            parts.push(format!("```text\n{}\n```", src.trim_end()));
                        }
                    }
                    _ => {
                        if !src.trim().is_empty() {
                            parts.push(format!("```{lang}\n{}\n```", src.trim_end()));
                        }
                        if let Some(outputs) = cell.get("outputs").and_then(|v| v.as_array()) {
                            let mut out_lines = Vec::new();
                            for o in outputs.iter().take(10) {
                                let otype = o.get("output_type").and_then(|v| v.as_str()).unwrap_or("");
                                if otype == "stream" {
                                    let t = join_source(o.get("text"));
                                    if !t.trim().is_empty() {
                                        out_lines.push(t.trim_end().to_string());
                                    }
                                } else if otype == "execute_result" || otype == "display_data" {
                                    let t = join_source(o.pointer("/data/text/plain"));
                                    if !t.trim().is_empty() {
                                        out_lines.push(t.trim_end().to_string());
                                    }
                                } else if otype == "error" {
                                    let ename = o.get("ename").and_then(|v| v.as_str()).unwrap_or("Error");
                                    let evalue = o.get("evalue").and_then(|v| v.as_str()).unwrap_or("");
                                    out_lines.push(format!("{ename}: {evalue}"));
                                }
                            }
                            if !out_lines.is_empty() {
                                let joined = out_lines.join("\n");
                                let preview: String = joined.chars().take(4000).collect();
                                parts.push(format!("**Output:**\n```text\n{preview}\n```"));
                            }
                        }
                    }
                }
            }
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&parts.join("\n\n")));
        res.title = info.filename.clone();
        res.metadata.insert("language".into(), lang.into());
        res.metadata.insert("cells".into(), cell_count.to_string());
        res.tags = vec!["ipynb".into(), "notebook".into()];
        Ok(res)
    }
}
