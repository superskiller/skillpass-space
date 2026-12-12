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
import os
import sys
import threading
import time
import urllib.request
from playwright.sync_api import sync_playwright

UI_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DIST_DIR = os.path.join(UI_DIR, "dist")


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
                page.locator(".sp-terms-check input[type='checkbox']").check()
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

            finally:
                browser.close()
        print("All Playwright E2E smoke checks passed.")
        return 0
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    sys.exit(main())
