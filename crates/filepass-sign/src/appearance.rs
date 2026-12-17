/// Escapes a string literal safely for PDF PostScript / Appearance Stream output.
pub fn pdf_escape_ascii(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        let safe = match ch {
            '\\' => "\\\\".to_string(),
            '(' => "\\(".to_string(),
            ')' => "\\)".to_string(),
            'á' => "a".to_string(),
            'Á' => "A".to_string(),
            'é' => "e".to_string(),
            'É' => "E".to_string(),
            'í' => "i".to_string(),
            'Í' => "I".to_string(),
            'ó' | 'ö' | 'ő' => "o".to_string(),
            'Ó' | 'Ö' | 'Ő' => "O".to_string(),
            'ú' | 'ü' | 'ű' => "u".to_string(),
            'Ú' | 'Ü' | 'Ű' => "U".to_string(),
            c if c.is_ascii() && !c.is_control() => c.to_string(),
            _ => "?".to_string(),
        };
        out.push_str(&safe);
    }
    out
}

/// Generates an explicit PDF `/AP /N` Form XObject stream for a WYSIWYS visual signature stamp.
pub fn build_signature_appearance_stream(
    width_pt: f64,
    height_pt: f64,
    signer_name: &str,
    cert_fingerprint_short: &str,
    level_badge: &str,
    timestamp_iso: &str,
) -> Vec<u8> {
    let w = width_pt.max(120.0);
    let h = height_pt.max(46.0);
    let safe_name = pdf_escape_ascii(signer_name);
    let safe_fp = pdf_escape_ascii(cert_fingerprint_short);
    let safe_badge = pdf_escape_ascii(level_badge);
    let safe_ts = pdf_escape_ascii(timestamp_iso);
    let content = format!(
        "q\n\
         0.96 0.98 1.00 rg\n\
         0 0 {w:.2} {h:.2} re f\n\
         0.11 0.43 0.88 RG\n\
         1.2 w\n\
         0.6 0.6 {bw:.2} {bh:.2} re S\n\
         BT\n\
         /F1 8.5 Tf\n\
         0.08 0.14 0.25 rg\n\
         8 {y1:.2} Td (SkillPass SignPass: {safe_name}) Tj\n\
         ET\n\
         BT\n\
         /F1 7.0 Tf\n\
         0.25 0.33 0.46 rg\n\
         8 {y2:.2} Td ({safe_badge} | SHA256:{safe_fp}) Tj\n\
         ET\n\
         BT\n\
         /F1 6.5 Tf\n\
         0.35 0.42 0.52 rg\n\
         8 7 Td (Signed: {safe_ts}) Tj\n\
         ET\n\
         Q\n",
        bw = (w - 1.2).max(10.0),
        bh = (h - 1.2).max(10.0),
        y1 = (h - 14.0).max(20.0),
        y2 = (h - 25.0).max(12.0),
    );
    content.into_bytes()
}
