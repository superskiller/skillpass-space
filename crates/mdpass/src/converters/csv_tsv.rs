//! CSV and TSV converter producing clean GFM Markdown tables.

use anyhow::Result;

use crate::converters::{decode_text_smart, format_gfm_table};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct CsvTsvConverter;

fn detect_delimiter(sample: &str, ext: &str) -> u8 {
    if ext == "tsv" {
        return b'\t';
    }
    let first_line = sample.lines().next().unwrap_or("");
    let tabs = first_line.matches('\t').count();
    let semis = first_line.matches(';').count();
    let commas = first_line.matches(',').count();
    if tabs > commas && tabs > semis {
        b'\t'
    } else if semis > commas {
        b';'
    } else {
        b','
    }
}

impl DocumentConverter for CsvTsvConverter {
    fn name(&self) -> &'static str {
        "csv_tsv"
    }

    fn priority(&self) -> i32 {
        400
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        matches!(ext.as_str(), "csv" | "tsv")
            || matches!(mime.as_str(), "text/csv" | "text/tab-separated-values")
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let ext = info.ext_clean();
        let text = decode_text_smart(data, info.charset.as_deref());
        let delim = detect_delimiter(&text, &ext);
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(delim)
            .has_headers(false)
            .flexible(true)
            .from_reader(text.as_bytes());
        let mut rows = Vec::new();
        for rec in rdr.records() {
            let record = rec?;
            rows.push(record.iter().map(|c| c.to_string()).collect::<Vec<_>>());
            if rows.len() > ctx.options.max_table_rows + 1 {
                break;
            }
        }
        let table_md = format_gfm_table(&rows, ctx.options.max_table_rows);
        let mut res = ConversionResult::new(self.name(), table_md);
        res.title = info.filename.clone();
        res.metadata.insert("rows".into(), rows.len().to_string());
        res.metadata
            .insert("delimiter".into(), (delim as char).to_string());
        res.tags.push(if ext == "tsv" { "tsv".into() } else { "csv".into() });
        Ok(res)
    }
}
