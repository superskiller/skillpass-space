import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  Database,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  HardDrive,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  UserCheck,
} from "lucide-react";
import { api, focusMainWindow, openAuthBrowserUrl, startSkillPassLogin } from "../api/client";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal } from "./FolderPickerModal";
import { useI18n } from "../i18n/I18nContext";
import type {
  CatalogSearchHit,
  CatalogVolumeDto,
  OidcEndpointsOverride,
  SecretMetaDto,
  SkillPassAuthConfig,
  SkillPassSessionStatusDto,
  VaultStatusDto,
} from "../types/api";

interface VaultViewProps {
  activeLocalUri: string;
  initialTab?: "catalog" | "search" | "secrets" | "skillpass";
  onOpenCatalogUri: (uri: string) => void;
  onVolumesChanged: () => void;
  onAuthChanged?: (status: SkillPassSessionStatusDto) => void;
}

const EMPTY_OVERRIDES: OidcEndpointsOverride = {
  authorization_endpoint: "",
  token_endpoint: "",
  userinfo_endpoint: "",
  jwks_uri: "",
  revocation_endpoint: "",
  end_session_endpoint: "",
};

export const VaultView: React.FC<VaultViewProps> = ({
  activeLocalUri,
  initialTab = "catalog",
  onOpenCatalogUri,
  onVolumesChanged,
  onAuthChanged,
}) => {
  const { lang, t, tr, bcp47 } = useI18n();
  const isHu = lang === "hu";

  const [tab, setTab] = useState<"catalog" | "search" | "secrets" | "skillpass">(initialTab);
  const [status, setStatus] = useState<VaultStatusDto | null>(null);
  const [volumes, setVolumes] = useState<CatalogVolumeDto[]>([]);
  const [secrets, setSecrets] = useState<SecretMetaDto[]>([]);
  const [authCfg, setAuthCfg] = useState<SkillPassAuthConfig>({
    issuer_url: "https://skillpass.id",
    client_id: "skillpass-space",
    account_email: "",
    subject_id: "",
    connected: false,
    scopes: "openid profile email offline_access",
    org_id: "",
    fixed_redirect_port: null,
    custom_endpoints: null,
    allow_insecure_http_issuer: false,
  });
  const [sessionStatus, setSessionStatus] = useState<SkillPassSessionStatusDto | null>(null);
  const [showAdvancedOidc, setShowAdvancedOidc] = useState(false);
  const [browserLogout, setBrowserLogout] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [manualCbUrl, setManualCbUrl] = useState("");

  // Scan state
  const [scanUri, setScanUri] = useState(activeLocalUri);
  const [scanLabel, setScanLabel] = useState("");
  const [scanIsCloud, setScanIsCloud] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanStartedAt, setScanStartedAt] = useState<number>(0);
  const [scanElapsedMs, setScanElapsedMs] = useState<number>(0);
  const [scanPickerOpen, setScanPickerOpen] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);

  // Global search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<CatalogSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Vault init / unlock / secret creation
  const [masterPass, setMasterPass] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [generatedPhrase, setGeneratedPhrase] = useState<string | null>(null);
  const [copiedPhrase, setCopiedPhrase] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [secName, setSecName] = useState("");
  const [secKind, setSecKind] = useState("ai_api");
  const [secVal, setSecVal] = useState("");
  const [authSavedMsg, setAuthSavedMsg] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (activeLocalUri.startsWith("local://")) {
      setScanUri(activeLocalUri);
    }
  }, [activeLocalUri]);

  const refreshAll = useCallback(async () => {
    try {
      const [st, vols, secs, auth, sess] = await Promise.all([
        api.vaultStatus(),
        api.catalogVolumes(),
        api.vaultListSecrets(),
        api.vaultGetSkillPass(),
        api.authStatus(),
      ]);
      setStatus(st);
      setVolumes(vols);
      setSecrets(secs);
      setAuthCfg({
        ...auth,
        scopes: auth.scopes || "openid profile email offline_access",
        org_id: auth.org_id || "",
        fixed_redirect_port: auth.fixed_redirect_port ?? null,
        custom_endpoints: auth.custom_endpoints ?? null,
        allow_insecure_http_issuer: Boolean(auth.allow_insecure_http_issuer),
      });
      setSessionStatus(sess);
      onAuthChanged?.(sess);
    } catch (e) {
      setVaultError(e instanceof Error ? e.message : String(e));
    }
  }, [onAuthChanged]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // Poll auth status while browser login is in progress
  useEffect(() => {
    if (!sessionStatus?.login_in_progress) return;
    const id = window.setInterval(async () => {
      try {
        const next = await api.authStatus();
        setSessionStatus(next);
        onAuthChanged?.(next);
        if (!next.login_in_progress) {
          void focusMainWindow();
          refreshAll();
        }
      } catch {
        // Ignore transient polling error
      }
    }, 1500);
    return () => window.clearInterval(id);
  }, [sessionStatus?.login_in_progress, onAuthChanged, refreshAll]);

  useEffect(() => {
    if (!scanning) {
      setScanElapsedMs(0);
      return;
    }
    const id = window.setInterval(() => {
      setScanElapsedMs(Date.now() - scanStartedAt);
    }, 100);
    return () => window.clearInterval(id);
  }, [scanning, scanStartedAt]);

  const runCatalogScan = async (
    targetUri = scanUri,
    targetLabel = scanLabel,
    targetIsCloud = scanIsCloud
  ) => {
    const cleanUri = targetUri.trim() || "local:///";
    if (scanning) return;
    setScanning(true);
    setScanStartedAt(Date.now());
    setScanMsg(null);
    setVaultError(null);
    try {
      const res = await api.catalogScan({
        uri: cleanUri,
        label: targetLabel.trim() || undefined,
        is_cloud: targetIsCloud,
      });
      setScanMsg(
        isHu
          ? `Indexelve: ${res.label} (${res.scanned_files} fájl, ${res.hashed_files} új BLAKE3 hash)`
          : `Indexed: ${res.label} (${res.scanned_files} files, ${res.hashed_files} newly hashed)`
      );
      await refreshAll();
      onVolumesChanged();
    } catch (e) {
      setVaultError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const handleScan = () => runCatalogScan(scanUri, scanLabel, scanIsCloud);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!searchQuery.trim()) {
      setSearchHits([]);
      return;
    }
    setSearching(true);
    try {
      const hits = await api.catalogSearch(searchQuery.trim(), 120);
      setSearchHits(hits);
    } catch (e) {
      setVaultError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  };

  const dotClass = (level: string) =>
    level === "green_three_plus"
      ? "green"
      : level === "yellow_two_copies"
      ? "yellow"
      : level === "red_one_copy"
      ? "red"
      : "unknown";

  return (
    <div className="vault-workspace">
      <div className="vault-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Database size={20} />
          <div>
            <strong>
              {isHu ? "SkillPass Vault & 3-2-1 Adatvagyon-katalógus" : "SkillPass Vault & 3-2-1 Asset Catalog"}
            </strong>
            <div className="dict-ref">
              {status?.initialized
                ? status.unlocked
                  ? isHu
                    ? "Vault feloldva (DEK aktív a memóriában)"
                    : "Vault unlocked (DEK active in memory)"
                  : isHu
                  ? "Vault zárolva"
                  : "Vault locked"
                : isHu
                ? "Még nincs inicializálva"
                : "Not initialized yet"}
            </div>
          </div>
        </div>

        <div className="settings-tabs" style={{ marginBottom: 0, borderBottom: "none", paddingBottom: 0 }}>
          <button
            className={`btn-sm ${tab === "catalog" ? "primary" : ""}`}
            onClick={() => setTab("catalog")}
          >
            <HardDrive size={13} /> {isHu ? "3-2-1 Katalógus" : "3-2-1 Catalog"}
          </button>
          <button
            className={`btn-sm ${tab === "search" ? "primary" : ""}`}
            onClick={() => setTab("search")}
          >
            <Search size={13} /> {isHu ? "Globális keresés (Ctrl+K)" : "Global Search (Ctrl+K)"}
          </button>
          <button
            className={`btn-sm ${tab === "secrets" ? "primary" : ""}`}
            onClick={() => setTab("secrets")}
          >
            <KeyRound size={13} /> {isHu ? "Titkos Kulcstár" : "Encrypted Secrets"} ({secrets.length})
          </button>
          <button
            className={`btn-sm ${tab === "skillpass" ? "primary" : ""}`}
            onClick={() => setTab("skillpass")}
          >
            <ShieldCheck size={13} /> SkillPass.ID
          </button>
        </div>
      </div>

      {vaultError && <div className="viewer-warn">{vaultError}</div>}

      {/* KPI Strip */}
      <div className="vault-kpi-grid">
        <div className="vault-kpi-card">
          <span>{isHu ? "Indexelt tárolók" : "Indexed Volumes"}</span>
          <strong>{status?.total_volumes ?? 0}</strong>
        </div>
        <div className="vault-kpi-card">
          <span>🔴 {isHu ? "1 példány (Veszélyben)" : "1 Copy (At Risk)"}</span>
          <strong style={{ color: "#ef4444" }}>{status?.red_files ?? 0}</strong>
        </div>
        <div className="vault-kpi-card">
          <span>🟡 {isHu ? "2 példány (Részleges)" : "2 Copies (Partial)"}</span>
          <strong style={{ color: "#f59e0b" }}>{status?.yellow_files ?? 0}</strong>
        </div>
        <div className="vault-kpi-card">
          <span>🟢 {isHu ? "3+ helyen (Biztonságos)" : "3+ Copies (Safe)"}</span>
          <strong style={{ color: "#22c55e" }}>{status?.green_files ?? 0}</strong>
        </div>
      </div>

      {tab === "catalog" && (
        <div className="vault-body">
          {/* 3-2-1 Health Coverage Bar */}
          {(() => {
            const red = status?.red_files ?? 0;
            const yellow = status?.yellow_files ?? 0;
            const green = status?.green_files ?? 0;
            const total = red + yellow + green;
            const greenPct = total > 0 ? Math.round((green / total) * 100) : 0;
            const yellowPct = total > 0 ? Math.round((yellow / total) * 100) : 0;
            const redPct = total > 0 ? Math.max(0, 100 - greenPct - yellowPct) : 0;
            return total > 0 ? (
              <div className="vault-health-card">
                <div className="vault-health-head">
                  <strong>
                    {isHu ? "3-2-1 Adatbiztonsági lefedettség" : "3-2-1 Backup Coverage"}
                  </strong>
                  <span className="muted-sm">
                    {greenPct}% {isHu ? "védett (3+ példány)" : "protected (3+ copies)"} ·{" "}
                    {yellowPct}% {isHu ? "részleges" : "partial"} ·{" "}
                    {redPct}% {isHu ? "egypéldányos" : "at risk"}
                  </span>
                </div>
                <div className="vault-health-track">
                  {greenPct > 0 && (
                    <div className="vault-health-seg green" style={{ width: `${greenPct}%` }} />
                  )}
                  {yellowPct > 0 && (
                    <div className="vault-health-seg yellow" style={{ width: `${yellowPct}%` }} />
                  )}
                  {redPct > 0 && (
                    <div className="vault-health-seg red" style={{ width: `${redPct}%` }} />
                  )}
                </div>
              </div>
            ) : null;
          })()}

          <div className="ws-card" style={{ flexWrap: "wrap", gap: 10 }}>
            <input
              className="path-input"
              style={{ flex: "2 1 180px", minWidth: 0 }}
              value={scanUri}
              onChange={(e) => setScanUri(e.target.value)}
              placeholder="local:///Users/..."
            />
            <button
              type="button"
              className="btn-sm"
              onClick={() => setScanPickerOpen(true)}
            >
              <FolderOpen size={13} /> {t("picker.browse")}
            </button>
            <input
              className="filter-input"
              style={{ width: 170 }}
              value={scanLabel}
              onChange={(e) => setScanLabel(e.target.value)}
              placeholder={isHu ? "Címke (pl. Piros USB)" : "Label (e.g. Red USB)"}
            />
            <label className="modal-check" style={{ marginBottom: 0 }}>
              <input
                type="checkbox"
                checked={scanIsCloud}
                onChange={(e) => setScanIsCloud(e.target.checked)}
              />
              <span>{isHu ? "Felhő tároló" : "Cloud mirror"}</span>
            </label>
            <button className="btn-sm primary" disabled={scanning} onClick={handleScan}>
              <RefreshCw size={13} className={scanning ? "spin" : ""} />{" "}
              {scanning
                ? isHu
                  ? "Indexelés…"
                  : "Indexing…"
                : isHu
                ? "Mappa BLAKE3 indexelése"
                : "Index Folder (BLAKE3)"}
            </button>
          </div>

          {scanning && (
            <div className="drive-scan-banner">
              <div className="drive-scan-banner-head">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div className="drive-scan-radar" aria-hidden="true">
                    <Activity size={16} />
                  </div>
                  <div>
                    <strong>
                      {isHu ? "3-2-1 Katalógus BLAKE3 szkennelés:" : "3-2-1 Catalog Scan:"}{" "}
                      {scanLabel || scanUri}
                    </strong>
                    <div className="muted-sm">
                      {isHu
                        ? "Fájlok kriptográfiai ujjlenyomatának és másolatszámainak elemzése…"
                        : "Computing BLAKE3 hashes & 3-2-1 redundancy counts…"}
                    </div>
                  </div>
                </div>
                <div className="drive-scan-timer mono-num">
                  ⏱ {Math.floor(scanElapsedMs / 1000)}s
                </div>
              </div>
              <div className="drive-scan-progress-track">
                <div className="drive-scan-progress-wave" />
              </div>
            </div>
          )}

          {scanMsg && <div className="dict-status">{scanMsg}</div>}

          <div className="vault-list">
            {volumes.length === 0 ? (
              <div className="vault-hero-empty">
                <div className="vault-hero-icon">
                  <ShieldCheck size={32} color="#fff" />
                </div>
                <h3>
                  {isHu
                    ? "Még nincs indexelt tároló a 3-2-1 Adatvagyon-katalógusban"
                    : "No volumes indexed in your 3-2-1 Asset Catalog yet"}
                </h3>
                <p className="muted" style={{ maxWidth: 520, margin: "0 auto" }}>
                  {isHu
                    ? "Indíts egy gyors BLAKE3 leltárszkennelést: azonnal látod, mely fájlok vannak veszélyben (1 példány), hol van már 2 mentésed, és mely fájlok védettek teljes 3-2-1 szabály szerint — offline meghajtókon is kereshetően."
                    : "Run a quick BLAKE3 scan to detect single-copy files at risk and search across offline & cloud volumes."}
                </p>
                <div className="vault-hero-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={scanning}
                    onClick={() =>
                      void runCatalogScan(
                        scanUri || "local:///",
                        scanLabel || tr("Aktív tároló", "Active Volume"),
                        scanIsCloud
                      )
                    }
                  >
                    <Sparkles size={15} />{" "}
                    {isHu ? "3-2-1 Szkennelés indítása most" : "Start 3-2-1 Scan Now"}
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={scanning}
                    onClick={() => setScanPickerOpen(true)}
                  >
                    <FolderOpen size={14} /> {isHu ? "Másik mappa kiválasztása…" : "Choose folder…"}
                  </button>
                </div>
              </div>
            ) : (
              volumes.map((v) => (
                <div key={v.id} className="ws-card vault-vol-card">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {v.is_cloud ? <Cloud size={15} color="#0EA5E9" /> : <HardDrive size={15} color="#2563EB" />}
                      <strong>{v.label}</strong>
                      <code>{v.id}</code>
                      <span className={`pill-badge ${v.is_online ? "ok" : "warn"}`}>
                        {v.is_online ? "Online" : "Offline"}
                      </span>
                    </div>
                    <div className="dict-ref" style={{ marginTop: 4 }}>
                      {v.mount_path} · <strong>{v.file_count.toLocaleString(bcp47)}</strong> {isHu ? "fájl" : "files"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {v.is_online && (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={scanning}
                        onClick={() =>
                          void runCatalogScan(
                            v.mount_path.startsWith("local://")
                              ? v.mount_path
                              : `local://${v.mount_path.replace(/\\/g, "/")}`,
                            v.label,
                            v.is_cloud
                          )
                        }
                        title={isHu ? "Tároló újraszkennelése" : "Re-scan volume"}
                      >
                        <RefreshCw size={12} /> {isHu ? "Újraszkennelés" : "Re-scan"}
                      </button>
                    )}
                    <button
                      className="btn-sm primary"
                      onClick={() => onOpenCatalogUri(`catalog://${v.id}/`)}
                    >
                      <FolderSearch size={13} />{" "}
                      {isHu ? "Böngészés (catalog://)" : "Browse (catalog://)"}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === "search" && (
        <div className="vault-body">
          <form onSubmit={handleSearch} className="dict-add-row">
            <input
              autoFocus
              className="filter-input"
              style={{ flex: 1 }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isHu ? "Fájlnév vagy útvonal keresése minden online és offline lemezen…" : "Search files across online and offline volumes…"}
            />
            <button type="submit" className="btn-sm primary" disabled={searching}>
              <Search size={13} /> {isHu ? "Keresés" : "Search"}
            </button>
          </form>

          <div className="vault-list">
            {searchHits.map((h) => (
              <div key={`${h.volume_id}-${h.rel_path}`} className="ws-card">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className={`rdot ${dotClass(h.redundancy)}`} />
                    <strong>{h.name}</strong>
                    <span className="pill-badge muted">{h.volume_label}</span>
                    {!h.is_online && <span className="pill-badge warn">Offline</span>}
                    {h.has_cloud && <Cloud size={12} className="badge-cloud" />}
                  </div>
                  <div className="dict-ref" style={{ marginTop: 4 }}>
                    {h.rel_path} · {fmtBytes(h.size)} · {h.copy_count} {isHu ? "helyen:" : "copies:"}{" "}
                    {h.copy_volumes.join(", ")}
                  </div>
                </div>
                <button
                  className="btn-sm"
                  onClick={() => {
                    const target = h.is_online ? h.local_uri : h.catalog_uri;
                    const parent = target.includes("/")
                      ? target.slice(0, target.lastIndexOf("/")) || target
                      : target;
                    onOpenCatalogUri(parent);
                  }}
                >
                  {isHu ? "Mappa megnyitása" : "Open folder"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "secrets" && (
        <div className="vault-body">
          {!status?.initialized ? (
            <div className="faq-card">
              <strong>
                {isHu
                  ? "Vault létrehozása (Argon2id + ChaCha20Poly1305 + BIP39)"
                  : "Initialize Encrypted Vault (Argon2id + ChaCha20Poly1305 + BIP39)"}
              </strong>
              <p>
                {isHu
                  ? "Adj meg egy mesterjelszót (min. 6 karakter). Automatikusan generálunk 12 BIP39 helyreállító szót vészhelyzeti feloldáshoz."
                  : "Choose a master password (min 6 chars). A 12-word BIP39 recovery phrase will be generated once."}
              </p>
              <div className="dict-add-row">
                <input
                  type="password"
                  className="filter-input"
                  style={{ flex: 1 }}
                  value={masterPass}
                  onChange={(e) => setMasterPass(e.target.value)}
                  placeholder={isHu ? "Mesterjelszó…" : "Master password…"}
                />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    setVaultError(null);
                    try {
                      const res = await api.vaultInit(masterPass);
                      setGeneratedPhrase(res.recovery_phrase);
                      setMasterPass("");
                      await refreshAll();
                    } catch (e) {
                      setVaultError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <Unlock size={13} /> {isHu ? "Vault létrehozása" : "Initialize Vault"}
                </button>
              </div>
            </div>
          ) : !status.unlocked ? (
            <div className="faq-card">
              <strong>{isHu ? "Vault feloldása" : "Unlock Vault"}</strong>
              <div className="dict-add-row">
                <input
                  type="password"
                  className="filter-input"
                  style={{ flex: 1 }}
                  value={masterPass}
                  onChange={(e) => setMasterPass(e.target.value)}
                  placeholder={isHu ? "Mesterjelszó…" : "Master password…"}
                />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    setVaultError(null);
                    try {
                      await api.vaultUnlock({ password: masterPass });
                      setMasterPass("");
                      await refreshAll();
                    } catch (e) {
                      setVaultError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <Unlock size={13} /> {isHu ? "Feloldás jelszóval" : "Unlock"}
                </button>
              </div>
              <div className="dict-add-row">
                <input
                  className="filter-input"
                  style={{ flex: 1 }}
                  value={recoveryInput}
                  onChange={(e) => setRecoveryInput(e.target.value)}
                  placeholder={isHu ? "Vagy 12 szavas BIP39 helyreállító kifejezés…" : "Or 12-word BIP39 recovery phrase…"}
                />
                <button
                  className="btn-sm"
                  onClick={async () => {
                    setVaultError(null);
                    try {
                      await api.vaultUnlock({ recovery_phrase: recoveryInput });
                      setRecoveryInput("");
                      await refreshAll();
                    } catch (e) {
                      setVaultError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  {isHu ? "Feloldás szavakkal" : "Unlock with phrase"}
                </button>
              </div>
            </div>
          ) : (
            <>
              {generatedPhrase && (
                <div className="faq-first-box" style={{ flexDirection: "column", alignItems: "stretch" }}>
                  <strong>
                    {isHu
                      ? "12 szavas BIP39 helyreállító szavaid (mentsd el biztonságos helyre!):"
                      : "Your 12-word BIP39 Recovery Phrase (store offline safely!):"}
                  </strong>
                  <code style={{ padding: 8, background: "var(--panel)", borderRadius: 6 }}>
                    {generatedPhrase}
                  </code>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="btn-sm primary"
                      onClick={() => {
                        navigator.clipboard?.writeText(generatedPhrase);
                        setCopiedPhrase(true);
                      }}
                    >
                      <Copy size={13} />{" "}
                      {copiedPhrase ? tr("Másolva!", "Copied!") : tr("Szavak másolása", "Copy phrase")}
                    </button>
                    <button className="btn-sm" onClick={() => setGeneratedPhrase(null)}>
                      {tr("Elrejtés", "Hide")}
                    </button>
                  </div>
                </div>
              )}

              <div className="ws-card" style={{ flexWrap: "wrap", gap: 8 }}>
                <input
                  className="filter-input"
                  style={{ width: 160 }}
                  value={secName}
                  onChange={(e) => setSecName(e.target.value)}
                  placeholder={isHu ? "Kulcs neve" : "Secret name"}
                />
                <select
                  className="lang-select"
                  value={secKind}
                  onChange={(e) => setSecKind(e.target.value)}
                >
                  <option value="ai_api">AI API Key (BYOK)</option>
                  <option value="ssh_key">{tr("SSH / SFTP Kulcs", "SSH / SFTP Key")}</option>
                  <option value="folder_key">{tr("Mappakulcs (FP-FLD)", "Folder Key (FP-FLD)")}</option>
                  <option value="server_cred">{tr("Szerver jelszó / token", "Server password / token")}</option>
                </select>
                <input
                  type="password"
                  className="filter-input"
                  style={{ flex: 1, minWidth: 180 }}
                  value={secVal}
                  onChange={(e) => setSecVal(e.target.value)}
                  placeholder={isHu ? "Titkos érték…" : "Secret value…"}
                />
                <button
                  className="btn-sm primary"
                  disabled={!secName.trim() || !secVal.trim()}
                  onClick={async () => {
                    setVaultError(null);
                    try {
                      await api.vaultPutSecret({
                        name: secName.trim(),
                        kind: secKind,
                        value: secVal,
                      });
                      setSecName("");
                      setSecVal("");
                      await refreshAll();
                    } catch (e) {
                      setVaultError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <Plus size={13} /> {isHu ? "Mentés Vaultba" : "Store Secret"}
                </button>
                <button
                  className="btn-sm warn"
                  onClick={async () => {
                    await api.vaultLock();
                    await refreshAll();
                  }}
                >
                  <Lock size={13} /> {isHu ? "Zárolás" : "Lock"}
                </button>
              </div>
            </>
          )}

          <div className="vault-list">
            {secrets.map((s) => (
              <div key={s.id} className="ws-card">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <KeyRound size={14} />
                    <strong>{s.name}</strong>
                    <span className="pill-badge muted">{s.kind}</span>
                  </div>
                  <div className="dict-ref" style={{ marginTop: 3 }}>
                    {s.preview}
                  </div>
                </div>
                <button
                  className="btn-sm danger"
                  onClick={async () => {
                    await api.vaultDeleteSecret(s.id);
                    await refreshAll();
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "skillpass" && (
        <div className="vault-body">
          <div className="faq-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <strong>
                  {isHu
                    ? "SkillPass.ID — RFC 8252 / OIDC + PKCE Belépés"
                    : "SkillPass.ID — RFC 8252 / OIDC + PKCE Sign-In"}
                </strong>
                <div className="sp-auth-sub">
                  {t("auth.rfc8252_hint")}
                </div>
              </div>
              <span className="pill-badge">
                {sessionStatus?.storage_backend || "OS Keychain"}
              </span>
            </div>

            {sessionStatus?.needs_reauth && (
              <div className="sp-auth-warn">
                <AlertTriangle size={15} />
                <span>{t("auth.reauth_banner")}</span>
              </div>
            )}

            {(authError || sessionStatus?.last_error) && (
              <div className="sp-auth-err">
                <AlertTriangle size={14} />
                <span>{authError || sessionStatus?.last_error}</span>
              </div>
            )}

            <div className="sp-auth-session-card">
              {sessionStatus?.authenticated ? (
                <>
                  <div className="sp-auth-user-row">
                    <div className="sp-auth-avatar">
                      <UserCheck size={18} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>
                        {sessionStatus.user?.name || sessionStatus.user?.preferred_username || sessionStatus.user?.email || sessionStatus.user?.sub}
                      </div>
                      <div style={{ fontSize: 12, opacity: 0.78 }}>
                        {sessionStatus.user?.email || "—"} · <code>{sessionStatus.user?.sub}</code>
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.65, marginTop: 2 }}>
                        Refresh token:{" "}
                        {sessionStatus.has_refresh_token
                          ? sessionStatus.storage_backend
                          : tr("Memória", "Memory")}
                        {sessionStatus.access_token_expires_at_ms
                          ? ` · ${tr("Access token lejárat:", "Access token expires:")} ${new Date(sessionStatus.access_token_expires_at_ms).toLocaleTimeString(bcp47)}`
                          : ""}
                      </div>
                    </div>
                  </div>
                  <div className="sp-auth-actions">
                    <button
                      className="btn-sm"
                      disabled={authBusy}
                      onClick={async () => {
                        setAuthBusy(true);
                        setAuthError(null);
                        try {
                          const st = await api.authRefresh(true);
                          setSessionStatus(st);
                          onAuthChanged?.(st);
                        } catch (e) {
                          setAuthError(e instanceof Error ? e.message : String(e));
                        } finally {
                          setAuthBusy(false);
                        }
                      }}
                    >
                      <RefreshCw size={13} /> {t("auth.refresh")}
                    </button>
                    <button
                      className="btn-sm"
                      disabled={authBusy}
                      onClick={async () => {
                        setAuthBusy(true);
                        setAuthError(null);
                        try {
                          const st = await api.authUserinfo();
                          setSessionStatus(st);
                          onAuthChanged?.(st);
                        } catch (e) {
                          setAuthError(e instanceof Error ? e.message : String(e));
                        } finally {
                          setAuthBusy(false);
                        }
                      }}
                    >
                      <ShieldCheck size={13} /> {t("auth.userinfo")}
                    </button>
                    <button
                      className="btn-sm danger"
                      disabled={authBusy}
                      onClick={async () => {
                        setAuthBusy(true);
                        setAuthError(null);
                        try {
                          const st = await api.authLogout({ revoke: true, browser_logout: browserLogout });
                          setSessionStatus(st);
                          onAuthChanged?.(st);
                          await refreshAll();
                        } catch (e) {
                          setAuthError(e instanceof Error ? e.message : String(e));
                        } finally {
                          setAuthBusy(false);
                        }
                      }}
                    >
                      <LogOut size={13} /> {t("auth.signout")}
                    </button>
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, opacity: 0.8 }}>
                    <input
                      type="checkbox"
                      checked={browserLogout}
                      onChange={(e) => setBrowserLogout(e.target.checked)}
                    />
                    <span>{t("auth.browser_logout")}</span>
                  </label>
                </>
              ) : (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div className="sp-auth-actions">
                    {!sessionStatus?.login_in_progress ? (
                      <button
                        className="btn-sm primary"
                        disabled={authBusy}
                        onClick={async () => {
                          setAuthBusy(true);
                          setAuthError(null);
                          try {
                            await api.authUpdateConfig(authCfg);
                            const { start, status, opened } = await startSkillPassLogin();
                            if (!opened && start.browser_warning) {
                              setAuthError(start.browser_warning);
                            }
                            setSessionStatus(status);
                            onAuthChanged?.(status);
                          } catch (e) {
                            setAuthError(e instanceof Error ? e.message : String(e));
                          } finally {
                            setAuthBusy(false);
                          }
                        }}
                      >
                        <LogIn size={14} /> {t("auth.signin")}
                      </button>
                    ) : (
                      <>
                        <span className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <RefreshCw size={12} className="spin" /> {t("auth.signing_in")}
                        </span>
                        {sessionStatus.pending_auth_url && (
                          <button
                            type="button"
                            className="btn-sm primary"
                            onClick={() =>
                              openAuthBrowserUrl(sessionStatus.pending_auth_url!)
                            }
                          >
                            <ExternalLink size={13} /> {t("auth.reopen_browser")}
                          </button>
                        )}
                        <button
                          className="btn-sm"
                          onClick={async () => {
                            const st = await api.authCancelLogin();
                            setSessionStatus(st);
                            onAuthChanged?.(st);
                          }}
                        >
                          {t("auth.cancel")}
                        </button>
                        <div style={{ display: "flex", gap: 6, width: "100%", marginTop: 6 }}>
                          <input
                            value={manualCbUrl}
                            onChange={(e) => setManualCbUrl(e.target.value)}
                            placeholder={
                              isHu
                                ? "Ha a 127.0.0.1 callback hiba van, másold be ide a böngésző teljes URL-jét…"
                                : "If 127.0.0.1 failed, paste full browser callback URL here…"
                            }
                            style={{ flex: 1 }}
                          />
                          <button
                            type="button"
                            className="btn-sm primary"
                            disabled={authBusy || !manualCbUrl.trim()}
                            onClick={async () => {
                              setAuthBusy(true);
                              setAuthError(null);
                              try {
                                const st = await api.authCompleteCallback(manualCbUrl.trim());
                                setManualCbUrl("");
                                setSessionStatus(st);
                                onAuthChanged?.(st);
                              } catch (e) {
                                setAuthError(e instanceof Error ? e.message : String(e));
                              } finally {
                                setAuthBusy(false);
                              }
                            }}
                          >
                            {isHu ? "Befejezés" : "Complete"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="sp-preset-row">
              <span style={{ fontSize: 12, opacity: 0.72 }}>
                {isHu ? "Környezet:" : "Environment:"}
              </span>
              <button
                className="btn-xs"
                onClick={() =>
                  setAuthCfg({
                    ...authCfg,
                    issuer_url: "https://skillpass.id",
                    allow_insecure_http_issuer: false,
                    custom_endpoints: null,
                  })
                }
              >
                {tr("Éles (skillpass.id)", "Production (skillpass.id)")}
              </button>
              <button
                className="btn-xs"
                onClick={() =>
                  setAuthCfg({
                    ...authCfg,
                    issuer_url: "http://localhost:4444",
                    allow_insecure_http_issuer: true,
                    custom_endpoints: null,
                  })
                }
              >
                {tr("Lokális Dev (localhost:4444)", "Local Dev (localhost:4444)")}
              </button>
            </div>

            <div className="sp-auth-grid">
              <label className="modal-field">
                <span>Issuer URL</span>
                <input
                  className="path-input"
                  value={authCfg.issuer_url}
                  onChange={(e) => setAuthCfg({ ...authCfg, issuer_url: e.target.value })}
                />
              </label>
              <label className="modal-field">
                <span>Client ID</span>
                <input
                  className="path-input"
                  value={authCfg.client_id}
                  onChange={(e) => setAuthCfg({ ...authCfg, client_id: e.target.value })}
                />
              </label>
              <label className="modal-field">
                <span>Scopes</span>
                <input
                  className="path-input"
                  value={authCfg.scopes ?? "openid profile email offline_access"}
                  onChange={(e) => setAuthCfg({ ...authCfg, scopes: e.target.value })}
                />
              </label>
              <label className="modal-field">
                <span>{isHu ? "Szervezet UUID (org, opcionális)" : "Organization UUID (org, optional)"}</span>
                <input
                  className="path-input"
                  placeholder={tr("pl. 550e8400-e29b-41d4-...", "e.g. 550e8400-e29b-41d4-...")}
                  value={authCfg.org_id ?? ""}
                  onChange={(e) => setAuthCfg({ ...authCfg, org_id: e.target.value })}
                />
              </label>
              <label className="modal-field">
                <span>{isHu ? "Fix loopback port (üres = automatikus)" : "Fixed loopback port (empty = auto)"}</span>
                <input
                  className="path-input"
                  type="number"
                  placeholder={tr("pl. 53682", "e.g. 53682")}
                  value={authCfg.fixed_redirect_port ?? ""}
                  onChange={(e) =>
                    setAuthCfg({
                      ...authCfg,
                      fixed_redirect_port: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, paddingTop: 18 }}>
                <input
                  type="checkbox"
                  checked={Boolean(authCfg.allow_insecure_http_issuer)}
                  onChange={(e) =>
                    setAuthCfg({ ...authCfg, allow_insecure_http_issuer: e.target.checked })
                  }
                />
                <span>{isHu ? "HTTP engedélyezése localhost/dev módban" : "Allow HTTP for localhost dev stack"}</span>
              </label>
            </div>

            <div>
              <button
                className="btn-xs"
                onClick={() => {
                  setShowAdvancedOidc((v) => !v);
                  if (!authCfg.custom_endpoints) {
                    setAuthCfg({ ...authCfg, custom_endpoints: { ...EMPTY_OVERRIDES } });
                  }
                }}
              >
                {showAdvancedOidc
                  ? isHu ? "Kézi OIDC végpontok elrejtése" : "Hide manual OIDC endpoints"
                  : isHu ? "Kézi OIDC végpontok (sios-test SSH-alagút)" : "Manual OIDC endpoints (sios-test SSH tunnel)"}
              </button>
            </div>

            {showAdvancedOidc && (
              <div className="sp-auth-grid">
                {(
                  [
                    ["authorization_endpoint", "Authorization Endpoint"],
                    ["token_endpoint", "Token Endpoint"],
                    ["userinfo_endpoint", "UserInfo Endpoint"],
                    ["jwks_uri", "JWKS URI"],
                    ["revocation_endpoint", "Revocation Endpoint"],
                    ["end_session_endpoint", "End Session Endpoint"],
                  ] as const
                ).map(([field, label]) => (
                  <label className="modal-field" key={field}>
                    <span>{label}</span>
                    <input
                      className="path-input"
                      value={authCfg.custom_endpoints?.[field] ?? ""}
                      onChange={(e) =>
                        setAuthCfg({
                          ...authCfg,
                          custom_endpoints: {
                            ...(authCfg.custom_endpoints ?? { ...EMPTY_OVERRIDES }),
                            [field]: e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button
                className="btn-sm primary"
                onClick={async () => {
                  setAuthError(null);
                  try {
                    const ov = authCfg.custom_endpoints;
                    const hasAnyOv =
                      ov && Object.values(ov).some((v) => typeof v === "string" && v.trim() !== "");
                    const payload: SkillPassAuthConfig = {
                      ...authCfg,
                      custom_endpoints: hasAnyOv ? ov : null,
                    };
                    const saved = await api.authUpdateConfig(payload);
                    setAuthCfg(saved);
                    setAuthSavedMsg(true);
                    window.setTimeout(() => setAuthSavedMsg(false), 2000);
                    await refreshAll();
                  } catch (e) {
                    setAuthError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                {isHu ? "Beállítás mentése" : "Save Config"}
              </button>
              {authSavedMsg && (
                <span className="dict-status">
                  <Check size={12} /> {isHu ? "Elmentve!" : "Saved!"}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
      {scanPickerOpen && (
        <FolderPickerModal
          initialUri={scanUri || activeLocalUri || "local:///"}
          onSelect={(uri) => {
            setScanUri(uri);
            if (!scanLabel.trim()) {
              setScanLabel(uri.replace(/\/+$/, "").split("/").pop() || tr("Mappa", "Folder"));
            }
          }}
          onClose={() => setScanPickerOpen(false)}
        />
      )}
    </div>
  );
};
