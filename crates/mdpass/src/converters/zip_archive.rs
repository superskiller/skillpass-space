//! Bounded recursive ZIP archive converter with ZIP-bomb & path-traversal protection.

use std::io::Cursor;
use std::path::Path;

use anyhow::Result;
use zip::ZipArchive;

use crate::limits::{LimitError, read_zip_index_bounded};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo, is_zip_magic};

pub struct ZipConverter;

impl DocumentConverter for ZipConverter {
    fn name(&self) -> &'static str {
        "zip"
    }

    fn priority(&self) -> i32 {
        800
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        info.ext_clean() == "zip"
            || info.mime_clean() == "application/zip"
            || is_zip_magic(head)
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut archive = ZipArchive::new(Cursor::new(data))?;
        let count = archive.len();
        let mut sections = vec![format!("# {}", info.display_name())];
        let mut warnings = Vec::new();
        let mut processed = 0usize;

        if !ctx.options.recurse_zip {
            let mut names = Vec::new();
            for i in 0..count {
                if let Ok(entry) = archive.by_index(i) {
                    names.push(format!("- `{}` ({} bytes)", entry.name(), entry.size()));
                }
            }
            sections.push(names.join("\n"));
            let mut res = ConversionResult::new(self.name(), sections.join("\n\n"));
            res.title = info.filename.clone();
            res.tags.push("zip".into());
            return Ok(res);
        }

        for i in 0..count {
            let (entry_name, entry_bytes, is_dir) =
                match ctx.with_budget(|b| read_zip_index_bounded(&mut archive, i, b)) {
                    Ok(v) => v,
                    Err(e) => {
                        if e.downcast_ref::<LimitError>().is_some() {
                            return Err(e);
                        }
                        warnings.push(format!("skipped entry #{i}: {e}"));
                        continue;
                    }
                };
            if is_dir || entry_name.starts_with("__MACOSX/") {
                continue;
            }
            let entry_info = StreamInfo::from_path(Path::new(&entry_name));
            match ctx.convert_nested(&entry_bytes, &entry_info) {
                Ok(child) => {
                    processed += 1;
                    sections.push(format!(
                        "## Archive Entry: {entry_name}\n\n{}",
                        child.markdown
                    ));
                }
                Err(e) => {
                    if e.downcast_ref::<LimitError>().is_some() {
                        return Err(e);
                    }
                    warnings.push(format!("skipped '{entry_name}': {e}"));
                }
            }
        }

        let mut res = ConversionResult::new(self.name(), sections.join("\n\n"));
        res.title = info.filename.clone();
        res.warnings = warnings;
        res.metadata.insert("entries_total".into(), count.to_string());
        res.metadata
            .insert("entries_converted".into(), processed.to_string());
        res.tags = vec!["zip".into(), "archive".into()];
        Ok(res)
    }
}
