//! Image metadata (dimensions, EXIF) + optional local Tesseract / Vision LLM OCR converter.

use std::io::Cursor;

use anyhow::Result;
use exif::{In, Reader as ExifReader, Tag};

use crate::ocr::extract_image_text_optional;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct ImageConverter;

const IMG_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff", "tif", "heic"];

impl DocumentConverter for ImageConverter {
    fn name(&self) -> &'static str {
        "image"
    }

    fn priority(&self) -> i32 {
        500
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        IMG_EXTS.contains(&ext.as_str()) || mime.starts_with("image/")
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let ext = info.ext_clean();
        let name = info.display_name();
        let mut metadata = std::collections::BTreeMap::new();
        let mut meta_lines = vec![format!("- **Format:** .{}", if ext.is_empty() { "img" } else { &ext })];
        meta_lines.push(format!("- **Size:** {} bytes", data.len()));

        if let Ok(reader) = image::ImageReader::new(Cursor::new(data)).with_guessed_format()
            && let Ok((w, h)) = reader.into_dimensions()
        {
            meta_lines.push(format!("- **Dimensions:** {w}×{h}"));
            metadata.insert("width".into(), w.to_string());
            metadata.insert("height".into(), h.to_string());
        }

        // Pure-Rust EXIF metadata via `kamadak-exif`.
        if let Ok(exif_data) = ExifReader::new().read_from_container(&mut Cursor::new(data)) {
            for (tag, label) in [
                (Tag::Make, "Camera Make"),
                (Tag::Model, "Camera Model"),
                (Tag::DateTimeOriginal, "Date Taken"),
                (Tag::Orientation, "Orientation"),
                (Tag::Software, "Software"),
                (Tag::GPSLatitude, "GPS Latitude"),
                (Tag::GPSLongitude, "GPS Longitude"),
            ] {
                if let Some(field) = exif_data.get_field(tag, In::PRIMARY) {
                    let val = field.display_value().with_unit(&exif_data).to_string();
                    if !val.trim().is_empty() {
                        meta_lines.push(format!("- **{label}:** {val}"));
                        metadata.insert(label.to_ascii_lowercase().replace(' ', "_"), val);
                    }
                }
            }
        }

        let mut sections = vec![format!("# {name}"), meta_lines.join("\n")];
        let mut ocr_candidate = true;
        if let Some((txt, eng)) = extract_image_text_optional(data, &ext, ctx.options) {
            ocr_candidate = false;
            metadata.insert("ocr_engine".into(), eng.into());
            sections.push(format!("## OCR / Visual Description ({eng})\n\n{txt}"));
        } else {
            sections.push(
                "_Image asset (`ocr_candidate`). Enable local OCR (`tesseract` or Ollama Vision) to extract visible text and descriptions._"
                    .into(),
            );
        }

        let mut res = ConversionResult::new(self.name(), sections.join("\n\n"));
        res.title = info.filename.clone();
        res.metadata = metadata;
        res.ocr_candidate = ocr_candidate;
        res.tags = vec!["image_asset".into()];
        if ocr_candidate {
            res.tags.push("ocr_candidate".into());
        }
        Ok(res)
    }
}
