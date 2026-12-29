use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::{ArchiveLimits, MdPass, MdPassOptions, StreamInfo, validate_url_ssrf};

fn build_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zw = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in files {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }
    buf
}

#[test]
fn converts_csv_and_tsv_to_gfm_tables() {
    let engine = MdPass::default();
    let res = engine
        .convert_bytes(b"name;role\nIstvan;Architect\nAnna;Legal\n", StreamInfo::from_ext("csv"))
        .unwrap();
    assert_eq!(res.converter, "csv_tsv");
    assert!(res.markdown.contains("| name | role |"));
    assert!(res.markdown.contains("| --- | --- |"));
    assert!(res.markdown.contains("| Istvan | Architect |"));

    let tsv = engine
        .convert_bytes(b"a\tb\n1\t2\n", StreamInfo::from_ext("tsv"))
        .unwrap();
    assert!(tsv.markdown.contains("| a | b |"));
    assert!(tsv.markdown.contains("| 1 | 2 |"));
}

#[test]
fn decodes_windows_1250_hungarian_plain_text() {
    let engine = MdPass::default();
    let (bytes, _, _) = encoding_rs::WINDOWS_1250.encode("Árvíztűrő tükörfúrógép");
    let res = engine
        .convert_bytes(&bytes, StreamInfo::from_ext("txt"))
        .unwrap();
    assert!(res.markdown.contains("Árvíztűrő tükörfúrógép"));
}

#[test]
fn converts_html_and_strips_scripts() {
    let engine = MdPass::default();
    let html = b"<!DOCTYPE html><html><head><title>Teszt Oldal</title><style>body{color:red}</style></head><body><script>alert(1)</script><h1>Fo cim</h1><p>Hello <a href='https://example.com'>vilag</a>!</p></body></html>";
    let res = engine.convert_bytes(html, StreamInfo::from_ext("html")).unwrap();
    assert_eq!(res.converter, "html");
    assert_eq!(res.title.as_deref(), Some("Teszt Oldal"));
    assert!(res.markdown.contains("Fo cim"));
    assert!(res.markdown.contains("[vilag](https://example.com)"));
    assert!(!res.markdown.contains("alert(1)"));
    assert!(!res.markdown.contains("color:red"));
}

#[test]
fn converts_wikipedia_html_body_only() {
    let engine = MdPass::default();
    let html = br#"<html><head><title>Rust - Wikipedia</title></head><body><nav>NAV_NOISE</nav><div id="mw-content-text"><div class="mw-parser-output"><p>Rust is a systems language.</p></div></div><footer>FOOTER_NOISE</footer></body></html>"#;
    let mut info = StreamInfo::from_ext("html");
    info.url = Some("https://en.wikipedia.org/wiki/Rust".into());
    let res = engine.convert_bytes(html, info).unwrap();
    assert_eq!(res.converter, "wikipedia");
    assert!(res.markdown.contains("Rust is a systems language."));
    assert!(!res.markdown.contains("NAV_NOISE"));
}

#[test]
fn converts_rss_feed_to_markdown() {
    let engine = MdPass::default();
    let rss = br#"<?xml version="1.0"?><rss version="2.0"><channel><title>SkillPass News</title><item><title>MDPass Launched</title><link>https://skillpass.space/mdpass</link><pubDate>2026-12-29</pubDate><description><![CDATA[<p>Pure <b>Rust</b> converter.</p>]]></description></item></channel></rss>"#;
    let res = engine.convert_bytes(rss, StreamInfo::from_ext("rss")).unwrap();
    assert_eq!(res.converter, "rss");
    assert!(res.markdown.contains("# SkillPass News"));
    assert!(res.markdown.contains("## [MDPass Launched](https://skillpass.space/mdpass)"));
    assert!(res.markdown.contains("Pure **Rust** converter.") || res.markdown.contains("Rust"));
}

#[test]
fn converts_docx_with_heading_table_link_and_omml() {
    let rels = br#"<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="https://skillpass.space"/></Relationships>"#;
    let doc = br#"<?xml version="1.0"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Szerzodes</w:t></w:r></w:p>
        <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Titkos</w:t></w:r><w:r><w:t> es </w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>SkillPass</w:t></w:r></w:hyperlink></w:p>
        <w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>
        <w:tbl>
          <w:tr><w:tc><w:p><w:r><w:t>Kulcs</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Ertek</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>Verzio</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2.58</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
      </w:body>
    </w:document>"#;
    let bytes = build_zip(&[
        ("word/_rels/document.xml.rels", rels),
        ("word/document.xml", doc),
    ]);
    let res = MdPass::default()
        .convert_bytes(&bytes, StreamInfo::from_ext("docx"))
        .unwrap();
    assert_eq!(res.converter, "docx");
    assert!(res.markdown.contains("# Szerzodes"));
    assert!(res.markdown.contains("**Titkos**"));
    assert!(res.markdown.contains("[SkillPass](https://skillpass.space)"));
    assert!(res.markdown.contains("\\frac{a}{b}"));
    assert!(res.markdown.contains("| Kulcs | Ertek |"));
    assert!(res.markdown.contains("| Verzio | 2.58 |"));
}

