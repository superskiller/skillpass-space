#!/usr/bin/env python3
"""
Multi-viewport visual layout & overlap geometry detector for SkillPass Space.
Verifies across 960x700 (narrow desktop), 1280x800 (laptop), 1440x900 (desktop),
360x800 (small Android), and 390x844 (mobile) in multiple languages & modules that:
  1. Zero horizontal document overflow (scrollWidth <= clientWidth)
  2. Zero .superapp-split sidebar overflow or collision into .superapp-main
  3. Zero clipped/wrapping/overlapping buttons in .app-topbar or .sp-workspace-bar
  4. Pinned workspace actions (+ New workspace / Lego) stay visible on desktop
  5. Bottom nav flushness (no double safe-area gap below nav) on mobile
  6. Toast clearance above mobile bottom nav and action bars
  7. Modal/drawer right-edge clipping containment on mobile
  8. Mobile top chrome height budget (<= 38% viewport height)
  9. Master/detail split sanity (no simultaneous stacked sidebar + main crush)
  10. Zero uncaught pageerrors or ErrorBoundary alerts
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
  const vh = window.innerHeight || document.documentElement.clientHeight;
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

  // 2.5 Audit .app-rail anti-collapse on desktop (flex-shrink: 0 on .rail-ws-pill & .rail-btn)
  if (vw >= 768) {
    const rail = document.querySelector(".app-rail");
    if (rail && visibleRect(rail)) {
      const wsPill = rail.querySelector(".rail-ws-pill");
      const wsPillRect = visibleRect(wsPill);
      if (wsPill && wsPillRect) {
        if (wsPillRect.height < 40) {
          issues.push(`AppRail workspace pill collapsed vertically (${Math.round(wsPillRect.height)}px < 40px)`);
        }
        if (wsPill.scrollHeight > wsPill.clientHeight + 2) {
          issues.push(`AppRail workspace pill clipped vertically (scrollHeight=${wsPill.scrollHeight} > clientHeight=${wsPill.clientHeight})`);
        }
      }
      const railBtns = rail.querySelectorAll(".rail-btn");
      for (const rb of railBtns) {
        const rr = visibleRect(rb);
        if (!rr) continue;
        if (rr.height < 36) {
          const lbl = (rb.innerText || rb.title || "").trim().slice(0, 24);
          issues.push(`AppRail button collapsed vertically (${Math.round(rr.height)}px < 36px): "${lbl}"`);
        }
      }
      // Dead-center icon geometry invariant: SVG center must stay within 1.2px of badge center
      const badges = rail.querySelectorAll(".sp-app-icon-badge, .sp-rail-footer-ico");
      for (const badge of badges) {
        const br = visibleRect(badge);
        if (!br) continue;
        const svg = badge.querySelector("svg");
        const sr = visibleRect(svg);
        if (!sr) continue;
        const dx = Math.abs((br.left + br.width / 2) - (sr.left + sr.width / 2));
        const dy = Math.abs((br.top + br.height / 2) - (sr.top + sr.height / 2));
        if (dx > 1.2 || dy > 1.2) {
          issues.push(`AppRail icon off-center in box (dx=${dx.toFixed(2)}px, dy=${dy.toFixed(2)}px)`);
        }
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
    if (vw < 768 && split.classList.contains("is-mobile") && sr && mr) {
      issues.push(`Mobile Master/Detail split shows both sidebar and main simultaneously at vw=${vw}`);
    }
  }

  if (vw < 768) {
    // 5. Bottom nav flushness (no gap under mobile bottom nav)
    const bottomNav = document.querySelector("nav.mobile-bottom-nav");
    const bRect = visibleRect(bottomNav);
    if (bRect) {
      if (vh - bRect.bottom > 4) {
        issues.push(`Bottom nav not flush to viewport bottom (gap=${Math.round(vh - bRect.bottom)}px)`);
      }
      if (bRect.right > vw + 2) {
        issues.push(`Bottom nav overflows right viewport (${Math.round(bRect.right)} > ${vw})`);
      }
    }

    // 6. Toast clearance above bottom nav & action bar
    const toast = document.querySelector(".toast-pill");
    const tRect = visibleRect(toast);
    if (tRect) {
      if (bRect && rectsOverlap(tRect, bRect, 0)) {
        issues.push(`Mobile toast overlaps .mobile-bottom-nav`);
      }
      const actBar = visibleRect(document.querySelector(".mobile-action-bar"));
      if (actBar && rectsOverlap(tRect, actBar, 0)) {
        issues.push(`Mobile toast overlaps .mobile-action-bar`);
      }
    }

    // 7. Modal right-edge clipping containment
    for (const modal of document.querySelectorAll(".modal-box")) {
      const mRect = visibleRect(modal);
      if (!mRect) continue;
      if (mRect.right > vw + 2) {
        issues.push(`Modal overflows right viewport (${Math.round(mRect.right)} > ${vw})`);
      }
      for (const ctrl of modal.querySelectorAll("input, select, button, textarea")) {
        const cr = visibleRect(ctrl);
        if (!cr) continue;
        if (cr.right > Math.min(vw, mRect.right) + 2) {
          const lbl = (ctrl.innerText || ctrl.placeholder || ctrl.title || ctrl.tagName).trim().slice(0, 32);
          issues.push(`Modal control clips right edge (${Math.round(cr.right)} > ${Math.round(Math.min(vw, mRect.right))}): "${lbl}"`);
        }
      }
    }

    // 8. Top chrome height budget on mobile FilePass list view
    const paneList = visibleRect(document.querySelector(".pane-active .file-list"));
    if (paneList && paneList.top > vh * 0.38) {
      issues.push(`Mobile top chrome too tall: file list starts at y=${Math.round(paneList.top)} (> ${Math.round(vh * 0.38)}px)`);
    }
  }

  // 9. Card-child right-edge overflow guardrail (Design Kit v4)
  const cards = document.querySelectorAll(
    ".sp-surface-card, .sp-card-accent, .drive-detail-card, .agp-card, .mp-card, .clippass-card, .keep-card, .crm-rel-card, .org-device-card"
  );
  for (const card of cards) {
    const cr = visibleRect(card);
    if (!cr || cr.width < 80) continue;
    const ctrls = card.querySelectorAll("button, input, select, a");
    for (const ctrl of ctrls) {
      const r = visibleRect(ctrl);
      if (!r) continue;
      // Skip controls nested inside an intentionally horizontally scrollable strip
      let insideScroll = false;
      let p = ctrl.parentElement;
      while (p && p !== card) {
        const ox = window.getComputedStyle(p).overflowX;
        if (ox === "auto" || ox === "scroll") {
          insideScroll = true;
          break;
        }
        p = p.parentElement;
      }
      if (insideScroll) continue;
      if (r.right > cr.right + 3) {
        const lbl = (ctrl.innerText || ctrl.placeholder || ctrl.title || ctrl.tagName).trim().slice(0, 32);
        issues.push(`Card child overflows right edge (${Math.round(r.right)} > ${Math.round(cr.right)}): "${lbl}"`);
      }
    }
  }

  // 9.5 Vertical card-collapse & clipping guardrail for .sp-card-accent (Design Kit v4)
  for (const card of document.querySelectorAll(".sp-card-accent")) {
    const cr = visibleRect(card);
    if (!cr || cr.width < 60) continue;
    const cs = window.getComputedStyle(card);
    if (cs.overflowY === "hidden" && card.scrollHeight > card.clientHeight + 4) {
      const txt = (card.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 40);
      issues.push(`KitCard vertically clipped/squished (scrollHeight=${card.scrollHeight} > clientHeight=${card.clientHeight}): "${txt}"`);
    }
  }
  const dashSyncStrip = document.querySelector(".dash-sync-strip");
  if (dashSyncStrip && visibleRect(dashSyncStrip)) {
    const syncCard = dashSyncStrip.closest(".sp-card-accent");
    const sr = visibleRect(syncCard);
    if (sr && sr.height < 50) {
      issues.push(`Dashboard sync banner card collapsed vertically (${Math.round(sr.height)}px < 50px)`);
    }
  }

  return issues;
}
"""


