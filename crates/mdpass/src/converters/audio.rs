//! Audio metadata converter via `lofty` + optional local `ffmpeg`/`whisper` transcription.

use std::io::Cursor;

use anyhow::Result;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;

use crate::ocr::transcribe_audio_optional;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct AudioConverter;

const AUDIO_EXTS: &[&str] = &["mp3", "wav", "flac", "ogg", "m4a", "aac", "opus"];

impl DocumentConverter for AudioConverter {
    fn name(&self) -> &'static str {
        "audio"
    }

    fn priority(&self) -> i32 {
        510
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        AUDIO_EXTS.contains(&ext.as_str()) || mime.starts_with("audio/")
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
        let mut meta_lines = vec![
            format!("- **Format:** .{}", if ext.is_empty() { "audio" } else { &ext }),
            format!("- **Size:** {} bytes", data.len()),
        ];

        if let Ok(probe) = Probe::new(Cursor::new(data)).guess_file_type()
            && let Ok(tagged) = probe.read()
        {
            let props = tagged.properties();
            let dur = props.duration().as_secs_f64();
            if dur > 0.0 {
                meta_lines.push(format!("- **Duration:** {dur:.1}s"));
                metadata.insert("duration_secs".into(), format!("{dur:.1}"));
            }
            if let Some(br) = props.audio_bitrate() {
                meta_lines.push(format!("- **Bitrate:** {br} kbps"));
            }
            if let Some(sr) = props.sample_rate() {
                meta_lines.push(format!("- **Sample Rate:** {sr} Hz"));
            }
            if let Some(ch) = props.channels() {
                meta_lines.push(format!("- **Channels:** {ch}"));
            }
            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                if let Some(t) = tag.title() {
                    meta_lines.push(format!("- **Title:** {t}"));
                    metadata.insert("title".into(), t.to_string());
                }
                if let Some(a) = tag.artist() {
                    meta_lines.push(format!("- **Artist:** {a}"));
                    metadata.insert("artist".into(), a.to_string());
                }
                if let Some(al) = tag.album() {
                    meta_lines.push(format!("- **Album:** {al}"));
                    metadata.insert("album".into(), al.to_string());
                }
                if let Some(d) = tag.date() {
                    meta_lines.push(format!("- **Year:** {}", d.year));
                }
            }
        }

        let mut sections = vec![format!("# {name}"), meta_lines.join("\n")];
        if let Some((transcript, eng)) = transcribe_audio_optional(data, &ext, ctx.options) {
            metadata.insert("transcript_engine".into(), eng.into());
            sections.push(format!("## Audio Transcript ({eng})\n\n{transcript}"));
        } else {
            sections.push(
                "_Audio asset. Enable local transcription (`ffmpeg` + `whisper`) to transcribe speech offline._"
                    .into(),
            );
        }

        let mut res = ConversionResult::new(self.name(), sections.join("\n\n"));
        res.title = metadata.get("title").cloned().or_else(|| info.filename.clone());
        res.metadata = metadata;
        res.tags = vec!["audio".into(), "media".into()];
        Ok(res)
    }
}