#[test]
fn converts_pptx_slides_numerically_with_speaker_notes() {
    let s1 = br#"<p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>First slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let s2 = br#"<p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let s10 = br#"<p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Tenth slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#;
    let n1 = br#"<p:notes xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note 1</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#;
    let bytes = build_zip(&[
        ("ppt/slides/slide10.xml", s10),
        ("ppt/slides/slide2.xml", s2),
        ("ppt/slides/slide1.xml", s1),
        ("ppt/notesSlides/notesSlide1.xml", n1),
    ]);
    let res = MdPass::default()
        .convert_bytes(&bytes, StreamInfo::from_ext("pptx"))
        .unwrap();
    assert_eq!(res.converter, "pptx");
    let pos2 = res.markdown.find("Second slide").unwrap();
    let pos10 = res.markdown.find("Tenth slide").unwrap();
    assert!(pos2 < pos10, "slides must be ordered numerically, not lexicographically");
    assert!(res.markdown.contains("Speaker note 1"));
}

#[test]
fn converts_odt_epub_ipynb_eml_and_rtf() {
    // ODT
    let odt_xml = br#"<office:document-content xmlns:office="x" xmlns:text="y"><office:body><office:text><text:h text:outline-level="1">ODT Title</text:h><text:p>ODT body text.</text:p></office:text></office:body></office:document-content>"#;
    let odt = build_zip(&[("content.xml", odt_xml)]);
    let r_odt = MdPass::default().convert_bytes(&odt, StreamInfo::from_ext("odt")).unwrap();
    assert!(r_odt.markdown.contains("# ODT Title"));
    assert!(r_odt.markdown.contains("ODT body text."));

    // EPUB
    let container = br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#;
    let opf = br#"<?xml version="1.0"?><package><metadata><dc:title>My Ebook</dc:title><dc:creator>Istvan</dc:creator></metadata><manifest><item id="ch1" href="ch1.xhtml"/></manifest><spine><itemref idref="ch1"/></spine></package>"#;
    let ch1 = br#"<html><body><h2>Chapter One</h2><p>Hello EPUB reader!</p></body></html>"#;
    let epub = build_zip(&[
        ("META-INF/container.xml", container),
        ("OEBPS/content.opf", opf),
        ("OEBPS/ch1.xhtml", ch1),
    ]);
    let r_epub = MdPass::default().convert_bytes(&epub, StreamInfo::from_ext("epub")).unwrap();
    assert!(r_epub.markdown.contains("# My Ebook"));
    assert!(r_epub.markdown.contains("Chapter One"));
    assert!(r_epub.markdown.contains("Hello EPUB reader!"));

    // IPYNB
    let ipynb = br##"{"metadata":{"kernelspec":{"language":"python"}},"cells":[{"cell_type":"markdown","source":["# NB Title"]},{"cell_type":"code","source":["print(42)"],"outputs":[{"output_type":"stream","text":["42\n"]}]}]}"##;
    let r_nb = MdPass::default().convert_bytes(ipynb, StreamInfo::from_ext("ipynb")).unwrap();
    assert!(r_nb.markdown.contains("# NB Title"));
    assert!(r_nb.markdown.contains("```python\nprint(42)\n```"));
    assert!(r_nb.markdown.contains("42"));

    // EML
    let eml = b"From: Alice <alice@example.com>\r\nTo: Bob <bob@example.com>\r\nSubject: Contract Review\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlease check clause 4.\r\n";
    let r_eml = MdPass::default().convert_bytes(eml, StreamInfo::from_ext("eml")).unwrap();
    assert!(r_eml.markdown.contains("# Contract Review"));
    assert!(r_eml.markdown.contains("alice@example.com"));
    assert!(r_eml.markdown.contains("Please check clause 4."));

    // RTF (with Hungarian Unicode escape \u337? -> ő)
    let rtf = br#"{\rtf1\ansi{\fonttbl{\f0 Arial;}}Hell\u337? vil\u225?g!\par Masodik sor}"#;
    let r_rtf = MdPass::default().convert_bytes(rtf, StreamInfo::from_ext("rtf")).unwrap();
    assert!(r_rtf.markdown.contains("Hellő világ!"));
    assert!(r_rtf.markdown.contains("Masodik sor"));
}