def install_mock_daemon_routes(page) -> None:
    """Provide lightweight mock JSON responses for /api/* when auditing static dist/."""
    mock_workspaces = [
        {"id": "default", "name": "SkillPass Space", "description": "Core", "color": "#2563EB", "left_uri": "local:///storage/emulated/0", "right_uri": "local:///storage/emulated/0/Download"},
        {"id": "ws-work", "name": "Dev Studio", "description": "Work", "color": "#059669", "left_uri": "local:///storage/emulated/0", "right_uri": "local:///storage/emulated/0"},
    ]
    mock_volumes = [
        {
            "id": "vol-internal", "label": "Internal Storage", "mount_path": "/storage/emulated/0",
            "uri": "local:///storage/emulated/0", "kind": "local_disk", "fs_type": "ext4",
            "is_online": True, "is_removable": False, "total_bytes": 128000000000, "available_bytes": 48000000000,
        },
    ]
    mock_badges = {
        "redundancy": "unknown", "copy_count": 1, "has_cloud": False,
        "has_ai_md": False, "has_par2": False, "is_offline": False, "share_mode": None,
    }
    mock_drives = [
        {
            "id": "DRV-3FE2A3E15602", "label": "Internal Storage", "custom_name": "", "color": "#2563EB",
            "model": "UFS Storage", "manufacturer": "Android", "bus_type": "UFS", "last_mount_path": "/storage/emulated/0",
            "hardware_fingerprint": "3fe2a3e1560287a40000", "serial_masked": "—", "is_online": True, "is_removable": False,
            "total_bytes": 128000000000, "available_bytes": 48000000000, "file_count": 420, "last_bitrot_count": 0,
            "last_device_name": "localhost", "last_device_id": "android-self", "generic_bridge_warning": True,
        }
    ]
    mock_projects = [
        {
            "id": "prj-1", "name": "SkillPass Mobile 2.10", "description": "Mobile UX release",
            "color": "#2563EB", "status": "active", "priority": "high", "tags": ["mobile"],
            "members": ["Istvan"], "folders": [], "parent_id": "", "department": "engineering",
            "client_name": "SuperSkiller", "owner_name": "Istvan", "due_date": "2026-12-20",
            "boards": [{"id": "b1", "name": "Main", "color": "#2563EB", "columns": [
                {"id": "todo", "name": "To Do", "color": "#64748b", "is_done": False},
                {"id": "done", "name": "Done", "color": "#10b981", "is_done": True},
            ]}],
            "tasks": [
                {"id": "tsk-1", "title": "Fix mobile modal overflow", "description": "Stack inputs cleanly", "status": "todo", "priority": "high", "assignee": "Istvan", "due_date": "2026-12-15", "board_id": "b1", "source_ref": "", "checklist": [], "attachments": []},
            ],
        }
    ]
    mock_channels = [
        {
            "id": "chn-general", "name": "General", "topic": "P2P team channel",
            "kind": "channel", "project_id": "", "linked_folder_uri": "",
            "participants": ["Istvan"], "meeting_notes": "", "whiteboard_strokes": [],
            "target_type": "room", "created_at_ms": 1797080000000, "updated_at_ms": 1797080000000,
        },
    ]
    mock_messages = [
        {
            "id": "msg-1", "channel_id": "chn-general", "sender": "Istvan",
            "kind": "text", "body": "Mobile TalkPass check", "translated_body": "",
            "lang": "hu", "attachment_uri": "", "attachment_name": "",
            "sender_type": "user", "created_at_ms": 1797080000000, "delivery_status": "mesh_synced",
        },
    ]

    def handle_route(route):
        url = route.request.url
        path = url.split("?")[0].split("://", 1)[-1]
        if "/api/" not in path:
            route.continue_()
            return
        ep = "/" + path.split("/", 1)[1]
        data = {}
        if ep == "/api/workspaces":
            data = mock_workspaces
        elif ep == "/api/volumes":
            data = mock_volumes
        elif ep == "/api/vfs/list":
            data = {"uri": "local:///storage/emulated/0", "parent_uri": None, "entries": [
                {"name": "DCIM", "uri": "local:///storage/emulated/0/DCIM", "path": "/storage/emulated/0/DCIM", "is_dir": True, "is_archive": False, "size": 0, "modified_ms": 1797000000000, "extension": "", "readonly": False, "badges": mock_badges},
                {"name": "Download", "uri": "local:///storage/emulated/0/Download", "path": "/storage/emulated/0/Download", "is_dir": True, "is_archive": False, "size": 0, "modified_ms": 1797000000000, "extension": "", "readonly": False, "badges": mock_badges},
                {"name": "report.md", "uri": "local:///storage/emulated/0/report.md", "path": "/storage/emulated/0/report.md", "is_dir": False, "is_archive": False, "size": 1024, "modified_ms": 1797000000000, "extension": "md", "readonly": False, "badges": mock_badges},
            ]}
        elif ep == "/api/drives":
            data = mock_drives
        elif ep == "/api/drives/safety-321":
            data = {
                "total_files": 120,
                "total_hashed_files": 120,
                "unhashed_files": 0,
                "unique_content_hashes": 100,
                "red_files": 10,
                "yellow_files": 20,
                "green_files": 70,
                "red_bytes": 10485760,
                "yellow_bytes": 20971520,
                "green_bytes": 104857600,
                "total_volumes": 3,
                "distinct_media_count": 3,
                "offsite_or_cloud_volumes": 1,
                "distinct_hosts": 2,
                "rule_3_copies_pct": 70.0,
                "rule_2_media_ok": True,
                "rule_1_offsite_ok": True,
                "overall_score": 88,
                "filter": "red",
                "items": [
                    {
                        "blake3_short": "a1b2c3d4e5f6a1b2",
                        "name": "contract-draft.pdf",
                        "rel_path": "docs/contract-draft.pdf",
                        "size": 2048576,
                        "copy_count": 1,
                        "redundancy": "red_1_copy",
                        "has_offsite": False,
                        "locations": [
                            {
                                "volume_id": "vol-1",
                                "volume_label": "Macintosh HD",
                                "mount_path": "/Users/demo",
                                "host_name": "MacBook Pro",
                                "is_cloud": False,
                                "is_removable": False,
                            }
                        ],
                    }
                ],
            }
        elif ep == "/api/queue/workers":
            data = [
                {
                    "id": "node_local_self",
                    "name": "MacBook Pro",
                    "kind": "local",
                    "online": True,
                    "hardware_label": "Apple M3 Max · 14 cores · 36 GB RAM",
                    "pq_ready": True,
                    "privacy_guarantee": "Local zero egress",
                    "trust_tier": 0,
                    "risk_label": "Tier 0 · Local",
                    "rtt_ms": 0,
                    "remote_addr": "127.0.0.1",
                    "cpu_cores": 14,
                    "ram_gb": 36.0,
                    "runtimes": ["ollama", "python3"],
                }
            ]
        elif ep == "/api/queue/enclaves":
            data = [
                {
                    "id": "enc_mock_eu",
                    "name": "EU Frankfurt TDX Enclave",
                    "provider": "skillpass_eu_enclave",
                    "region": "EU-DE",
                    "endpoint_url": "https://enclave-01.skillpass.space",
                    "attestation_hash": "a1b2c3d4e5f6a1b2c3d4e5f6",
                    "pq_key_id": "sppq_demo_enclave_1",
                    "mlkem768_ek_hex": "00",
                    "x25519_pk_hex": "00",
                    "ram_only_zero_retention": True,
                    "max_sensitivity": "restricted",
                    "hourly_spc_rate": 4.0,
                    "enabled": True,
                    "verified_at_ms": 1765560000000,
                    "created_at_ms": 1765560000000,
                    "updated_at_ms": 1765560000000,
                }
            ]
        elif ep.startswith("/api/drives/") and ep.endswith("/files"):
            data = []
        elif ep.startswith("/api/drives/") and ep.endswith("/cloud-files"):
            data = {"files": []}
        elif ep.startswith("/api/drives/") and not ep.endswith("/scan") and ep != "/api/drives/scans":
            data = {
                "summary": mock_drives[0], "largest_files": [], "largest_folders": [],
                "type_breakdown": [], "sightings": [], "snapshots": [], "change_events": [],
            }
        elif ep == "/api/projects":
            data = mock_projects
        elif ep == "/api/v1/escalations/mine":
            data = [
                {
                    "id": "esc-layout-1",
                    "project_id": "prj-1",
                    "task_id": "tsk-1",
                    "session_id": "sess-layout-1",
                    "agent_id": "agent_claude",
                    "category": "HIGH_RISK_ACTION_APPROVAL",
                    "severity": "critical",
                    "question_title": "Approve release migration?",
                    "context_summary": "Checks dual-accountability layout containment across desktop and mobile.",
                    "options": [
                        {"id": "yes", "label": "Approve", "recommended": True},
                        {"id": "no", "label": "Hold"},
                    ],
                    "blocking": True,
                    "routed_to_user_id": "owner@skillpass.test",
                    "content_hash_blake3": "a" * 64,
                    "status": "pending",
                    "sla_due_at_ms": 1898316000000,
                    "created_at_ms": 1798316000000,
                    "project_name": "SkillPass Mobile 2.10",
                    "task_title": "Fix mobile modal overflow",
                    "executor_agent_id": "agent_claude",
                }
            ]
        elif "/harness-status" in ep:
            data = {"thread": None, "escalations": [], "verifications": []}
        elif ep == "/api/talk/channels":
            data = mock_channels
        elif "/messages" in ep and ep.startswith("/api/talk/"):
            data = mock_messages
        elif ep == "/api/talk/directory":
            data = {
                "self_identity": {"display_name": "Istvan", "verified": False, "device_name": "localhost", "device_os": "android"},
                "machines": [{"id": "m1", "name": "MacBook Pro", "os": "macOS", "online": True, "is_self": False, "transport": "iroh_p2p", "logged_in_user_name": "Istvan"}],
                "users": [], "agents": [],
                "sync_status": {"p2p_active": True, "authorized_peers": 1, "sync_dir_active": True},
            }
        elif ep == "/api/remote/devices":
            data = {
                "self_device": {"id": "android-self", "name": "localhost", "os": "android aarch64", "online": True, "kind": "self", "transport": "local", "can_one_click": True},
                "own_devices": [
                    {"id": "android-self", "name": "localhost", "os": "android aarch64", "online": True, "kind": "self", "transport": "local", "can_one_click": True, "account_label": "Demo"},
                    {"id": "mac-studio", "name": "Studio Mac", "os": "macOS arm64", "online": True, "kind": "peer", "node_id": "node-mac-1", "transport": "iroh_p2p", "can_one_click": True, "display_count": 3, "account_label": "Demo"},
                ],
                "saved_hosts": [],
                "has_screen_permission": True, "has_accessibility_permission": True,
            }
        elif ep in (
            "/api/remote/shares",
            "/api/remote/hosts",
            "/api/remote/share-code/active",
            "/api/notes",
            "/api/contacts",
            "/api/companies",
            "/api/companies/skillpass-orgs",
            "/api/agents",
            "/api/agents/discover",
            "/api/agent-sessions",
            "/api/agents/marketplace",
            "/api/agents/squads",
            "/api/agents/workflows",
            "/api/agents/protocols",
            "/api/devices",
            "/api/drives/scans",
            "/api/transfers",
            "/api/transfers/cloud-backups",
            "/api/copypass/presets",
            "/api/updates/rollbacks",
            "/api/profile/history",
            "/api/i18n/locales",
            "/api/vault/containers",
            "/api/vault/secrets",
            "/api/apps/manifest",
            "/api/catalog/volumes",
            "/api/catalog/search",
            "/api/ops/rename/snapshots",
            "/api/shares",
            "/api/tickets",
            "/api/clippass/items",
            "/api/screenpass/displays",
            "/api/automations",
            "/api/cloud/connections",
            "/api/queue/jobs",
            "/api/models/catalog",
            "/api/monitor/security",
            "/api/signpass/envelopes/summary",
        ):
            data = []
        elif ep == "/api/copypass/plan":
            data = {
                "dest_dir": "local:///storage/emulated/0",
                "dest_total_bytes": 128000000000,
                "dest_free_bytes": 48000000000,
                "total_source_bytes": 1024,
                "total_source_files": 1,
                "fits": True,
                "shortfall_bytes": 0,
                "items": [],
            }
        elif ep in ("/api/transfers/audit", "/api/transfers/audit/cloud"):
            data = {"entries": [], "cloud_count": 0, "local_count": 0}
        elif ep == "/api/signpass/state":
            data = {
                "store": {
                    "envelopes": [
                        {
                            "id": "env_demo_1",
                            "title": "Demo Megbízási Szerződés",
                            "description": "",
                            "status": "draft",
                            "provider_id": "prov_skillpass_digital_id",
                            "provider_kind": "skillpass_digital_id",
                            "requested_level": "ades",
                            "doc_mdp_mode": "lock_on_final",
                            "auth_policy": "skillpass_preferred",
                            "sequential_order": True,
                            "retention_days": 30,
                            "archive_years": 5,
                            "source_file_name": "demo.pdf",
                            "source_sha256": "abc",
                            "signed_sha256": "",
                            "local_pdf_path": "",
                            "local_signed_pdf_path": "",
                            "local_audit_pdf_path": "",
                            "remote_s3_key": "",
                            "project_id": "",
                            "project_task_id": "",
                            "template_id": "",
                            "template_vars": {},
                            "signers": [],
                            "fields": [],
                            "external_agreement_id": "",
                            "created_by": "qa",
                            "created_at_ms": 1,
                            "updated_at_ms": 1,
                        }
                    ],
                    "templates": [],
                    "providers": [
                        {
                            "id": "prov_skillpass_digital_id",
                            "kind": "skillpass_digital_id",
                            "display_name": "SkillPass Digital ID (0 Ft)",
                            "enabled": True,
                            "is_default": True,
                            "priority_rank": 1,
                            "base_url": "",
                            "region_shard": "eu",
                            "environment": "local",
                            "oauth_client_id": "",
                            "database_name": "",
                            "account_label": "",
                            "tsa_url": "",
                            "gdpr_external_opt_in": True,
                            "vault_secret_ref": "",
                            "has_secret": True,
                            "secret_storage_mode": "pq_vault",
                            "created_at_ms": 1,
                            "updated_at_ms": 1,
                        }
                    ],
                    "local_certs": [],
                    "stamps": [],
                    "audit_chain": [],
                    "last_event_cursor": 0,
                },
                "legal_levels": [],
                "os_certificates": [],
                "pkcs11_slots": [],
                "craft_ecosystem": {"pdfcraft_cli_available": False, "pdfcraft_cli_path": "", "apps": []},
                "audit_chain_valid": True,
            }
        elif ep == "/api/models/hardware":
            data = {
                "os": "macOS",
                "arch": "aarch64",
                "cpu_brand": "Apple M3 Max",
                "cpu_cores": 14,
                "total_ram_gb": 36.0,
                "free_disk_gb": 500.0,
                "apple_silicon": True,
                "metal_or_gpu": "Apple Metal",
                "runtimes": ["ollama", "python3"],
            }
        elif ep == "/api/queue/credits":
            data = {"balance": 250.0, "escrow_held": 0.0, "earned_total": 25.0, "spent_total": 0.0, "ledger": []}
        elif ep == "/api/vault/status":
            data = {
                "initialized": True,
                "unlocked": True,
                "vault_dir": "/tmp/vault",
                "secret_count": 0,
                "skillpass_auth": {"connected": False},
                "total_volumes": 2,
                "total_files": 120,
                "red_files": 10,
                "yellow_files": 30,
                "green_files": 80,
                "pq_algorithm": "mlkem768_x25519_blake3_chacha20",
                "pq_key_id": "sppq_mock01",
                "auto_lock_minutes": 15,
                "container_count": 0,
                "recovery_words": 24,
            }
        elif ep == "/api/vault/pq-identity":
            data = {
                "alg": "mlkem768_x25519_blake3_chacha20",
                "key_id": "sppq_mock01",
                "mlkem768_ek_hex": "00" * 32,
                "x25519_pk_hex": "00" * 32,
            }
        elif ep == "/api/vault/cloud-sync-key":
            data = {
                "mode": "auto_e2e",
                "custom_passphrase_set": False,
                "auto_e2e_ready": True,
                "account_sub_present": True,
                "vault_unlocked": False,
            }
        elif ep == "/api/sync/dashboard":
            data = {
                "p2p_active": True,
                "authorized_peers": 1,
                "sync_dir": "/tmp/sync",
                "device_name": "MacBook Pro",
                "sync_interval_secs": 15,
                "key": "FP-MOCK-MOCK-MOCK-MOCK-MOCK",
                "status": {"endpoint_id": "sp-node-self"},
                "peers": [
                    {
                        "endpoint_id": "mac-studio",
                        "short_id": "mac-stud",
                        "device_name": "Studio Mac",
                        "online": True,
                        "connection_kind": "lan",
                        "remote_addr": "192.168.1.3:48201",
                        "rtt_ms": 2,
                        "last_seen_ms": 1765560000000,
                        "file_count": 222,
                    }
                ],
                "folders": [],
                "files": [],
                "trash": [],
            }
        elif ep == "/api/auth/skillpass/status":
            data = {"authenticated": False}
        elif ep == "/api/profile/config":
            data = {"sync_mask": {"cloud_sync_enabled": False}}
        elif ep == "/api/network/sovereignty":
            data = {
                "ok": True,
                "profile": {"mode": "eu_cosmos"},
                "effective": {
                    "mode": "eu_cosmos",
                    "relay_url": "https://relay.skillpass.space",
                    "pkarr_url": "https://pkarr.skillpass.space/pkarr",
                    "dns_origin": "dns.skillpass.space",
                    "ice_api_url": "https://app.skillpass.space/api/v1/ice-servers",
                    "stun_url": "stun:turn.skillpass.space:3478",
                    "turn_url": None,
                    "signal_ws_url": "wss://signal.skillpass.space/call",
                    "registry_url": "https://registry.skillpass.space/index.json",
                    "updates_url": "https://updates.skillpass.space/releases.json",
                    "models_base_url": "https://models.skillpass.space",
                    "zero_lock_in": True,
                },
            }
        elif ep == "/api/talk/ice-servers":
            data = {
                "iceServers": [{"urls": ["stun:turn.skillpass.space:3478"]}],
                "mode": "eu_cosmos",
                "source": "eu_cosmos_default",
            }
        elif ep == "/api/network/egress-audit":
            data = {
                "mode": "eu_cosmos",
                "offline_locked": False,
                "zero_internet_enforced": False,
                "blocked_count": 0,
                "recent_blocked": [],
                "zk_aead_enabled": True,
                "vault_unlocked": True,
            }
        elif ep == "/api/network/mesh":
            data = {
                "local_node_id": "sp-node-mock-01",
                "local_invite_uri": "sp-peer://sp-node-mock-01@100.64.0.10:48201?label=MacStudio&hub=1",
                "direct_addrs": ["100.64.0.10:48201"],
                "mesh_hub_enabled": True,
                "sovereignty_mode": "eu_cosmos",
                "static_peers": [],
                "connected_peers": [],
                "device_x25519_key_id": "x25519_mockkey01",
            }
        elif ep == "/api/vault/audit-chain":
            data = {
                "verify": {
                    "valid": True,
                    "total_entries": 2,
                    "broken_at_seq": None,
                    "head_hash": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
                    "detail": "BLAKE3 audit chain verified across 2 entries",
                },
                "entries": [],
            }
        elif ep == "/api/monitor/snapshot":
            data = {
                "collected_at_ms": 1765560000000,
                "hostname": "MacBook-Pro",
                "os_name": "macOS",
                "os_version": "15.4",
                "kernel_version": "24.4.0",
                "arch": "aarch64",
                "uptime_secs": 86400,
                "cpu_brand": "Apple M3 Max",
                "cpu_physical_cores": 14,
                "cpu_logical_cores": 14,
                "cpu_usage_pct": 18.5,
                "load_avg": [1.4, 1.2, 1.1],
                "ram_total_bytes": 38654705664,
                "ram_used_bytes": 19327352832,
                "ram_used_pct": 50.0,
                "swap_total_bytes": 0,
                "swap_used_bytes": 0,
                "apple_silicon": True,
                "metal_or_gpu": "Apple Metal",
                "runtimes": ["ollama", "python3"],
                "disks": [
                    {
                        "name": "Macintosh HD",
                        "mount_point": "/",
                        "fs_type": "apfs",
                        "total_bytes": 1000000000000,
                        "available_bytes": 500000000000,
                        "used_pct": 50.0,
                        "is_removable": False,
                    }
                ],
                "networks": [
                    {
                        "name": "en0",
                        "rx_bytes_total": 104857600,
                        "tx_bytes_total": 52428800,
                        "rx_kbps": 124.5,
                        "tx_kbps": 48.2,
                    }
                ],
                "peers": [
                    {
                        "id": "mac-studio",
                        "name": "Studio Mac",
                        "os": "macos",
                        "online": True,
                        "connection_kind": "lan",
                        "remote_addr": "192.168.1.3:48201",
                        "rtt_ms": 2,
                        "is_self": False,
                        "source": "sync",
                    }
                ],
                "active_alerts": [],
                "rules": {
                    "alerts_enabled": True,
                    "audit_on_trigger": True,
                    "disk_free_pct_min": 10.0,
                    "ram_used_pct_max": 88.0,
                    "cpu_used_pct_max": 92.0,
                    "lan_rtt_ms_max": 50,
                    "internet_mbps_min": 10.0,
                },
                "security_sensors": [
                    {
                        "id": "skillpass_pq_vault",
                        "name": "SkillPass PQ Vault",
                        "category": "encryption",
                        "status": "active",
                        "installable_plugin": False,
                        "detail": "FIPS 203 ML-KEM-768 + X25519",
                        "version": "1.0",
                    },
                    {
                        "id": "eset_endpoint",
                        "name": "ESET Endpoint Antivirus",
                        "category": "antivirus",
                        "status": "available_plugin",
                        "installable_plugin": True,
                        "detail": "Installable AV plugin slot",
                        "version": "",
                    },
                ],
                "last_speed_test": None,
                "thermal_celsius": 46.5,
                "thermal_label": "SoC",
            }
        elif ep == "/api/monitor/rules":
            data = {
                "alerts_enabled": True,
                "audit_on_trigger": True,
                "disk_free_pct_min": 10.0,
                "ram_used_pct_max": 88.0,
                "cpu_used_pct_max": 92.0,
                "lan_rtt_ms_max": 50,
                "internet_mbps_min": 10.0,
            }
        elif ep == "/api/monitor/security":
            data = []
        elif ep == "/api/monitor/processes":
            data = {"collected_at_ms": 1765560000000, "top_cpu": [], "top_ram": [], "network_consumers": []}
        elif ep == "/api/telemetry/prefs":
            data = {"telemetry_opt_in": False, "include_hardware_profile": True, "include_network_speed_metrics": True, "include_crash_error_counts": True, "updated_at_ms": 0}
        elif ep == "/api/roles":
            data = [{"id": "role_owner_admin", "name": "Owner", "description": "Admin", "color": "#2563EB", "subject_type": "owner_company", "machine_access_level": "full_remote", "storage_scope_kind": "all_drives", "storage_targets": [], "storage_actions": ["read"], "ai_model_allowed": True, "ai_allowed_models": [], "ai_daily_token_limit": 0, "ai_monthly_token_limit": 0, "channel_perms": {"read": True, "draft": True, "reply": True, "edit": True, "delete": True}, "allowed_modules": ["filepass", "brainpass"], "allowed_widgets": ["storage-meter"], "created_at_ms": 1765560000000, "updated_at_ms": 1765560000000}]
        elif ep == "/api/roles/assignments" or ep == "/api/roles/history" or ep == "/api/connect/channels":
            data = []
        elif ep == "/api/brain/stats":
            data = {"total_docs": 1, "total_bytes": 2048, "total_pii_tokens": 2, "total_secrets_redacted": 1, "vault_unlocked": True, "by_source": {"contract": 1}, "by_sensitivity": {"internal": 1}}
        elif ep == "/api/brain/docs":
            data = [{"id": "bdoc_1", "source_kind": "contract", "source_uri": "local:///contracts/nda.md", "source_machine": "MacBook-Pro", "title": "Partner NDA 2026", "mime_or_ext": "md", "content_blake3": "abc", "markdown_anonymized": "Email: [[SP:EMAIL:1234ABCD]]", "pii_session_id": "bp_1", "pii_tokens_count": 1, "secrets_redacted_count": 0, "sensitivity": "internal", "allowed_role_ids": [], "allowed_agent_ids": [], "tags": ["nda"], "byte_size": 256, "indexed_at_ms": 1765560000000, "updated_at_ms": 1765560000000}]
        elif ep == "/api/brain/watchers":
            data = []
        elif ep == "/api/brain/compliance-report":
            data = {"generated_at_ms": 1765560000000, "machine": "MacBook-Pro", "network_mode": "EuCosmos", "vault_unlocked": True, "audit_chain_valid": True, "audit_total_entries": 12, "audit_head_hash": "abc12345", "total_docs": 1, "total_bytes": 2048, "total_pii_tokens": 2, "total_secrets_redacted": 1, "watchers_count": 0, "enclaves_count": 1, "roles_count": 1, "channels_count": 0, "safety_total_files": 10, "safety_red_files": 0, "safety_yellow_files": 2, "safety_green_files": 8, "report_blake3": "deadbeef1234567890", "markdown_report": "# GDPR"}
        elif ep == "/api/anonim/capabilities":
            data = {
                "os": "macos",
                "arch": "aarch64",
                "is_mobile": False,
                "total_ram_gb": 16.0,
                "available_ram_gb": 8.0,
                "cpu_cores": 10,
                "ollama_online": False,
                "ollama_url": "http://127.0.0.1:11434",
                "text_models": [],
                "vision_models": [],
                "has_tesseract": False,
                "has_ffmpeg": False,
                "has_ffprobe": False,
                "has_whisper_cli": False,
                "has_textutil": True,
                "local_llm_supported": True,
                "warnings": [
                    {
                        "code": "ollama_unavailable",
                        "severity": "warn",
                        "title_hu": "Lokális Ollama szövegmodell nem fut",
                        "title_en": "Local Ollama text LLM not running",
                        "detail_hu": "Determinisztikus Rust anonimizáló aktív.",
                        "detail_en": "Deterministic Rust rule engine active.",
                    }
                ],
            }
        elif ep == "/api/anonim/jobs":
            data = [
                {
                    "id": "ajob_1",
                    "root_path": "/Users/demo/Contracts",
                    "include_subfolders": True,
                    "status": "completed",
                    "total_files": 1,
                    "processed_files": 1,
                    "docs_count": 1,
                    "images_count": 0,
                    "videos_count": 0,
                    "contacts_created": 1,
                    "pii_tokens_count": 3,
                    "secrets_redacted_count": 1,
                    "output_dir": "",
                    "local_model": "",
                    "warnings": [],
                    "created_at_ms": 1765560000000,
                    "updated_at_ms": 1765560000000,
                }
            ]
        elif ep == "/api/anonim/items":
            data = [
                {
                    "id": "aitm_1",
                    "job_id": "ajob_1",
                    "source_path": "/Users/demo/Contracts/nda.docx",
                    "file_name": "nda.docx",
                    "media_kind": "document",
                    "ext": "docx",
                    "byte_size": 4096,
                    "markdown_anonymized": "# nda.docx\n\n[[SP:ORG:SP-ORG-12345678]] — [[SP:TRADE_SECRET:REDACTED]]",
                    "output_md_path": "/Users/demo/Contracts/anonim_md/nda.anon.md",
                    "brain_doc_id": "bdoc_1",
                    "pii_session_id": "anon_pii_1",
                    "ocr_text": "",
                    "visual_description": "",
                    "transcript_text": "",
                    "tags": ["anonimpass", "docx"],
                    "redacted_image_path": "",
                    "face_count": 0,
                    "faces_redacted_count": 0,
                    "face_mode": "none",
                    "pii_tokens_count": 3,
                    "secrets_redacted_count": 1,
                    "linked_contact_ids": ["cnt_1"],
                    "entity_mappings": [
                        {
                            "token": "[[SP:ORG:SP-ORG-12345678]]",
                            "anon_id": "SP-ORG-12345678",
                            "entity_kind": "company",
                            "field_kind": "COMPANY",
                            "contact_id": "",
                            "company_id": "cmp_1",
                            "masked_preview": "Su***t.",
                        }
                    ],
                    "engine_used": "rust_deterministic",
                    "warnings": [],
                    "created_at_ms": 1765560000000,
                    "updated_at_ms": 1765560000000,
                }
            ]
        elif ep == "/api/anonim/entity-links":
            data = [
                {
                    "id": "alink_1",
                    "anon_token": "SP-ORG-12345678",
                    "entity_kind": "company",
                    "contact_id": "",
                    "company_id": "cmp_1",
                    "display_label": "SP-ORG-12345678 (Su***t.)",
                    "source_item_id": "aitm_1",
                    "created_at_ms": 1765560000000,
                }
            ]
        elif ep == "/api/recordpass/status":
            data = {
                "cpu_cores": 8,
                "total_ram_mb": 16384,
                "available_ram_mb": 10240,
                "recommended_model_id": "Xenova/whisper-tiny",
                "has_whisper_cli": False,
                "has_ollama": False,
                "settings": {
                    "model_id": "Xenova/whisper-tiny",
                    "language": "hungarian",
                    "vad_enabled": True,
                    "vad_silence_threshold": 0.012,
                    "idle_unload_sec": 300,
                    "auto_paste": True,
                    "restore_clipboard": True,
                    "sound_cues": True,
                    "capture_app_context": True,
                    "capture_browser_url": False,
                    "default_style": "natural",
                    "app_style_rules": [],
                    "retention_days": 90,
                    "local_only_formatting": True,
                    "ollama_model": "",
                    "hotkey_dictate": "Option+Shift+D",
                    "hotkey_polish": "Option+Shift+P",
                    "preferred_mic": "",
                    "wizard_completed": True,
                },
                "metrics": {
                    "total_dictations": 2,
                    "total_words": 48,
                    "total_polish": 1,
                    "total_dictionary_entries": 3,
                    "total_notes": 1,
                    "total_meetings": 1,
                    "total_links": 1,
                    "total_calendar_events": 1,
                    "avg_asr_latency_ms": 420,
                    "avg_paste_latency_ms": 35,
                },
                "mcp_http_url": "http://127.0.0.1:47832/mcp",
                "mcp_tools": ["recordpass_search_scratchpad_notes", "recordpass_search_meetings"],
            }
        elif ep.startswith("/api/recordpass/"):
            data = []
        elif ep == "/api/livepass/rooms":
            data = {
                "items": [
                    {
                        "id": "lvp_demo",
                        "slug": "demo-webinar",
                        "title": "SkillPass Live Demo",
                        "mode": "webinar",
                        "host_name": "István",
                        "linked_talk_channel_id": "",
                        "linked_project_id": "",
                        "transport_mode": "hybrid",
                        "sfu_url": "wss://live.skillpass.space/rtc",
                        "e2ee_enabled": True,
                        "lobby_enabled": True,
                        "has_invite_token": False,
                        "scheduled_at_ms": 0,
                        "status": "scheduled",
                        "created_at_ms": 1765560000000,
                        "updated_at_ms": 1765560000000,
                    }
                ]
            }
        elif ep == "/api/contacts/directory":
            data = {
                "companies": [
                    {
                        "id": "cmp_1",
                        "name": "SuperSkiller ZRt.",
                        "company_type": "own",
                        "parent_company_id": "",
                        "tax_number": "12345678-2-41",
                        "registration_number": "01-10-000001",
                        "industry": "Software & AI",
                        "website": "https://skillpass.space",
                        "email": "hello@superskiller.com",
                        "phone": "+36 1 555 0100",
                        "address": "Budapest",
                        "billing_address": "Budapest",
                        "bank_iban": "",
                        "skillpass_org_id": "org_1",
                        "skillpass_org_name": "SuperSkiller",
                        "org_department": "Vezetés",
                        "tags": ["core"],
                        "groups": ["Management"],
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "updated_at_ms": 1765560000000,
                    },
                    {
                        "id": "cmp_sup",
                        "name": "CloudInfra Partner Kft.",
                        "company_type": "supplier",
                        "parent_company_id": "",
                        "tax_number": "23456789-2-42",
                        "registration_number": "",
                        "industry": "Infra",
                        "website": "",
                        "email": "support@cloudinfra.example",
                        "phone": "",
                        "address": "",
                        "billing_address": "",
                        "bank_iban": "",
                        "skillpass_org_id": "",
                        "skillpass_org_name": "",
                        "org_department": "IT",
                        "tags": ["supplier"],
                        "groups": [],
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "updated_at_ms": 1765560000000,
                    },
                ],
                "people": [
                    {
                        "id": "cnt_1",
                        "name": "Kovács Péter",
                        "email": "peter@superskiller.com",
                        "phone": "+36 30 555 0101",
                        "company": "SuperSkiller ZRt.",
                        "role_tag": "owner",
                        "skillpass_id": "sub_peter",
                        "source": "manual",
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "title": "CEO",
                        "company_id": "cmp_1",
                        "organization_ids": ["org_1"],
                        "tags": ["VIP"],
                        "groups": ["Management"],
                        "department": "Vezetés",
                        "manager_contact_id": "",
                        "org_position": "CEO",
                    },
                    {
                        "id": "cnt_2",
                        "name": "Nagy Anna",
                        "email": "anna@superskiller.com",
                        "phone": "+36 30 555 0102",
                        "company": "SuperSkiller ZRt.",
                        "role_tag": "colleague",
                        "skillpass_id": "",
                        "source": "manual",
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "title": "DevOps Lead",
                        "company_id": "cmp_1",
                        "organization_ids": [],
                        "tags": ["devops"],
                        "groups": ["IT"],
                        "department": "IT",
                        "manager_contact_id": "cnt_1",
                        "org_position": "DevOps Lead",
                    },
                ],
                "agents": [],
                "all_tags": ["core", "supplier", "VIP", "devops"],
                "all_groups": ["Management", "IT"],
            }
        elif ep == "/api/contacts/activity":
            data = {
                "entity_kind": "person",
                "entity_id": "cnt_1",
                "display_name": "Kovács Péter",
                "devices": [],
                "roles": [],
                "allowed_programs": ["filepass", "notespass"],
                "anonymized_docs": [],
                "brain_docs": [],
                "conversations": [],
                "projects": [],
                "notes": [],
                "share_links": [],
                "audit_history": [],
                "touched_apps": [{"app_id": "organigrampass", "label": "OrganigramPass", "count": 1}],
            }
        elif ep == "/api/organigram":
            data = {
                "companies": [
                    {
                        "id": "cmp_sup",
                        "name": "CloudInfra Partner Kft.",
                        "company_type": "supplier",
                        "parent_company_id": "",
                        "tax_number": "23456789-2-42",
                        "registration_number": "",
                        "industry": "Infra",
                        "website": "",
                        "email": "support@cloudinfra.example",
                        "phone": "",
                        "address": "",
                        "billing_address": "",
                        "bank_iban": "",
                        "skillpass_org_id": "",
                        "skillpass_org_name": "",
                        "org_department": "IT",
                        "tags": [],
                        "groups": [],
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "updated_at_ms": 1765560000000,
                    }
                ],
                "people": [
                    {
                        "id": "cnt_1",
                        "name": "Kovács Péter",
                        "email": "peter@superskiller.com",
                        "phone": "",
                        "company": "SuperSkiller ZRt.",
                        "role_tag": "owner",
                        "skillpass_id": "",
                        "source": "manual",
                        "notes": "",
                        "created_at_ms": 1765560000000,
                        "title": "CEO",
                        "company_id": "cmp_1",
                        "organization_ids": [],
                        "tags": [],
                        "groups": [],
                        "department": "Vezetés",
                        "manager_contact_id": "",
                        "org_position": "CEO",
                    }
                ],
                "devices": [],
                "roles": [],
                "assignments": [],
                "departments": ["Vezetés", "IT"],
                "unassigned_devices_count": 0,
            }
        elif ep == "/api/partners/grants":
            data = {"local_node_id": "sp-node-mock-01", "grants": [], "incoming": []}
        elif ep == "/api/agents/governance":
            data = {
                "policies": [],
                "approvals": [],
                "effective_sandbox_roots": ["/Users/demo/Sync"],
                "blocked_patterns": [".ssh", ".gnupg", ".aws", "master.key", "device.key", "catalog.db", "*.spvault"],
            }
        elif ep == "/api/updates/status":
            data = {
                "current_version": "2.17.0",
                "target": "macos/aarch64",
                "repo": "superskiller/skillpass-space",
                "latest_version": "v2.15.1",
                "update_available": True,
                "last_checked_ms": 1765560000000,
                "last_error": None,
                "releases": [],
            }
        elif ep == "/api/updates/progress":
            data = {
                "active": False,
                "phase": "idle",
                "version": "",
                "asset_name": "",
                "downloaded_bytes": 0,
                "total_bytes": 0,
                "percent": 0.0,
                "speed_bps": 0,
                "eta_secs": None,
                "step_index": 0,
                "total_steps": 4,
                "message": "",
                "error": None,
                "started_at_ms": 0,
                "updated_at_ms": 0,
            }
        elif ep == "/api/network/compliance-report":
            data = {
                "version": "2.17.0",
                "generated_at_ms": 1765560000000,
                "sovereignty_mode": "eu_cosmos",
                "zero_internet_enforced": False,
                "mesh_hub_enabled": True,
                "static_vpn_peers_count": 0,
                "blocked_egress_count": 0,
                "zk_cloud_aead": "SPZK1 (ChaCha20-Poly1305 + BLAKE3)",
                "queue_shard_crypto": "x25519_blake3_chacha20",
                "vault_unlocked": True,
                "audit_chain_valid": True,
                "audit_chain_entries": 2,
                "audit_chain_head_hash": "a1b2c3d4e5f6",
            }
        route.fulfill(status=200, content_type="application/json", body=json.dumps(data))

    page.route("**/api/**", handle_route)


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
                desktop_views = [
                    "dashboard",
                    "filepass",
                    "talkpass",
                    "notespass",
                    "projectpass",
                    "drives",
                    "copypass",
                    "monitorpass",
                    "rolepass",
                    "connectpass",
                    "brainpass",
                    "anonimpass",
                    "recordpass",
                    "livepass",
                    "signpass",
                    "contactspass",
                    "organigrampass",
                    "autopass",
                    "queuepass",
                    "cloudpass",
                    "agentpass",
                    "modelpass",
                    "vault",
                ]

                for lang in ("tr", "hu"):
                    for vw, vh, vp_label in desktop_viewports:
                        ctx = browser.new_context(viewport={"width": vw, "height": vh})
                        page = ctx.new_page()
                        errors = []
                        page.on("pageerror", lambda err: errors.append(str(err)))
                        install_mock_daemon_routes(page)
                        page.add_init_script(
                            f"""
                            localStorage.setItem("filepass2-lang", {json.dumps(lang)});
                            localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({{
                                accepted: true,
                                terms_version: "2026.05-alpha"
                            }}));
                            localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify({{
                                default: ["filepass", "talkpass", "notespass", "projectpass", "drives", "copypass", "monitorpass", "rolepass", "connectpass", "brainpass", "anonimpass", "recordpass", "livepass", "signpass", "contactspass", "organigrampass", "autopass", "queuepass", "cloudpass", "agentpass", "modelpass", "vault"]
                            }}));
                            """
                        )
                        page.goto(base_url, wait_until="domcontentloaded")
                        page.wait_for_selector(".app-topbar", timeout=10000)
                        page.wait_for_timeout(150)

                        for app_id in desktop_views:
                            if app_id != "dashboard":
                                rail_btn = page.locator(f"aside.app-rail button[data-rail-app='{app_id}']").first
                                rail_btn.scroll_into_view_if_needed()
                                rail_btn.click()
                                page.wait_for_timeout(180)
                            audit_page(page, errors, f"{lang} | {vp_label} | {app_id}")
                            if app_id == "brainpass":
                                auto_tab = page.locator("div.sp-pill-tabs button[role='tab']").nth(3)
                                if auto_tab.count() > 0 and auto_tab.is_visible():
                                    auto_tab.click()
                                    page.wait_for_timeout(140)
                                    audit_page(page, errors, f"{lang} | {vp_label} | brainpass-automation")
                            elif app_id == "autopass":
                                open_studio_btn = page.locator(".suite-header button.btn-primary").first
                                if open_studio_btn.count() > 0 and open_studio_btn.is_visible():
                                    open_studio_btn.click()
                                    page.wait_for_selector("[data-testid='autopass-studio-modal']", timeout=5000)
                                    page.wait_for_timeout(140)
                                    audit_page(page, errors, f"{lang} | {vp_label} | autopass-studio")
                                    trig_node = page.locator("[data-testid='autopass-node-trigger']").first
                                    if trig_node.count() > 0:
                                        trig_node.click()
                                        page.wait_for_selector("[data-testid='autopass-node-popup']", timeout=4000)
                                        page.wait_for_timeout(120)
                                        audit_page(page, errors, f"{lang} | {vp_label} | autopass-node-popup")
                                        page.keyboard.press("Escape")
                                        page.wait_for_timeout(80)
                                    page.keyboard.press("Escape")
                                    page.wait_for_timeout(100)

                        # Also open Space Deck Drawer at this viewport & audit
                        page.locator("[data-testid='topbar-app-switcher']").first.click()
                        page.wait_for_selector(".sp-deck-panel", timeout=5000)
                        page.wait_for_timeout(150)
                        audit_page(page, errors, f"{lang} | {vp_label} | SpaceDeck")
                        page.keyboard.press("Escape")

                        # Open SettingsModal (Updates + Wizard) & verify primary button hover contrast on Laptop 1280x800
                        if vw == 1280:
                            ver_btn = page.locator("[data-testid='topbar-update-badge']").first
                            if ver_btn.count() > 0 and ver_btn.is_visible():
                                ver_btn.click()
                                page.wait_for_selector("[data-testid='settings-updates-panel']", timeout=5000)
                                page.wait_for_timeout(180)
                                audit_page(page, errors, f"{lang} | {vp_label} | Settings-Updates")
                                prim_btn = page.locator("[data-testid='updates-primary-cta']").first
                                if prim_btn.count() > 0 and prim_btn.is_visible():
                                    prim_btn.hover()
                                    page.wait_for_timeout(180)
                                    hover_rgb = prim_btn.evaluate("el => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, fg: cs.color }; }")
                                    bg_str = hover_rgb.get("bg", "")
                                    if "255, 255, 255" in bg_str or "241, 245, 249" in bg_str or "248, 250, 252" in bg_str:
                                        raise AssertionError(f"[{lang}] Primary button hover washed out to light/white: {hover_rgb}")
                                wiz_btn = page.locator("[data-testid='settings-wizard-toggle']").first
                                if wiz_btn.count() > 0 and wiz_btn.is_visible():
                                    wiz_btn.click()
                                    page.wait_for_selector("[data-testid='settings-guided-wizard']", timeout=5000)
                                    page.wait_for_timeout(150)
                                    audit_page(page, errors, f"{lang} | {vp_label} | Settings-Wizard")
                                page.keyboard.press("Escape")
                                page.wait_for_timeout(100)
                        ctx.close()
                        print(f"PASS: [{lang}] {vp_label} — {len(desktop_views)} apps + SpaceDeck (0 overlaps, 0 clipping, 0 overflow)")

                # Dedicated Space Control Deck P0 Multi-Viewport Audit (1440x900, 1100x720, 900x640, 768x600)
                deck_viewports = [
                    (1440, 900, "Deck 1440x900"),
                    (1100, 720, "Deck 1100x720"),
                    (900, 640, "Deck 900x640"),
                    (768, 600, "Deck 768x600"),
                ]
                for lang in ("hu", "tr"):
                    for vw, vh, vp_label in deck_viewports:
                        dctx = browser.new_context(viewport={"width": vw, "height": vh})
                        dpage = dctx.new_page()
                        derrors = []
                        dpage.on("pageerror", lambda err: derrors.append(str(err)))
                        install_mock_daemon_routes(dpage)
                        dpage.add_init_script(
                            f"""
                            localStorage.setItem("filepass2-lang", {json.dumps(lang)});
                            localStorage.setItem("skillpass-alpha-terms-acceptance-v1", JSON.stringify({{
                                accepted: true,
                                terms_version: "2026.05-alpha"
                            }}));
                            """
                        )
                        dpage.goto(base_url, wait_until="domcontentloaded")
                        dpage.wait_for_selector(".app-topbar", timeout=10000)
                        dpage.wait_for_timeout(160)
                        dpage.locator("[data-testid='topbar-app-switcher']").first.click()
                        dpage.wait_for_selector("[data-testid='space-deck-panel']", timeout=5000)
                        dpage.wait_for_timeout(280)

                        check = dpage.evaluate(
                            """
                            () => {
                              const spec = document.querySelector("[data-testid='topbar-spectrum-bar']");
                              const backdrop = document.querySelector("[data-testid='space-deck-backdrop']");
                              const body = document.querySelector("[data-testid='space-deck-body']");
                              const cards = Array.from(document.querySelectorAll(".sp-deck-mod-card"));
                              const specRect = spec ? spec.getBoundingClientRect() : null;
                              const bdRect = backdrop ? backdrop.getBoundingClientRect() : null;
                              const bodyRect = body ? body.getBoundingClientRect() : null;
                              const clippedCards = [];
                              for (const c of cards) {
                                const r = c.getBoundingClientRect();
                                const title = (c.textContent || "").trim().slice(0, 24);
                                if (!bodyRect || r.top < bodyRect.top - 1 || r.bottom > bodyRect.bottom + 1 || r.bottom > window.innerHeight + 1) {
                                  clippedCards.push({ title, top: Math.round(r.top), bottom: Math.round(r.bottom), bodyBottom: bodyRect ? Math.round(bodyRect.bottom) : 0, vh: window.innerHeight });
                                }
                              }
                              return {
                                specVisible: Boolean(specRect && specRect.height > 0),
                                specBottom: specRect ? Math.round(specRect.bottom) : -1,
                                bdTop: bdRect ? Math.round(bdRect.top) : -1,
                                totalCards: cards.length,
                                clippedCards,
                              };
                            }
                            """
                        )
                        if not check["specVisible"]:
                            raise AssertionError(f"[{lang} | {vp_label}] Spectrum bar is missing or hidden when Space Control Deck opens")
                        if abs(check["bdTop"] - check["specBottom"]) > 2:
                            raise AssertionError(
                                f"[{lang} | {vp_label}] Deck backdrop top ({check['bdTop']}px) != spectrum bar bottom ({check['specBottom']}px)"
                            )
                        if check["totalCards"] < 25:
                            raise AssertionError(f"[{lang} | {vp_label}] Expected >=25 app cards, got {check['totalCards']}")
                        if check["clippedCards"]:
                            raise AssertionError(
                                f"[{lang} | {vp_label}] {len(check['clippedCards'])}/{check['totalCards']} app cards clipped/hidden: {check['clippedCards'][:5]}"
                            )
                        audit_page(dpage, derrors, f"{lang} | {vp_label} | SpaceDeck-P0")
                        dctx.close()
                        print(f"PASS: [{lang}] {vp_label} — spectrum seam gap={check['bdTop'] - check['specBottom']}px, {check['totalCards']}/{check['totalCards']} app cards visible")

                # Mobile 360x800 + 390x844 geometry audit (Turkish longest strings + Hungarian)
                for vw, vh in [(360, 800), (390, 844)]:
                    vp_tag = f"Mobile {vw}x{vh}"
                    for lang in ("tr", "hu"):
                        mctx = browser.new_context(viewport={"width": vw, "height": vh})
                        mpage = mctx.new_page()
                        merrors = []
                        mpage.on("pageerror", lambda err: merrors.append(str(err)))
                        install_mock_daemon_routes(mpage)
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
                        mpage.wait_for_timeout(220)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | dashboard")
                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='filepass']").first.click()
                        mpage.wait_for_timeout(180)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | filepass")

                        # Workspace switcher -> SpaceDeck
                        ws_btn = mpage.locator("[data-mobile-workspace-switcher]").first
                        if ws_btn.count() > 0 and ws_btn.is_visible():
                            ws_btn.click()
                            mpage.wait_for_timeout(160)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | SpaceDeck-ws")
                            mpage.keyboard.press("Escape")
                            mpage.wait_for_timeout(120)

                        # ProjectPass Master -> Detail -> TaskDetailModal
                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='projectpass']").first.click()
                        mpage.wait_for_timeout(200)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | projectpass-list")
                        prj_item = mpage.locator(".superapp-list-item").first
                        if prj_item.count() > 0 and prj_item.is_visible():
                            prj_item.click()
                            mpage.wait_for_timeout(180)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | projectpass-detail")
                            new_task_btn = mpage.locator("[data-testid='prj-new-task-btn']").first
                            if new_task_btn.count() > 0 and new_task_btn.is_visible():
                                new_task_btn.click()
                                mpage.wait_for_timeout(180)
                                audit_page(mpage, merrors, f"{lang} | {vp_tag} | TaskDetailModal")
                                mpage.keyboard.press("Escape")
                                mpage.wait_for_timeout(120)

                        # TalkPass Master -> Detail (Chat)
                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='talkpass']").first.click()
                        mpage.wait_for_timeout(200)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | talkpass-list")
                        talk_item = mpage.locator(".talk-v2-item").first
                        if talk_item.count() > 0 and talk_item.is_visible():
                            talk_item.click()
                            mpage.wait_for_timeout(180)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | talkpass-chat")

                        # More drawer -> DrivePass Master -> Detail
                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='more']").first.click()
                        mpage.wait_for_timeout(150)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | more-drawer")
                        mpage.locator(".mobile-drawer-list button[data-mobile-app='drives']").first.click()
                        mpage.wait_for_timeout(200)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | drives-list")
                        drv_row = mpage.locator(".dp-drive-row").first
                        if drv_row.count() > 0 and drv_row.is_visible():
                            drv_row.click()
                            mpage.wait_for_timeout(180)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | drives-detail")

                        # RemotePass & ScreenPass (including Blank Canvas editor toolbar)
                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='more']").first.click()
                        mpage.wait_for_timeout(120)
                        mpage.locator(".mobile-drawer-list button[data-mobile-app='remotepass']").first.click()
                        mpage.wait_for_timeout(180)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | remotepass")

                        mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='more']").first.click()
                        mpage.wait_for_timeout(120)
                        mpage.locator(".mobile-drawer-list button[data-mobile-app='screenpass']").first.click()
                        mpage.wait_for_timeout(180)
                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | screenpass-empty")
                        blank_btn = mpage.locator(".screenpass-mobile-capture-bar button").nth(2)
                        if blank_btn.count() > 0 and blank_btn.is_visible():
                            blank_btn.click()
                            mpage.wait_for_timeout(180)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | screenpass-canvas")

                        for extra_mod in ("monitorpass", "rolepass", "connectpass", "brainpass", "anonimpass", "recordpass", "livepass", "signpass", "contactspass", "organigrampass", "autopass", "queuepass"):
                            mpage.locator("nav.mobile-bottom-nav button[data-mobile-app='more']").first.click()
                            mpage.wait_for_timeout(120)
                            mpage.locator(f".mobile-drawer-list button[data-mobile-app='{extra_mod}']").first.click()
                            mpage.wait_for_timeout(180)
                            audit_page(mpage, merrors, f"{lang} | {vp_tag} | {extra_mod}")
                            if extra_mod == "brainpass":
                                auto_tab = mpage.locator("div.sp-pill-tabs button[role='tab']").nth(3)
                                if auto_tab.count() > 0 and auto_tab.is_visible():
                                    auto_tab.click()
                                    mpage.wait_for_timeout(140)
                                    audit_page(mpage, merrors, f"{lang} | {vp_tag} | brainpass-automation")
                            elif extra_mod == "autopass":
                                open_mstudio = mpage.locator(".suite-header button.btn-primary").first
                                if open_mstudio.count() > 0 and open_mstudio.is_visible():
                                    open_mstudio.click()
                                    mpage.wait_for_selector("[data-testid='autopass-studio-modal']", timeout=5000)
                                    mpage.wait_for_timeout(140)
                                    audit_page(mpage, merrors, f"{lang} | {vp_tag} | autopass-studio-mobile")
                                    mtrig = mpage.locator("[data-testid='autopass-node-trigger']").first
                                    if mtrig.count() > 0:
                                        mtrig.click()
                                        mpage.wait_for_selector("[data-testid='autopass-node-popup']", timeout=4000)
                                        mpage.wait_for_timeout(120)
                                        audit_page(mpage, merrors, f"{lang} | {vp_tag} | autopass-node-popup-mobile")
                                        mpage.locator(".auto-node-popup-head button.icon-btn").first.click()
                                        mpage.wait_for_timeout(80)
                                    mpage.locator(".auto-studio-controls button.icon-btn").first.click()
                                    mpage.wait_for_timeout(100)

                        mctx.close()
                        print(f"PASS: [{lang}] {vp_tag} — all 17 mobile views & modals (0 overlaps, 0 clipping, 0 overflow)")

            finally:
                browser.close()
        print("All multi-viewport layout geometry checks passed.")
        return 0
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    sys.exit(main())
