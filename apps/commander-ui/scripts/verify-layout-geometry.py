#!/usr/bin/env python3
"""
Multi-viewport visual layout & overlap geometry detector for SkillPass Space.
Verifies across 960x700 (narrow desktop), 1280x800 (laptop), 1440x900 (desktop),
and 390x844 (mobile) in multiple languages & modules that:
  1. Zero horizontal document overflow (scrollWidth <= clientWidth)
  2. Zero .superapp-split sidebar overflow or collision into .superapp-main
  3. Zero clipped/wrapping/overlapping buttons in .app-topbar or .sp-workspace-bar
  4. Pinned workspace actions (+ New workspace / Lego) stay visible on desktop
  5. Zero uncaught pageerrors or ErrorBoundary alerts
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


GEOMETRY_AUDIT_JS = """
() => {
  const issues = [];
  const vw = document.documentElement.clientWidth;
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 2) {
    issues.push(`Document horizontal overflow: scrollWidth=${sw} > clientWidth=${vw}`);
  }

  const visibleRect = (el) => {
    if (!el) return null;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return r;
  };

  const rectsOverlap = (a, b, tol = 2) => {
    return (
      a.left < b.right - tol &&
      a.right > b.left + tol &&
      a.top < b.bottom - tol &&
      a.bottom > b.top + tol
    );
  };

  // 1. Audit .app-topbar (desktop or mobile)
  const topbar = document.querySelector(".app-topbar");
  if (topbar) {
    const tRect = visibleRect(topbar);
    if (tRect) {
      const topbarButtons = Array.from(topbar.querySelectorAll("button"))
        .map((b) => ({ el: b, r: visibleRect(b), txt: (b.innerText || b.getAttribute("aria-label") || b.title || "").trim().slice(0, 32) }))
        .filter((x) => x.r);
      for (const item of topbarButtons) {
        if (item.r.right > vw + 2) {
          issues.push(`Topbar button overflows right viewport (${Math.round(item.r.right)} > ${vw}): "${item.txt}"`);
        }
        if (item.r.height > 44) {
          issues.push(`Topbar button wrapped too tall (${Math.round(item.r.height)}px): "${item.txt}"`);
        }
        // Check text-bearing non-truncated buttons do not clip their own scrollWidth
        if (item.el.classList.contains("sp-deck-trigger-btn") || item.el.classList.contains("sp-ws-add-btn") || item.el.classList.contains("sp-ws-manage-btn")) {
          if (item.el.scrollWidth > item.el.clientWidth + 2) {
            issues.push(`Button text clipped internally (scrollWidth=${item.el.scrollWidth} > clientWidth=${item.el.clientWidth}): "${item.txt}"`);
          }
        }
      }
      for (let i = 0; i < topbarButtons.length; i++) {
        for (let j = i + 1; j < topbarButtons.length; j++) {
          const a = topbarButtons[i], b = topbarButtons[j];
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          if (rectsOverlap(a.r, b.r, 2)) {
            issues.push(`Topbar buttons overlap: "${a.txt}" vs "${b.txt}"`);
          }
        }
      }
    }
  }

  // 2. Audit Desktop Workspace Strip pinned buttons (+ New workspace, Lego) vs .sp-ws-right
  const wsBar = document.querySelector(".sp-workspace-bar");
  if (wsBar && visibleRect(wsBar)) {
    const pinned = wsBar.querySelectorAll(".sp-ws-add-btn, .sp-ws-manage-btn");
    const rightBox = visibleRect(wsBar.querySelector(".sp-ws-right"));
    for (const p of pinned) {
      const r = visibleRect(p);
      if (!r) {
        issues.push(`Pinned workspace button invisible: ${p.className}`);
        continue;
      }
      if (r.right > vw + 2) {
        issues.push(`Pinned workspace button overflows viewport (${Math.round(r.right)} > ${vw}): "${(p.innerText || "").trim()}"`);
      }
      if (p.scrollWidth > p.clientWidth + 2) {
        issues.push(`Pinned workspace button text clipped: "${(p.innerText || "").trim()}"`);
      }
      if (rightBox && rectsOverlap(r, rightBox, 1)) {
        issues.push(`Pinned workspace button "${(p.innerText || "").trim()}" overlaps .sp-ws-right`);
      }
    }
  }

  // 3. Audit .superapp-split (.superapp-sidebar vs .superapp-main)
  const splits = document.querySelectorAll(".superapp-split");
  for (const split of splits) {
    const side = split.querySelector(".superapp-sidebar");
    const main = split.querySelector(".superapp-main");
    const sr = visibleRect(side);
    const mr = visibleRect(main);
    if (sr && mr && mr.left >= sr.left + 40) {
      if (sr.right > mr.left + 2) {
        issues.push(`Sidebar intrudes into .superapp-main: sidebar.right=${Math.round(sr.right)} > main.left=${Math.round(mr.left)}`);
      }
      const sideControls = Array.from(side.querySelectorAll("button, input, select"));
      for (const c of sideControls) {
        const cr = visibleRect(c);
        if (!cr) continue;
        if (cr.right > sr.right + 2 || cr.right > mr.left + 2) {
          const label = (c.innerText || c.placeholder || c.title || c.className || "").trim().slice(0, 32);
          issues.push(`Sidebar control overflows sidebar boundary (${Math.round(cr.right)} > ${Math.round(sr.right)}): "${label}"`);
        }
      }
      // Check controls inside sidebar do not overlap each other
      const sideHeadBtns = Array.from(side.querySelectorAll(".superapp-side-head button"))
        .map((b) => ({ el: b, r: visibleRect(b), txt: (b.innerText || b.title || "").trim() }))
        .filter((x) => x.r);
      for (let i = 0; i < sideHeadBtns.length; i++) {
        for (let j = i + 1; j < sideHeadBtns.length; j++) {
          if (rectsOverlap(sideHeadBtns[i].r, sideHeadBtns[j].r, 1)) {
            issues.push(`Sidebar header buttons overlap: "${sideHeadBtns[i].txt}" vs "${sideHeadBtns[j].txt}"`);
          }
        }
      }
      // Check controls inside .superapp-main header do not overlap sidebar
      const mainBtns = Array.from(main.querySelectorAll(".superapp-header button"))
        .map((b) => ({ el: b, r: visibleRect(b), txt: (b.innerText || b.title || "").trim().slice(0, 32) }))
        .filter((x) => x.r);
      for (const mb of mainBtns) {
        if (mb.r.left < sr.right - 2) {
          issues.push(`Main header button overlaps sidebar: "${mb.txt}" (left=${Math.round(mb.r.left)} < side.right=${Math.round(sr.right)})`);
        }
      }
    }
  }

  return issues;
}
"""


def audit_page(page, errors, label: str) -> None:
    if errors:
        raise AssertionError(f"[{label}] Uncaught pageerror(s): {errors}")
    alerts = page.locator('[role="alert"]')
    if alerts.count() > 0:
        raise AssertionError(f"[{label}] ErrorBoundary alert visible: {alerts.first.inner_text()}")
    issues = page.evaluate(GEOMETRY_AUDIT_JS)
    if issues:
        raise AssertionError(f"[{label}] Layout/overlap violation(s):\n  - " + "\n  - ".join(issues))


def main() -> int:
    if not os.path.isdir(DIST_DIR):
        print(f"FAIL: dist/ missing at {DIST_DIR}. Run npm run build first.", file=sys.stderr)
        return 1

    handler = functools.partial(QuietHandler, directory=DIST_DIR)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    base_url = f"http://127.0.0.1:{port}/"
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    try:
        wait_for_server(base_url, timeout_s=10.0)
        with sync_playwright() as p:
            browser = launch_browser(p)
            try:
                desktop_viewports = [
                    (960, 700, "Narrow Desktop 960x700"),
                    (1280, 800, "Laptop 1280x800"),
                    (1440, 900, "Wide Desktop 1440x900"),
                ]
                desktop_views = ["filepass", "talkpass", "notespass", "projectpass", "drives", "copypass"]

                for lang in ("tr", "hu"):
                    for vw, vh, vp_label in desktop_viewports:
                        ctx = browser.new_context(viewport={"width": vw, "height": vh})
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
                                default: ["filepass", "talkpass", "notespass", "projectpass", "drives", "copypass"]
                            }}));
                            """
                        )
                        page.goto(base_url, wait_until="domcontentloaded")
                        page.wait_for_selector(".app-topbar", timeout=10000)
                        page.wait_for_timeout(150)

                        for app_id in desktop_views:
                            if app_id != "filepass":
                                rail_btn = page.locator(f"aside.app-rail button[data-rail-app='{app_id}']").first
                                rail_btn.click()
                                page.wait_for_timeout(180)
                            audit_page(page, errors, f"{lang} | {vp_label} | {app_id}")

                        # Also open Space Deck Drawer at this viewport & audit
                        page.locator(".sp-deck-trigger-btn").first.click()
                        page.wait_for_selector(".sp-deck-panel", timeout=5000)
                        page.wait_for_timeout(150)
                        audit_page(page, errors, f"{lang} | {vp_label} | SpaceDeck")
                        page.keyboard.press("Escape")
                        ctx.close()
                        print(f"PASS: [{lang}] {vp_label} — 6 apps + SpaceDeck (0 overlaps, 0 clipping, 0 overflow)")

                # Mobile 390x844 geometry audit (Turkish longest strings + Hungarian)
                for lang in ("tr", "hu"):
                    mctx = browser.new_context(viewport={"width": 390, "height": 844})
                    mpage = mctx.new_page()
                    merrors = []
                    mpage.on("pageerror", lambda err: merrors.append(str(err)))
                    mpage.add_init_script(
                        f"""
                        localStorage.setItem("filepass2-lang", {json.dumps(lang)});
                        localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({{
                            accepted: true,
                            terms_version: "2026.05-alpha"
                        }}));
                        """
                    )
                    mpage.goto(base_url, wait_until="domcontentloaded")
                    mpage.wait_for_selector(".app-topbar-mobile", timeout=10000)
                    mpage.wait_for_timeout(180)
                    audit_page(mpage, merrors, f"{lang} | Mobile 390x844 | filepass")

                    # Click ProjectPass (index 1), AgentPass (index 2), DrivePass (index 3) in mobile bottom nav
                    nav_btns = mpage.locator("nav.mobile-bottom-nav button")
                    for idx, name in [(1, "projectpass"), (2, "agentpass"), (3, "drives")]:
                        nav_btns.nth(idx).click()
                        mpage.wait_for_timeout(160)
                        audit_page(mpage, merrors, f"{lang} | Mobile 390x844 | {name}")
                    mctx.close()
                    print(f"PASS: [{lang}] Mobile 390x844 — 4 mobile views (0 overlaps, 0 clipping, 0 overflow)")

            finally:
                browser.close()
        print("All multi-viewport layout geometry checks passed.")
        return 0
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    sys.exit(main())