#[test]
fn converts_pdf_generated_with_lopdf() {
    use lopdf::content::{Content, Operation};
    use lopdf::{Dictionary, Document, Object, Stream, dictionary};

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let resources_id = doc.add_object(dictionary! {
        "Font" => dictionary! { "F1" => font_id },
    });
    let content = Content {
        operations: vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), 12.into()]),
            Operation::new("Td", vec![100.into(), 700.into()]),
            Operation::new(
                "Tj",
                vec![Object::string_literal("MDPass PDF extraction test content for SkillPass Space")],
            ),
            Operation::new("ET", vec![]),
        ],
    };
    let content_id = doc.add_object(Stream::new(Dictionary::new(), content.encode().unwrap()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "Contents" => content_id,
        "Resources" => resources_id,
    });
    let pages = dictionary! {
        "Type" => "Pages",
        "Kids" => vec![page_id.into()],
        "Count" => 1,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    };
    doc.objects.insert(pages_id, Object::Dictionary(pages));
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    let mut pdf_bytes = Vec::new();
    doc.save_to(&mut pdf_bytes).unwrap();

    let res = MdPass::default()
        .convert_bytes(&pdf_bytes, StreamInfo::from_ext("pdf"))
        .unwrap();
    assert_eq!(res.converter, "pdf");
    assert!(res.markdown.contains("MDPass PDF extraction test content"));
}

#[test]
fn converts_zip_recursively_and_blocks_traversal_and_bombs() {
    let zip_ok = build_zip(&[
        ("docs/a.txt", b"Hello from archive"),
        ("docs/b.csv", b"k,v\nalpha,1\n"),
    ]);
    let res = MdPass::default()
        .convert_bytes(&zip_ok, StreamInfo::from_ext("zip"))
        .unwrap();
    assert_eq!(res.converter, "zip");
    assert!(res.markdown.contains("Hello from archive"));
    assert!(res.markdown.contains("| alpha | 1 |"));

    // Path traversal rejection
    let zip_bad = build_zip(&[("../evil.txt", b"nope")]);
    let err = MdPass::default()
        .convert_bytes(&zip_bad, StreamInfo::from_ext("zip"))
        .unwrap_err();
    assert!(err.to_string().to_lowercase().contains("traversal"));

    // Ratio / size bomb rejection
    let big = vec![b'A'; 200_000];
    let zip_bomb = build_zip(&[("bomb.txt", &big)]);
    let mut opts = MdPassOptions::default();
    opts.archive_limits = ArchiveLimits {
        max_member_bytes: 50_000,
        max_total_bytes: 100_000,
        ..Default::default()
    };
    let bomb_err = MdPass::new(opts)
        .convert_bytes(&zip_bomb, StreamInfo::from_ext("zip"))
        .unwrap_err();
    assert!(bomb_err.to_string().to_lowercase().contains("limit"));
}

#[test]
fn ssrf_guard_blocks_private_and_metadata_urls() {
    assert!(validate_url_ssrf("http://127.0.0.1:8080/secret").is_err());
    assert!(validate_url_ssrf("http://localhost/admin").is_err());
    assert!(validate_url_ssrf("http://169.254.169.254/latest/meta-data/").is_err());
    assert!(validate_url_ssrf("http://10.0.0.5/internal").is_err());
    assert!(validate_url_ssrf("http://192.168.1.1/router").is_err());
    assert!(validate_url_ssrf("http://[::1]/loop").is_err());
    assert!(validate_url_ssrf("file:///etc/passwd").is_err());

    // Network off by default
    let err = MdPass::default()
        .convert_uri("https://example.com/page.html")
        .unwrap_err();
    assert!(err.to_string().contains("network access is disabled"));
}

#[test]
fn converts_png_image_metadata_offline() {
    let img = image::DynamicImage::new_rgb8(16, 12);
    let mut png_bytes = Vec::new();
    img.write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .unwrap();
    let mut info = StreamInfo::from_ext("png");
    info.filename = Some("sample.png".into());
    let res = MdPass::default().convert_bytes(&png_bytes, info).unwrap();
    assert_eq!(res.converter, "image");
    assert!(res.ocr_candidate);
    assert!(res.markdown.contains("16×12"));
}
