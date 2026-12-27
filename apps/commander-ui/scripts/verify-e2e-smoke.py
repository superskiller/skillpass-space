#!/usr/bin/env python3
"""
Headless Chromium/Chrome Playwright E2E smoke test for SkillPass Space UI.
Verifies:
  1. Desktop (1440x900) Early Alpha Terms Gate + Language switch (HU -> EN -> HU) + Unlock
  2. Desktop (1440x900) Space Deck drawer + Marketplace tab + zero horizontal overflow
  3. Mobile (390x844) layout in English + single-row topbar + zero horizontal overflow + 0 pageerrors
"""
import functools
import http.server
import json
import os
import sys
import threading
import time
import urllib.request
from playwright.sync_api import sync_playwright

UI_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DIST_DIR = os.path.join(UI_DIR, "dist")
PHRASES_DIR = os.path.join(UI_DIR, "src", "i18n", "phrases")


def load_phrases(lang: str) -> dict:
    with open(os.path.join(PHRASES_DIR, f"{lang}.json"), "r", encoding="utf-8") as f:
        return json.load(f)


def assert_localized_shell_and_notes(browser, base_url: str, lang: str, expected_html_lang: str, expected_dir: str = "ltr") -> None:
    phrases = load_phrases(lang)
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.add_init_script(
        f"""
        localStorage.setItem("filepass2-lang", {json.dumps(lang)});
        localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({{
            accepted: true,
            terms_version: "2026.05-alpha"
        }}));
        localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify({{
            default: ["filepass", "projectpass", "notespass", "contactspass", "talkpass", "drives"]
        }}));
        """
    )
    page.goto(base_url, wait_until="domcontentloaded")
    page.wait_for_selector(".app-topbar", timeout=10000)
    page.wait_for_timeout(250)

    doc_lang = page.evaluate("document.documentElement.lang")
    assert doc_lang == expected_html_lang, f"[{lang}] Expected <html lang='{expected_html_lang}'>, got: {doc_lang}"
    doc_dir = page.evaluate("document.documentElement.dir || 'ltr'")
    assert doc_dir == expected_dir, f"[{lang}] Expected <html dir='{expected_dir}'>, got: {doc_dir}"

    # Verify Topbar + Left Rail + Widget strip localized strings (using exact phrase dictionary)
    shell_keys = ["This workspace", "Everywhere", "New workspace", "Overview"]
    body_text = page.locator("body").inner_text()
    for en_key in shell_keys:
        translated = phrases.get(en_key)
        assert translated, f"[{lang}] Missing key in phrases/{lang}.json: {en_key}"
        assert translated in body_text, (
            f"[{lang}] Expected localized shell string '{translated}' (from '{en_key}') in rendered UI"
        )

    # Open Space Deck Drawer and check localized tabs
    page.locator(".eco-brand-trigger").first.click()
    page.wait_for_selector(".sp-deck-panel", timeout=5000)
    deck_text = page.locator(".sp-deck-panel").inner_text()
    for tab_en in ["Apps & Web", "Sync & Versions", "Storage & Tokens"]:
        assert phrases[tab_en] in deck_text, (
            f"[{lang}] Expected Space Deck tab '{phrases[tab_en]}' (for '{tab_en}') in drawer"
        )
    assert "Szinkron & Verziók" not in deck_text
    # Close Space Deck Drawer via Escape
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)

    # Ensure zero Hungarian or untranslated English leaks in Topbar/Rail/Widgets
    forbidden_shell_leaks = [
        "Ez a munkatér",
        "Mindenhol",
        "Új munkatér",
        "Kapcsolat",
        "aktív átvitel",
        "kötet",
        "This workspace",
        "Everywhere",
        "New workspace",
        "active transfers",
        "Fast On-the-Fly BLAKE3",
    ]
    for leak in forbidden_shell_leaks:
        assert leak not in body_text, f"[{lang}] Untranslated shell string leaked into UI: '{leak}'"

    # Open NotesPass from the Left Rail
    notes_btn = page.locator("aside.app-rail button[data-rail-app='notespass']").first
    notes_btn.click()
    page.wait_for_selector(".keep-brand-badge", timeout=8000)
    page.wait_for_timeout(250)

    notes_text = page.locator("body").inner_text()
    placeholders = page.evaluate(
        "Array.from(document.querySelectorAll('input[placeholder], textarea[placeholder]')).map(el => el.placeholder)"
    )

    # Verify positive NotesPass translations rendered cleanly
    expected_notes_text_keys = [
        "Notes, tag studio & live ProjectPass task links",
        "Active",
        "Unfiled",
        "New folder",
        "Take a note...",
        "Sign in with SkillPass.ID to sync notes across desktop and mobile.",
    ]
    for en_key in expected_notes_text_keys:
        translated = phrases.get(en_key)
        assert translated, f"[{lang}] Missing NotesPass phrase '{en_key}'"
        assert translated in notes_text, (
            f"[{lang}] Expected translated NotesPass string '{translated}' (for '{en_key}') in rendered NotesPass view"
        )

    search_ph = phrases.get("Search notes...")
    assert search_ph and search_ph in placeholders, (
        f"[{lang}] Expected search placeholder '{search_ph}', got placeholders={placeholders}"
    )

    # Verify ZERO Hungarian or English leaks in NotesPass rendered DOM & placeholders
    forbidden_notes_leaks = [
        "Aktívak",
        "KITŰZÖTT",
        "EGYÉB JEGYZETEK",
        "Teendő",
        "Projektbe",
        "+ Feladat",
        "Új mappa",
        "Jegyzet írása...",
        "Search notes...",
        "Take a note...",
        "Notes, tag studio & live ProjectPass task links",
        "NotesPass Cloud Sync active",
        "Sync now",
        "Unfiled",
        "New folder",
        "PINNED",
        "OTHER NOTES",
        "Sign in with SkillPass.ID to sync notes across desktop and mobile.",
    ]
    for leak in forbidden_notes_leaks:
        assert leak not in notes_text, f"[{lang}] Untranslated string leaked in NotesPass text: '{leak}'"
        assert leak not in placeholders, f"[{lang}] Untranslated string leaked in NotesPass placeholder: '{leak}'"

    assert_no_alerts_or_errors(page, errors, f"Desktop {lang} NotesPass")
    overflow_lang = page.evaluate(
        "document.documentElement.scrollWidth > document.documentElement.clientWidth + 2"
    )
    assert not overflow_lang, f"[{lang}] Desktop has horizontal overflow"
    print(f"PASS: Desktop 1440x900 {lang} ({expected_html_lang}, dir={expected_dir}) Topbar, Rail & NotesPass 100% localized (0 leaks, 0 overflow)")
    ctx.close()


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def wait_for_server(url: str, timeout_s: float = 10.0) -> None:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with opener.open(url, timeout=1.5) as resp:
                if resp.status < 500:
                    return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError(f"Preview server did not start at {url} within {timeout_s}s")


