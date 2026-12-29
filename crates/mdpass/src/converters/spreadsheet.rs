//! Multi-sheet spreadsheet converter (`.xlsx`, `.xlsm`, `.xls`, `.xlsb`, `.ods`) via `calamine`.

use std::io::Cursor;
use std::path::Path;

use anyhow::Result;
use calamine::{Data, Reader, open_workbook_auto_from_rs};
use zip::ZipArchive;

use crate::converters::format_gfm_table;
use crate::limits::read_zip_entry_bounded;
use crate::ocr::extract_image_text_optional;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct SpreadsheetConverter;

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#{e:?}"),
    }
}

impl DocumentConverter for SpreadsheetConverter {
    fn name(&self) -> &'static str {
        "spreadsheet"
    }

    fn priority(&self) -> i32 {
        120
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        matches!(ext.as_str(), "xlsx" | "xlsm" | "xls" | "xlsb" | "ods")
            || matches!(
                mime.as_str(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    | "application/vnd.ms-excel"
                    | "application/vnd.ms-excel.sheet.binary.macroenabled.12"
                    | "application/vnd.oasis.opendocument.spreadsheet"
            )
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut workbook = open_workbook_auto_from_rs(Cursor::new(data))?;
        let sheet_names = workbook.sheet_names();
        let mut sections = Vec::new();
        let mut sheet_count = 0usize;

        for name in sheet_names {
            let Ok(range) = workbook.worksheet_range(&name) else {
                continue;
            };
            let mut rows = Vec::new();
            for row in range.rows() {
                let cells: Vec<String> = row.iter().map(cell_to_string).collect();
                if cells.iter().any(|c| !c.trim().is_empty()) {
                    rows.push(cells);
                }
                if rows.len() > ctx.options.max_table_rows + 1 {
                    break;
                }
            }
            if !rows.is_empty() {
                sheet_count += 1;
                let tbl = format_gfm_table(&rows, ctx.options.max_table_rows);
                sections.push(format!("## {name}\n\n{tbl}"));
            }
        }

        let mut warnings = Vec::new();
        let ext = info.ext_clean();
        if matches!(ext.as_str(), "xlsx" | "xlsm")
            && let Ok(mut archive) = ZipArchive::new(Cursor::new(data))
        {
            let mut media: Vec<String> = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("xl/media/") && !n.ends_with('/'))
                .collect();
            media.sort();
            if ctx.options.enable_ocr {
                for mname in media.into_iter().take(20) {
                    if let Ok(bytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &mname, b)) {
                        let mext = Path::new(&mname)
                            .extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or("png");
                        if let Some((txt, eng)) = extract_image_text_optional(&bytes, mext, ctx.options) {
                            sections.push(format!("### Embedded Image: `{mname}` ({eng})\n\n{txt}"));
                        }
                    }
                }
            } else if !media.is_empty() {
                warnings.push(format!(
                    "Spreadsheet contains {} embedded image(s); enable OCR to extract text from them",
                    media.len()
                ));
            }
        }

        let md = if sections.is_empty() {
            format!("# {}\n\n_Empty spreadsheet._", info.display_name())
        } else {
            sections.join("\n\n")
        };

        let mut res = ConversionResult::new(self.name(), md);
        res.title = info.filename.clone();
        res.metadata.insert("sheets".into(), sheet_count.to_string());
        res.warnings = warnings;
        res.tags = vec![
            if ext.is_empty() { "spreadsheet".into() } else { ext },
            "spreadsheet".into(),
            "office_doc".into(),
        ];
        Ok(res)
    }
}
