use anyhow::{Result, bail};
use sha2::{Digest, Sha256};

use crate::models::PdfSanitizeReport;

/// Strips/neutralizes PDF active triggers (Shadow Attack mitigation) using byte-length-preserving
/// PDF name replacement so XRef offsets remain completely intact while disarming /JS, /JavaScript,
/// /OpenAction, /AA, /Launch, /RichMedia, and /XFA payloads. Also counts incremental revisions
/// and flags missing /AP streams on /Widget annotations.
pub fn inspect_and_sanitize_pdf(pdf_bytes: &[u8]) -> Result<(Vec<u8>, PdfSanitizeReport)> {
    if pdf_bytes.len() < 8 || !pdf_bytes.starts_with(b"%PDF-") {
        bail!("Érvénytelen PDF fájl: hiányzik a %PDF- fejléc.");
    }
    let pre_sha256 = hex::encode(Sha256::digest(pdf_bytes));
    let mut out = pdf_bytes.to_vec();
    let mut stripped_tokens = Vec::new();
    let mut shadow_risks = Vec::new();

    // Exact same-length passive key replacements preserve PDF byte offsets and xref tables!
    let dangerous_keys: &[(&[u8], &[u8], &str)] = &[
        (b"/JavaScript", b"/SpNoScript", "JavaScript"),
        (b"/JS", b"/NO", "JS"),
        (b"/OpenAction", b"/SpNoAction", "OpenAction"),
        (b"/Launch", b"/SpNoLn", "Launch"),
        (b"/RichMedia", b"/SpNoMedia", "RichMedia"),
        (b"/GoToE", b"/SpNoE", "GoToE"),
        (b"/GoToR", b"/SpNoR", "GoToR"),
        (b"/XFA", b"/SpN", "XFA"),
        (b"/AA", b"/NA", "AA"),
    ];

    let mut has_js = false;
    let mut has_open_action = false;
    let mut has_aa = false;
    let mut has_launch = false;
    let mut has_xfa = false;
    let mut has_rich_media = false;

    for &(needle, replacement, label) in dangerous_keys {
        debug_assert_eq!(needle.len(), replacement.len());
        let mut idx = 0usize;
        let mut count = 0usize;
        while idx + needle.len() <= out.len() {
            if &out[idx..idx + needle.len()] == needle {
                // Ensure token boundary after PDF Name
                let after = out.get(idx + needle.len()).copied().unwrap_or(b' ');
                let is_delim = matches!(
                    after,
                    b' ' | b'\r' | b'\n' | b'\t' | b'<' | b'[' | b'/' | b'(' | b'>'
                );
                if is_delim {
                    out[idx..idx + needle.len()].copy_from_slice(replacement);
                    count += 1;
                    idx += needle.len();
                    continue;
                }
            }
            idx += 1;
        }
        if count > 0 {
            stripped_tokens.push(format!("{label} ({count}x)"));
            match label {
                "JavaScript" | "JS" => has_js = true,
                "OpenAction" => has_open_action = true,
                "AA" => has_aa = true,
                "Launch" => has_launch = true,
                "XFA" => has_xfa = true,
                "RichMedia" => has_rich_media = true,
                _ => {}
            }
        }
    }

    let has_ocg_layers = find_subslice(pdf_bytes, b"/OCProperties").is_some();
    if has_ocg_layers {
        shadow_risks.push("Optional Content Groups (/OCProperties) jelen vannak — rétegzett tartalom ellenőrzése ajánlott.".into());
    }
    let has_embedded_files = find_subslice(pdf_bytes, b"/EmbeddedFiles").is_some();
    if has_embedded_files {
        shadow_risks.push("Beágyazott melléklet (/EmbeddedFiles) észlelve.".into());
    }

    let widget_count = count_subslice(pdf_bytes, b"/Subtype /Widget")
        + count_subslice(pdf_bytes, b"/Subtype/Widget");
    let ap_count = count_subslice(pdf_bytes, b"/AP ") + count_subslice(pdf_bytes, b"/AP<<");
    let missing_ap_widgets = widget_count.saturating_sub(ap_count);
    if missing_ap_widgets > 0 {
        shadow_risks.push(format!(
            "{missing_ap_widgets} űrlapmezőnél hiányzik az explicit /AP megjelenési stream (WYSIWYS figyelmeztetés)."
        ));
    }

    let revision_count = count_subslice(pdf_bytes, b"%%EOF").max(1);
    if revision_count > 2 {
        shadow_risks.push(format!(
            "Több inkrementális revízió észlelve ({revision_count}x %%EOF) — ellenőrizd az eredeti állapotot."
        ));
    }

    let post_sha256 = hex::encode(Sha256::digest(&out));
    let report = PdfSanitizeReport {
        is_clean: stripped_tokens.is_empty() && shadow_risks.is_empty(),
        has_javascript: has_js,
        has_open_action,
        has_aa,
        has_launch,
        has_xfa,
        has_rich_media,
        has_ocg_layers,
        has_embedded_files,
        missing_ap_widgets,
        revision_count,
        stripped_tokens,
        shadow_risks,
        pre_sha256,
        post_sha256,
    };
    Ok((out, report))
}

pub fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|w| w == needle)
}

pub fn count_subslice(haystack: &[u8], needle: &[u8]) -> usize {
    if needle.is_empty() || haystack.len() < needle.len() {
        return 0;
    }
    let mut i = 0;
    let mut count = 0;
    while i + needle.len() <= haystack.len() {
        if &haystack[i..i + needle.len()] == needle {
            count += 1;
            i += needle.len();
        } else {
            i += 1;
        }
    }
    count
}