def launch_browser(p):
    chrome_path = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    if os.path.exists(chrome_path):
        try:
            return p.chromium.launch(headless=True, executable_path=chrome_path)
        except Exception:
            pass
    try:
        return p.chromium.launch(headless=True, channel="chrome")
    except Exception:
        return p.chromium.launch(headless=True)


def assert_no_alerts_or_errors(page, page_errors, label: str) -> None:
    if page_errors:
        raise AssertionError(f"[{label}] Uncaught pageerror(s): {page_errors}")
    # Only fail if ErrorBoundary alert appeared (exclude intentional terms dialog)
    alerts = page.locator('[role="alert"]')
    if alerts.count() > 0:
        raise AssertionError(f"[{label}] Unexpected [role='alert'] ErrorBoundary: {alerts.first.inner_text()}")


def main() -> int:
    if not os.path.isdir(DIST_DIR):
        print(f"FAIL: dist/ missing at {DIST_DIR}. Run npm run build first.", file=sys.stderr)
        return 1

    handler = functools.partial(QuietHandler, directory=DIST_DIR)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    base_url = f"http://127.0.0.1:{port}/"
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()

    try:
        wait_for_server(base_url, timeout_s=10.0)

        with sync_playwright() as p:
            browser = launch_browser(p)
            try:
                # 1. Desktop (1440x900) Terms Gate + Language Switch + Unlock
                ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                page = ctx.new_page()
                page_errors = []
                page.on("pageerror", lambda err: page_errors.append(str(err)))

                page.goto(base_url, wait_until="domcontentloaded")
                page.wait_for_selector("#sp-terms-title", timeout=10000)
                title_hu = page.locator("#sp-terms-title").inner_text()
                assert "ÁSZF" in title_hu, f"Expected Hungarian ÁSZF title, got: {title_hu}"

                # Switch language HU -> EN via quick-language pill in EarlyAlphaTermsGate
                en_btn = page.locator(".sp-terms-top-bar .sp-terms-lang-btn").filter(has_text="English").first
                en_btn.click()
                page.wait_for_timeout(150)
                title_en = page.locator("#sp-terms-title").inner_text()
                assert "Terms of Use" in title_en, f"Expected English Terms title, got: {title_en}"
                assert page.evaluate("document.documentElement.lang").startswith("en"), (
                    f"Expected <html lang='en...'>, got: {page.evaluate('document.documentElement.lang')}"
                )

                # Accept terms and continue
                page.locator("[data-testid='terms-accept-checkbox']").check()
                continue_btn = page.locator(".sp-terms-foot button.btn-primary").last
                continue_btn.click()
                page.wait_for_selector(".app-topbar", timeout=8000)
                assert_no_alerts_or_errors(page, page_errors, "Desktop Unlock")
                print("PASS: Desktop Early Alpha Terms Gate + Language Switch + Unlock")

                # 2. Desktop Space Deck Drawer + Marketplace tab + Overflow Check
                brand_btn = page.locator(".eco-brand-trigger").first
                brand_btn.click()
                page.wait_for_selector(".sp-deck-panel", timeout=5000)
                mkt_tab = page.locator(".sp-deck-tab").filter(has_text="Marketplace").first
                mkt_tab.click()
                page.wait_for_timeout(200)
                assert page.locator(".sp-deck-lego-card").count() > 0, "Expected Marketplace cards"
                overflow_desktop = page.evaluate(
                    "document.documentElement.scrollWidth > document.documentElement.clientWidth + 2"
                )
                assert not overflow_desktop, "Desktop has horizontal overflow"
                assert_no_alerts_or_errors(page, page_errors, "Desktop Space Deck")
                print("PASS: Desktop Space Deck Drawer & Marketplace (0 overflow)")
                ctx.close()

                # 3. Mobile (390x844) Layout & English Check
                mctx = browser.new_context(viewport={"width": 390, "height": 844})
                mpage = mctx.new_page()
                m_errors = []
                mpage.on("pageerror", lambda err: m_errors.append(str(err)))
                mpage.add_init_script("""
                    localStorage.setItem("filepass2-lang", "en");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                """)
                mpage.goto(base_url, wait_until="domcontentloaded")
                mpage.wait_for_selector(".app-topbar-mobile", timeout=10000)
                mpage.wait_for_timeout(250)

                topbar_h = mpage.locator(".app-topbar-mobile").bounding_box()["height"]
                assert topbar_h <= 72, f"Mobile topbar too tall ({topbar_h}px), possible wrapping"
                overflow_mobile = mpage.evaluate(
                    "document.documentElement.scrollWidth > document.documentElement.clientWidth + 2"
                )
                assert not overflow_mobile, "Mobile 390x844 has horizontal overflow"
                doc_lang = mpage.evaluate("document.documentElement.lang")
                assert doc_lang == "en-US", f"Expected <html lang='en-US'>, got: {doc_lang}"
                assert_no_alerts_or_errors(mpage, m_errors, "Mobile 390x844")
                print("PASS: Mobile 390x844 English layout, <html lang='en-US'> & single-row topbar (0 overflow)")
                mctx.close()

                # 4. Desktop (1440x900) TR, DE, HE (RTL), AR (RTL) & JA Live Localization & NotesPass Checks
                assert_localized_shell_and_notes(browser, base_url, "tr", "tr-TR", "ltr")
                assert_localized_shell_and_notes(browser, base_url, "de", "de-DE", "ltr")
                assert_localized_shell_and_notes(browser, base_url, "he", "he-IL", "rtl")
                assert_localized_shell_and_notes(browser, base_url, "ar", "ar-SA", "rtl")
                assert_localized_shell_and_notes(browser, base_url, "ja", "ja-JP", "ltr")

                # 5. Live LanguageSwitcher check (HU -> TR via Settings -> i18n; removed from Topbar in v2.51.0)
                sctx = browser.new_context(viewport={"width": 1440, "height": 900})
                spage = sctx.new_page()
                s_errors = []
                spage.on("pageerror", lambda err: s_errors.append(str(err)))
                spage.add_init_script("""
                    localStorage.setItem("filepass2-lang", "hu");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                """)
                spage.goto(base_url, wait_until="domcontentloaded")
                spage.wait_for_selector(".app-topbar", timeout=10000)
                assert spage.locator(".app-topbar .lang-trigger").count() == 0, "Topbar LanguageSwitcher must be removed in v2.51.0"
                spage.locator("aside.app-rail button[data-rail-app='notespass']").first.click()
                spage.wait_for_selector(".keep-brand-badge", timeout=8000)
                assert "Aktívak" in spage.locator("body").inner_text()
                spage.locator("[data-testid='topbar-settings-btn']").click()
                spage.wait_for_selector(".settings-modal-wide", timeout=6000)
                spage.locator(".settings-nav-btn").filter(has_text="Nyelvek").first.click()
                spage.wait_for_selector("[data-testid='settings-lang-cards']", timeout=5000)
                spage.locator("[data-testid='settings-lang-cards'] button").filter(has_text="Türkçe").first.click()
                spage.wait_for_timeout(200)
                spage.locator("[data-testid='settings-close-btn']").click()
                spage.wait_for_timeout(150)
                assert spage.evaluate("document.documentElement.lang") == "tr-TR"
                tr_live = load_phrases("tr")
                live_body = spage.locator("body").inner_text()
                assert tr_live["Active"] in live_body and "Aktívak" not in live_body
                assert tr_live["Take a note..."] in live_body and "Jegyzet írása..." not in live_body
                assert_no_alerts_or_errors(spage, s_errors, "Live HU->TR Switch")
                print("PASS: Live Settings -> i18n language switch (HU -> TR) updates Topbar & NotesPass immediately (0 topbar lang trigger)")
                sctx.close()

                # 6. Regression test: switching workspace must NOT revert selected language back to Hungarian
                wctx = browser.new_context(viewport={"width": 1440, "height": 900})
                wpage = wctx.new_page()
                w_errors = []
                wpage.on("pageerror", lambda err: w_errors.append(str(err)))
                wpage.add_init_script("""
                    localStorage.setItem("filepass2-lang", "zh");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                """)
                # Mock daemon /api/workspaces returning workspaces whose saved .language is "hu"
                def mock_ws_route(route):
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps([
                            {
                                "id": "ws-proj",
                                "name": "Project",
                                "color": "#2563EB",
                                "language": "hu",
                                "theme": "light",
                                "left_uri": "local:///",
                                "right_uri": "local:///",
                                "installed_apps": ["dashboard", "notespass", "projectpass"],
                                "pinned_widgets": [],
                            },
                            {
                                "id": "ws-drive",
                                "name": "Drive",
                                "color": "#D97706",
                                "language": "hu",
                                "theme": "light",
                                "left_uri": "local:///",
                                "right_uri": "local:///",
                                "installed_apps": ["dashboard", "drives", "filepass"],
                                "pinned_widgets": [],
                            },
                        ]),
                    )
                wpage.route("**/api/workspaces", mock_ws_route)
                wpage.goto(base_url, wait_until="domcontentloaded")
                wpage.wait_for_selector(".app-topbar", timeout=10000)
                wpage.wait_for_timeout(400)
                assert wpage.evaluate("document.documentElement.lang") == "zh-CN"
                ws_tabs = wpage.locator(".sp-ws-tab")
                if ws_tabs.count() >= 2:
                    ws_tabs.nth(1).click()
                    wpage.wait_for_timeout(300)
                assert wpage.evaluate("document.documentElement.lang") == "zh-CN", "Workspace switch reverted language from zh-CN!"
                zh_phrases = load_phrases("zh")
                rail_text = wpage.locator("aside.app-rail").inner_text()
                assert zh_phrases["Overview"] in rail_text, "AppRail Overview label was not localized in zh!"
                ws_strip_text = wpage.locator(".sp-ws-strip").inner_text()
                assert zh_phrases["Drive"] in ws_strip_text, "Built-in Drive workspace name was not localized in zh!"
                assert_no_alerts_or_errors(wpage, w_errors, "Workspace Switch Language Persistence (zh)")
                print("PASS: Workspace switch preserves selected language (zh-CN) & localizes built-in labels")
                wctx.close()

                # 7. FilePass Dual-Pane Drag-and-Drop (Right + Left + Retina dpr=2 + no source self-highlight)
                dctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
                dpage = dctx.new_page()
                d_errors = []
                dpage.on("pageerror", lambda err: d_errors.append(str(err)))
                dpage.add_init_script("""
                    localStorage.setItem("filepass2-lang", "hu");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                    localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify({
                        default: ["dashboard", "filepass", "projectpass", "notespass", "contactspass", "talkpass"]
                    }));
                    localStorage.setItem("skillpass_last_active_app", "filepass");
                """)
                recorded_transfers = []

                def mock_dnd_workspaces(route):
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps([
                            {
                                "id": "default",
                                "name": "Project",
                                "color": "#2563EB",
                                "language": "hu",
                                "theme": "light",
                                "left_uri": "local:///Users/test/Downloads",
                                "right_uri": "local:///Users/test/Governance-ai",
                                "installed_apps": ["dashboard", "filepass", "projectpass", "notespass", "contactspass", "talkpass"],
                                "pinned_widgets": [],
                            }
                        ]),
                    )

                def mock_dnd_volumes(route):
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps([
                            {
                                "id": "vol-home",
                                "label": "Saját mappa",
                                "mount_path": "/Users/test",
                                "uri": "local:///Users/test",
                                "fs_type": "apfs",
                                "total_bytes": 500_000_000_000,
                                "available_bytes": 300_000_000_000,
                                "is_cloud": False,
                            }
                        ]),
                    )

                def mock_dnd_vfs_list(route):
                    url = route.request.url
                    is_right = "Governance-ai" in url
                    target_uri = "local:///Users/test/Governance-ai" if is_right else "local:///Users/test/Downloads"
                    entries = (
                        [
                            {
                                "name": "ai-jogi-kisokos.pdf",
                                "uri": "local:///Users/test/Governance-ai/ai-jogi-kisokos.pdf",
                                "path": "/Users/test/Governance-ai/ai-jogi-kisokos.pdf",
                                "is_dir": False,
                                "is_archive": False,
                                "size": 10_700_000,
                                "modified_ms": 1798000000000,
                                "extension": "pdf",
                                "readonly": False,
                                "badges": {"redundancy": "unknown", "copy_count": 1, "has_cloud": False, "has_ai_md": False, "has_par2": False, "is_offline": False},
                            }
                        ]
                        if is_right
                        else [
                            {
                                "name": "1-cegek.png",
                                "uri": "local:///Users/test/Downloads/1-cegek.png",
                                "path": "/Users/test/Downloads/1-cegek.png",
                                "is_dir": False,
                                "is_archive": False,
                                "size": 116_700,
                                "modified_ms": 1798000000000,
                                "extension": "png",
                                "readonly": False,
                                "badges": {"redundancy": "unknown", "copy_count": 1, "has_cloud": False, "has_ai_md": False, "has_par2": False, "is_offline": False},
                            }
                        ]
                    )
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"uri": target_uri, "parent_uri": "local:///Users/test", "entries": entries}),
                    )

                def mock_dnd_transfers(route):
                    if route.request.method == "POST":
                        body = json.loads(route.request.post_data or "{}")
                        recorded_transfers.append(body)
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({
                                "id": f"job-{len(recorded_transfers)}",
                                "mode": body.get("mode", "copy"),
                                "verify_after_copy": False,
                                "conflict_policy": "rename",
                                "status": "completed",
                                "total_files": len(body.get("sources", [])),
                                "completed_files": len(body.get("sources", [])),
                                "failed_files": 0,
                                "skipped_files": 0,
                                "total_bytes": 100,
                                "bytes_done": 100,
                                "speed_bps": 1000,
                                "created_at_ms": 1798000000000,
                            }),
                        )
                    else:
                        route.fulfill(status=200, content_type="application/json", body="[]")

                dpage.route("**/api/workspaces", mock_dnd_workspaces)
                dpage.route("**/api/volumes", mock_dnd_volumes)
                dpage.route("**/api/vfs/list*", mock_dnd_vfs_list)
                dpage.route("**/api/transfers", mock_dnd_transfers)
                dpage.goto(base_url, wait_until="domcontentloaded")
                dpage.wait_for_selector(".app-topbar", timeout=10000)
                dpage.wait_for_timeout(300)
                # Ensure FilePass view is active
                fp_left = dpage.locator('[data-filepass-pane="left"]')
                if fp_left.count() == 0:
                    rail_fp = dpage.locator('aside.app-rail button[title*="FilePass"], aside.app-rail button:has-text("FilePass")')
                    if rail_fp.count() > 0:
                        rail_fp.first.click()
                dpage.wait_for_selector('[data-filepass-pane="left"]', timeout=10000)
                dpage.wait_for_selector('[data-filepass-pane="right"]', timeout=10000)
                dpage.wait_for_timeout(500)

                # Test A: External text/uri-list drag into RIGHT pane highlights ONLY right pane & copies to right dir
                state_a = dpage.evaluate("""() => {
                    const right = document.querySelector('[data-filepass-pane="right"]');
                    const left = document.querySelector('[data-filepass-pane="left"]');
                    const dt = new DataTransfer();
                    dt.setData("text/uri-list", "file:///Users/test/Desktop/sample.pdf");
                    right.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
                    right.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
                    return {
                        leftOverlay: Boolean(left.querySelector(".pane-drop-overlay")),
                        rightOverlay: Boolean(right.querySelector(".pane-drop-overlay")),
                    };
                }""")
                dpage.wait_for_timeout(80)
                overlay_a = dpage.evaluate("""() => ({
                    leftOverlay: Boolean(document.querySelector('[data-filepass-pane="left"] .pane-drop-overlay')),
                    rightOverlay: Boolean(document.querySelector('[data-filepass-pane="right"] .pane-drop-overlay')),
                })""")
                assert overlay_a["rightOverlay"] and not overlay_a["leftOverlay"], f"Expected ONLY right drop overlay, got {overlay_a}"
                dpage.evaluate("""() => {
                    const right = document.querySelector('[data-filepass-pane="right"]');
                    const dt = new DataTransfer();
                    dt.setData("text/uri-list", "file:///Users/test/Desktop/sample.pdf");
                    right.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
                }""")
                dpage.wait_for_timeout(250)
                assert len(recorded_transfers) == 1, f"Expected 1 transfer after right drop, got {recorded_transfers}"
                assert recorded_transfers[0]["dest_dir"] == "local:///Users/test/Governance-ai", f"Wrong right dest: {recorded_transfers[0]}"
                assert recorded_transfers[0]["sources"] == ["local:///Users/test/Desktop/sample.pdf"], f"Wrong right src: {recorded_transfers[0]}"

                # Test B: External text/uri-list drag into LEFT pane highlights ONLY left pane & copies to left dir
                dpage.evaluate("""() => {
                    const left = document.querySelector('[data-filepass-pane="left"]');
                    const dt = new DataTransfer();
                    dt.setData("text/uri-list", "file:///Users/test/Desktop/left-doc.pdf");
                    left.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
                    left.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
                }""")
                dpage.wait_for_timeout(80)
                overlay_b = dpage.evaluate("""() => ({
                    leftOverlay: Boolean(document.querySelector('[data-filepass-pane="left"] .pane-drop-overlay')),
                    rightOverlay: Boolean(document.querySelector('[data-filepass-pane="right"] .pane-drop-overlay')),
                })""")
                assert overlay_b["leftOverlay"] and not overlay_b["rightOverlay"], f"Expected ONLY left drop overlay, got {overlay_b}"
                dpage.evaluate("""() => {
                    const left = document.querySelector('[data-filepass-pane="left"]');
                    const dt = new DataTransfer();
                    dt.setData("text/uri-list", "file:///Users/test/Desktop/left-doc.pdf");
                    left.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
                }""")
                dpage.wait_for_timeout(250)
                assert len(recorded_transfers) == 2, f"Expected 2 transfers after left drop, got {recorded_transfers}"
                assert recorded_transfers[1]["dest_dir"] == "local:///Users/test/Downloads", f"Wrong left dest: {recorded_transfers[1]}"

                # Test C: Internal drag from LEFT row does NOT highlight LEFT pane, highlights RIGHT pane & copies to RIGHT dir
                dpage.evaluate("""() => {
                    const row = document.querySelector('[data-filepass-pane="left"] .pane-row');
                    const left = document.querySelector('[data-filepass-pane="left"]');
                    const dt = new DataTransfer();
                    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
                    window.__spTestDt = dt;
                }""")
                dpage.wait_for_timeout(80)
                dpage.evaluate("""() => {
                    const left = document.querySelector('[data-filepass-pane="left"]');
                    left.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: window.__spTestDt }));
                    left.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__spTestDt }));
                }""")
                dpage.wait_for_timeout(80)
                overlay_c_self = dpage.evaluate("""() => ({
                    leftOverlay: Boolean(document.querySelector('[data-filepass-pane="left"] .pane-drop-overlay')),
                    rightOverlay: Boolean(document.querySelector('[data-filepass-pane="right"] .pane-drop-overlay')),
                })""")
                assert not overlay_c_self["leftOverlay"], f"Source LEFT pane must NOT show drop overlay during internal drag: {overlay_c_self}"
                dpage.evaluate("""() => {
                    const right = document.querySelector('[data-filepass-pane="right"]');
                    right.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: window.__spTestDt }));
                    right.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__spTestDt }));
                }""")
                dpage.wait_for_timeout(80)
                overlay_c_target = dpage.evaluate("""() => ({
                    leftOverlay: Boolean(document.querySelector('[data-filepass-pane="left"] .pane-drop-overlay')),
                    rightOverlay: Boolean(document.querySelector('[data-filepass-pane="right"] .pane-drop-overlay')),
                })""")
                assert overlay_c_target["rightOverlay"] and not overlay_c_target["leftOverlay"], f"Expected ONLY right overlay during internal drag: {overlay_c_target}"
                dpage.evaluate("""() => {
                    const right = document.querySelector('[data-filepass-pane="right"]');
                    right.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: window.__spTestDt }));
                    delete window.__spTestDt;
                }""")
                dpage.wait_for_timeout(250)
                assert len(recorded_transfers) == 3, f"Expected 3 transfers after internal left->right drop, got {recorded_transfers}"
                assert recorded_transfers[2]["dest_dir"] == "local:///Users/test/Governance-ai", f"Wrong internal dest: {recorded_transfers[2]}"
                assert recorded_transfers[2]["sources"] == ["local:///Users/test/Downloads/1-cegek.png"], f"Wrong internal src: {recorded_transfers[2]}"

                assert_no_alerts_or_errors(dpage, d_errors, "FilePass Dual-Pane Drag-and-Drop")
                print("PASS: FilePass dual-pane Drag-and-Drop (Right + Left + Retina dpr=2 + no self-pane highlight)")
                dctx.close()

                # 8. Super App Shell v2.51.0 (Topbar 1-8, 3-Col Deck, X-only Backdrop, Undo/Redo, Marketplace Uninstall, Chromeless WorldAtlasOfAI)
                s8ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                s8 = s8ctx.new_page()
                s8_errors = []
                s8.on("pageerror", lambda err: s8_errors.append(str(err)))
                s8.add_init_script("""
                    localStorage.setItem("filepass2-lang", "hu");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                """)
                s8.goto(base_url, wait_until="domcontentloaded")
                s8.wait_for_selector(".app-topbar", timeout=10000)
                s8.wait_for_timeout(250)

                assert s8.locator(".app-topbar .lang-trigger").count() == 0, "Topbar LanguageSwitcher must be absent"
                assert s8.locator(".app-topbar button").filter(has_text="Space Deck").count() == 0, "Right Space Deck button must be absent"

                # Open 3-col Space Deck via left switcher; verify backdrop click does NOT close it; toggle closed via left switcher
                s8.locator("[data-testid='topbar-app-switcher']").click()
                s8.wait_for_selector(".sp-deck-panel", timeout=5000)
                comp_col = s8.locator("[data-testid='space-deck-companion-col']")
                assert comp_col.is_visible(), "Expected Companion Suite column 2"
                s8.wait_for_selector("[data-testid='space-deck-companion-col'] .sp-deck-companion-card", timeout=5000)
                comp_text = comp_col.inner_text()
                assert "EverEngine" in comp_text and "SQE" in comp_text, f"Missing companion apps: {comp_text[:200]}"
                s8.mouse.click(10, 885)
                s8.wait_for_timeout(150)
                assert s8.locator(".sp-deck-panel").is_visible(), "Space Deck must NOT close on backdrop click (X/Esc/switcher only)"

                # Marketplace Lego: CopyPass shows Installed + Uninstall (NOT Install), toggles cleanly
                s8.locator(".sp-deck-tab").filter(has_text="Marketplace").first.click()
                s8.wait_for_timeout(180)
                cp_card = s8.locator(".sp-deck-lego-card").filter(has_text="CopyPass").first
                assert "Telepítve" in cp_card.inner_text(), f"Expected CopyPass Installed badge, got: {cp_card.inner_text()}"
                cp_card.locator("button").filter(has_text="Törlés a gépről").first.click()
                s8.wait_for_timeout(120)
                assert "Telepítés" in cp_card.inner_text(), "Expected CopyPass to show Install after Uninstall"
                cp_card.locator("button").filter(has_text="Telepítés").first.click()
                s8.wait_for_timeout(120)
                assert "Telepítve" in cp_card.inner_text(), "Expected CopyPass to restore Installed state"

                # Toggle closed via left topbar switcher
                s8.locator("[data-testid='topbar-app-switcher']").click()
                s8.wait_for_timeout(150)
                assert s8.locator(".sp-deck-panel").count() == 0, "Left topbar switcher must toggle Space Deck closed"

                # Undo / Redo across opened apps (FilePass -> NotesPass -> Back -> Forward)
                s8.locator("aside.app-rail button[data-rail-app='filepass']").first.click()
                s8.wait_for_selector("[data-filepass-pane='left']", timeout=8000)
                s8.locator("aside.app-rail button[data-rail-app='notespass']").first.click()
                s8.wait_for_selector(".keep-brand-badge", timeout=8000)
                s8.locator("[data-testid='topbar-history-back']").click()
                s8.wait_for_selector("[data-filepass-pane='left']", timeout=8000)
                s8.locator("[data-testid='topbar-history-forward']").click()
                s8.wait_for_selector(".keep-brand-badge", timeout=8000)

                # Shield button opens Settings -> Security tab; verify backdrop click does NOT close Settings (X only)
                s8.locator("[data-testid='topbar-security-btn']").click()
                s8.wait_for_selector("[data-testid='settings-security-panel']", timeout=6000)
                s8.mouse.click(10, 10)
                s8.wait_for_timeout(150)
                assert s8.locator(".settings-modal-wide").is_visible(), "Settings modal must NOT close on backdrop click"
                s8.locator("[data-testid='settings-close-btn']").click()
                s8.wait_for_timeout(150)
                assert s8.locator(".settings-modal-wide").count() == 0, "Settings X button must close modal"

                # WorldAtlasOfAI logo button opens chromeless WebPass with left-rail menus & zero redundant top bar
                s8.locator("[data-testid='topbar-worldatlas-btn']").click()
                s8.wait_for_selector("[data-testid='webpass-stage-chromeless']", timeout=6000)
                assert s8.locator(".sp-webpass-trustbar").count() == 0, "Chromeless WebPass must hide browser address bar"
                assert s8.locator("[data-testid='webpass-chromeless-pill']").count() == 0, "Chromeless WebPass must NOT render redundant top pill strip"
                assert s8.locator("[data-testid='rail-webpass-menu']").is_visible(), "Expected left-rail WorldAtlasOfAI menus"
                assert s8.locator("[data-testid='rail-webpass-import-btn']").is_visible(), "Expected Skill/MCP Import button inside left-rail menu"
                assert_no_alerts_or_errors(s8, s8_errors, "Super App Shell v2.51.2")
                print("PASS: Super App Shell v2.51.2 (Topbar, 3-Col Deck, X-only backdrop, Undo/Redo, Chromeless WorldAtlasOfAI w/ rail tools)")

                # Help & Support Ticket Center -> Support Ticket Project / SkillPass Space app
                support_projects = []
                support_tickets = []
                support_tasks = []

                def handle_support_api(route):
                    url = route.request.url
                    method = route.request.method
                    path = url.split("?")[0]
                    if path.endswith("/api/tickets"):
                        if method == "GET":
                            route.fulfill(status=200, content_type="application/json", body=json.dumps(support_tickets))
                            return
                        if method == "POST":
                            payload = json.loads(route.request.post_data or "{}")
                            tk = {
                                "id": f"tkt_{len(support_tickets) + 1}",
                                "title": payload.get("title", ""),
                                "category": payload.get("category", "bug"),
                                "priority": payload.get("priority", "normal"),
                                "body": payload.get("body", ""),
                                "status": "open",
                                "created_at_ms": 1798316000000,
                            }
                            support_tickets.append(tk)
                            route.fulfill(status=200, content_type="application/json", body=json.dumps(tk))
                            return
                    if path.endswith("/api/projects"):
                        if method == "GET":
                            route.fulfill(status=200, content_type="application/json", body=json.dumps(support_projects))
                            return
                        if method == "POST":
                            payload = json.loads(route.request.post_data or "{}")
                            proj = {
                                "id": f"prj_{len(support_projects) + 1}",
                                "name": payload.get("name", ""),
                                "description": payload.get("description", ""),
                                "status": "active",
                                "color": payload.get("color", "#2563eb"),
                                "tags": payload.get("tags", []),
                                "owner_email": "",
                                "client_name": "",
                                "owner_name": "",
                                "start_date": "",
                                "due_date": "",
                                "budget": "",
                                "priority": "normal",
                                "repository_url": "",
                                "members": [],
                                "parent_id": payload.get("parent_id", ""),
                                "department": payload.get("department", "support"),
                                "boards": [],
                                "created_at_ms": 1798316000000,
                                "updated_at_ms": 1798316000000,
                                "folders": [],
                                "tasks": [],
                            }
                            support_projects.append(proj)
                            route.fulfill(status=200, content_type="application/json", body=json.dumps(proj))
                            return
                    if "/api/projects/" in path and path.endswith("/tasks") and method == "POST":
                        proj_id = path.split("/api/projects/")[1].split("/tasks")[0]
                        payload = json.loads(route.request.post_data or "{}")
                        task = {
                            "id": f"tsk_{len(support_tasks) + 1}",
                            "project_id": proj_id,
                            "title": payload.get("title", ""),
                            "description": payload.get("description", ""),
                            "status": payload.get("status", "todo"),
                            "priority": payload.get("priority", "normal"),
                            "attachments": payload.get("attachments", []),
                            "source_ref": payload.get("source_ref", ""),
                        }
                        support_tasks.append(task)
                        for p_item in support_projects:
                            if p_item["id"] == proj_id:
                                p_item["tasks"].append(task)
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(task))
                        return
                    if path.endswith("/api/monitor/snapshot"):
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({
                                "os_name": "macOS",
                                "os_version": "15.2",
                                "arch": "arm64",
                                "cpu_brand": "Apple M3",
                                "cpu_physical_cores": 8,
                                "cpu_usage_pct": 18,
                                "ram_used_bytes": 8 * 1024 ** 3,
                                "ram_total_bytes": 16 * 1024 ** 3,
                                "metal_or_gpu": "Apple M3 GPU",
                            }),
                        )
                        return
                    if path.endswith("/api/cleanpass/disk-status"):
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({
                                "mount_path": "/",
                                "total_bytes": 512 * 1024 ** 3,
                                "available_bytes": 120 * 1024 ** 3,
                                "used_bytes": 392 * 1024 ** 3,
                                "used_percent": 76.5,
                                "update_cache_bytes": 0,
                                "measured_at_ms": 1798316000000,
                            }),
                        )
                        return
                    route.fulfill(status=200, content_type="application/json", body="{}")

                s8.route("**/api/**", handle_support_api)
                help_btn = s8.locator("button[title*='Súgó'], button[aria-label*='Súgó'], button[title*='Help'], button[aria-label*='Help']").first
                if help_btn.count() > 0 and help_btn.is_visible():
                    help_btn.click()
                    s8.wait_for_selector("[data-testid='help-support-modal']", timeout=6000)
                    assert s8.locator("[data-testid='help-diagnostics-card']").is_visible(), "Expected opt-in diagnostics card"
                    s8.locator("[data-testid='help-ticket-title']").fill("E2E smoke support ticket")
                    s8.locator("[data-testid='help-ticket-submit']").click()
                    s8.wait_for_selector("[data-testid='help-ticket-success']", timeout=6000)
                    assert len(support_projects) == 2, f"Expected root + subproject, got {support_projects}"
                    assert support_projects[0]["name"] == "Support Ticket Project"
                    assert support_projects[1]["name"] == "SkillPass Space app"
                    assert support_projects[1]["parent_id"] == support_projects[0]["id"]
                    assert len(support_tasks) == 1 and support_tasks[0]["source_ref"] == "support_ticket:tkt_1"
                    s8.locator("[data-testid='help-close-btn']").click()
                    s8.wait_for_timeout(120)
                    print("PASS: Help & Support Ticket Center (ScreenPass hooks, opt-in diagnostics & ProjectPass routing)")
                s8ctx.close()

                # 9. ProjectPass Multi-Harness M1 — Synchronized Decision Cards (ProjectPass <-> TalkPass)
                s9ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                s9 = s9ctx.new_page()
                s9_errors = []
                s9.on("pageerror", lambda err: s9_errors.append(str(err)))
                s9.add_init_script("""
                    localStorage.setItem("filepass2-lang", "hu");
                    localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({
                        accepted: true,
                        terms_version: "2026.05-alpha"
                    }));
                """)
                esc_state = [{
                    "id": "esc_e2e_1",
                    "project_id": "prj_m1",
                    "task_id": "tsk_m1",
                    "session_id": "sess_m1",
                    "agent_id": "agent_claude",
                    "category": "REQUIREMENT_AMBIGUITY",
                    "severity": "high",
                    "question_title": "Melyik export formátum legyen az alapértelmezett?",
                    "context_summary": "A feladat JSON és Markdown formátumot is említ.",
                    "options": [
                        {"id": "md", "label": "Markdown", "recommended": True},
                        {"id": "json", "label": "JSON"},
                    ],
                    "blocking": True,
                    "routed_to_user_id": "owner@skillpass.test",
                    "status": "pending",
                    "sla_due_at_ms": 1898316000000,
                    "created_at_ms": 1798316000000,
                    "project_name": "Harness M1 E2E",
                    "task_title": "Export specification",
                    "executor_agent_id": "agent_claude",
                }]
                resolve_calls = []
                talk_msg_card = {
                    "id": "msg_esc_1",
                    "channel_id": "ch_e2e_1",
                    "sender": "agent_claude",
                    "sender_type": "agent",
                    "kind": "escalation_card",
                    "body": json.dumps({
                        "escalation_id": "esc_e2e_1",
                        "project_id": "prj_m1",
                        "task_id": "tsk_m1",
                        "agent_id": "agent_claude",
                        "category": "REQUIREMENT_AMBIGUITY",
                        "severity": "high",
                        "question_title": esc_state[0]["question_title"],
                        "context_summary": esc_state[0]["context_summary"],
                        "options": esc_state[0]["options"],
                        "blocking": True,
                        "routed_to_user_id": "owner@skillpass.test",
                        "status": "pending",
                        "sla_due_at_ms": 1898316000000,
                    }),
                    "translated_body": "",
                    "lang": "hu",
                    "attachment_uri": "",
                    "attachment_name": "",
                    "created_at_ms": 1798316000000,
                }
                m1_projects = [{
                    "id": "prj_m1",
                    "name": "Harness M1 E2E",
                    "description": "Multi-harness escalation smoke",
                    "status": "active",
                    "color": "#2563eb",
                    "tags": [],
                    "owner_email": "owner@skillpass.test",
                    "client_name": "",
                    "owner_name": "Owner",
                    "start_date": "",
                    "due_date": "",
                    "budget": "",
                    "priority": "high",
                    "repository_url": "",
                    "members": ["Owner"],
                    "parent_id": "",
                    "department": "engineering",
                    "boards": [{
                        "id": "default",
                        "name": "Fő tábla",
                        "description": "",
                        "color": "#2563eb",
                        "columns": [
                            {"id": "todo", "name": "Teendő", "color": "#64748b", "is_done": False},
                            {"id": "in_progress", "name": "Folyamatban", "color": "#2563eb", "is_done": False},
                            {"id": "awaiting_human_decision", "name": "Emberi Döntésre Vár", "color": "#d97706", "is_done": False},
                            {"id": "review", "name": "Ellenőrzés", "color": "#7c3aed", "is_done": False},
                            {"id": "done", "name": "Kész", "color": "#16a34a", "is_done": True},
                        ],
                    }],
                    "created_at_ms": 1798316000000,
                    "updated_at_ms": 1798316000000,
                    "folders": [],
                    "tasks": [{
                        "id": "tsk_m1",
                        "project_id": "prj_m1",
                        "board_id": "default",
                        "parent_task_id": "",
                        "title": "Export specification",
                        "description": "Needs human choice",
                        "status": "awaiting_human_decision",
                        "priority": "high",
                        "assignee": "Claude Code",
                        "assignee_kind": "agent",
                        "executor_agent_id": "agent_claude",
                        "accountable_human_id": "owner@skillpass.test",
                        "due_date": "",
                        "folder_uri": "",
                        "checklist": [],
                        "attachments": [],
                        "source_ref": "",
                        "created_at_ms": 1798316000000,
                        "updated_at_ms": 1798316000000,
                    }],
                }]

                def handle_m1_api(route):
                    url = route.request.url
                    method = route.request.method
                    path = url.split("?")[0]
                    if path.endswith("/api/projects"):
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(m1_projects))
                        return
                    if path.endswith("/api/v1/escalations/mine"):
                        q = url.split("?", 1)[1] if "?" in url else ""
                        if "status=pending" in q:
                            out = [e for e in esc_state if e["status"] == "pending"]
                        else:
                            out = esc_state
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(out))
                        return
                    if path.endswith("/api/v1/escalations/esc_e2e_1/resolve") and method == "POST":
                        payload = json.loads(route.request.post_data or "{}")
                        resolve_calls.append(payload)
                        esc_state[0]["status"] = "resolved"
                        esc_state[0]["resolved_by_user_id"] = "owner@skillpass.test"
                        esc_state[0]["resolved_channel"] = payload.get("resolved_channel", "projectpass")
                        m1_projects[0]["tasks"][0]["status"] = "in_progress"
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(esc_state[0]))
                        return
                    if path.endswith("/api/talk/channels"):
                        route.fulfill(status=200, content_type="application/json", body=json.dumps([{
                            "id": "ch_e2e_1",
                            "name": "Harness M1 E2E · #Export specification",
                            "topic": "Agent task thread · tsk_m1",
                            "kind": "channel",
                            "project_id": "prj_m1",
                            "linked_folder_uri": "",
                            "participants": [],
                            "meeting_notes": "",
                            "whiteboard": [],
                            "target_type": "task_harness",
                            "target_id": "task:tsk_m1",
                            "target_label": "tsk_m1",
                            "target_meta": {},
                            "created_at_ms": 1798316000000,
                            "updated_at_ms": 1798316000000,
                        }]))
                        return
                    if path.endswith("/api/talk/channels/ch_e2e_1/messages"):
                        route.fulfill(status=200, content_type="application/json", body=json.dumps([talk_msg_card]))
                        return
                    if path.endswith("/api/talk/directory"):
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({
                            "self_identity": {"display_name": "Owner", "verified": True, "device_name": "Mac", "device_os": "macOS"},
                            "machines": [], "users": [], "agents": [],
                        }))
                        return
                    if path.endswith("/api/notes") or path.endswith("/api/contacts") or path.endswith("/api/drives") or path.endswith("/api/volumes") or path.endswith("/api/agents") or path.endswith("/api/agents/sessions") or path.endswith("/api/signpass/summary"):
                        route.fulfill(status=200, content_type="application/json", body="[]")
                        return
                    route.fulfill(status=404, content_type="application/json", body="{}")

                s9.route("**/api/**", handle_m1_api)
                s9.goto(base_url, wait_until="domcontentloaded")
                s9.wait_for_selector(".app-topbar", timeout=10000)
                s9.locator("aside.app-rail button[data-rail-app='projectpass']").first.click()
                s9.wait_for_selector("[data-testid='projectpass-my-escalations']", timeout=8000)
                card = s9.locator("[data-testid='decision-card-esc_e2e_1']").first
                assert card.is_visible(), "Expected InteractiveDecisionCard in ProjectPass"
                assert "AI-által generált" in card.inner_text(), "Expected EU AI Act Art. 50 badge"
                card.locator("[data-testid='decision-option-0']").click()
                s9.wait_for_timeout(300)
                assert len(resolve_calls) == 1 and resolve_calls[0].get("option_id") == "md", f"Expected md resolve call, got {resolve_calls}"
                # Now switch to TalkPass and verify the exact same escalation card is synchronized as resolved
                s9.locator("aside.app-rail button[data-rail-app='talkpass']").first.click()
                s9.wait_for_selector("[data-testid='decision-card-esc_e2e_1'] [data-testid='decision-resolved-badge']", timeout=8000)
                assert_no_alerts_or_errors(s9, s9_errors, "ProjectPass M1 Decision Cards")
                print("PASS: ProjectPass M1 (My Escalations, EU AI Act Art. 50 badge, CAS resolve & TalkPass sync)")
                s9ctx.close()

            finally:
                browser.close()
        print("All Playwright E2E smoke checks passed.")
        return 0
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    sys.exit(main())
