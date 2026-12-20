import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Cloud,
  Edit3,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  HardDrive,
  HelpCircle,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api, openExternalBrowserUrl } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { useI18n } from "../i18n/I18nContext";
import type { CloudConnectionDto, ProjectDto } from "../types/api";

interface CloudPassViewProps {
  onOpenUriInFilePass?: (uri: string) => void;
  onShowToast: (msg: string) => void;
}

interface ProviderMeta {
  id: string;
  name: string;
  defaultPort: number;
  defaultHost: string;
  color: string;
  tagline: string;
  consoleUrl: string;
  helpTitle: string;
  helpSteps: string[];
}

function getCloudProviders(tr: (hu: string, en: string) => string): ProviderMeta[] {
  return [
    {
      id: "google_drive",
      name: "Google Drive",
      defaultPort: 443,
      defaultHost: "drive.google.com",
      color: "#2563eb",
      tagline: "Google Workspace & Drive OAuth / Service Account",
      consoleUrl: "https://console.cloud.google.com/apis/credentials",
      helpTitle: tr(
        "Google Drive beállítás weben (Google Cloud Console)",
        "Google Drive Web Setup (Google Cloud Console)"
      ),
      helpSteps: [
        tr(
          "Nyisd meg a console.cloud.google.com/apis/credentials oldalt és válaszd ki a projekted.",
          "Open console.cloud.google.com/apis/credentials and select your project."
        ),
        tr(
          "Engedélyezd a Google Drive API-t (APIs & Services -> Library -> Google Drive API).",
          "Enable the Google Drive API (APIs & Services -> Library -> Google Drive API)."
        ),
        tr(
          "Hozz létre egy OAuth 2.0 Client ID-t (Desktop app) vagy Service Account JSON kulcsot.",
          "Create an OAuth 2.0 Client ID (Desktop app) or a Service Account JSON key."
        ),
        tr(
          "Másold be a Refresh Tokent / JSON kulcsot a Vault titkos mezőbe itt lent!",
          "Paste the Refresh Token / JSON key into the Vault secret field below!"
        ),
      ],
    },
    {
      id: "onedrive",
      name: "OneDrive",
      defaultPort: 443,
      defaultHost: "onedrive.live.com",
      color: "#0284c7",
      tagline: "Microsoft 365 & OneDrive Graph API",
      consoleUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
      helpTitle: tr(
        "Microsoft OneDrive beállítás weben (Azure Entra ID)",
        "Microsoft OneDrive Web Setup (Azure Entra ID)"
      ),
      helpSteps: [
        tr(
          "Nyisd meg az Azure App Registrations felületet (portal.azure.com).",
          "Open Azure App Registrations (portal.azure.com)."
        ),
        tr(
          "Hozd létre az új regisztrációt, majd az API Permissions alatt add hozzá a Files.ReadWrite.All jogosultságot.",
          "Create a new app registration, then add the Files.ReadWrite.All permission under API Permissions."
        ),
        tr(
          "A Certificates & Secrets menüben generálj egy új Client Secret értéket.",
          "Generate a new Client Secret under Certificates & Secrets."
        ),
        tr(
          "Illeszd be a titkot ide — a SkillPass Vault biztonságosan tárolja.",
          "Paste the secret here — SkillPass Vault stores it securely."
        ),
      ],
    },
    {
      id: "s3",
      name: "Amazon S3",
      defaultPort: 443,
      defaultHost: "s3.amazonaws.com",
      color: "#d97706",
      tagline: tr(
        "AWS S3 vagy S3-kompatibilis MinIO / Wasabi",
        "AWS S3 or S3-compatible MinIO / Wasabi"
      ),
      consoleUrl: "https://console.aws.amazon.com/iam/home#/users",
      helpTitle: tr(
        "Amazon S3 beállítás weben (AWS IAM & S3 Console)",
        "Amazon S3 Web Setup (AWS IAM & S3 Console)"
      ),
      helpSteps: [
        tr(
          "Az AWS S3 konzolon hozd létre vagy válaszd ki a Bucket-et (pl. ceges-archiv-2026) és írd fel a Régiót (pl. eu-central-1).",
          "In the AWS S3 console, create or select your bucket (e.g. company-archive-2026) and note the Region (e.g. eu-central-1)."
        ),
        tr(
          "Lépj az IAM -> Users menüpontba -> Create Access Key.",
          "Go to IAM -> Users -> Create Access Key."
        ),
        tr(
          "A Felhasználó mezőbe az Access Key ID, a Jelszó / Kulcs mezőbe a Secret Access Key kerüljön.",
          "Enter the Access Key ID in the User/Key field and the Secret Access Key in the Secret field."
        ),
      ],
    },
    {
      id: "r2",
      name: "Cloudflare R2",
      defaultPort: 443,
      defaultHost: "r2.cloudflarestorage.com",
      color: "#ea580c",
      tagline: tr("Zero-egress gyors felhőtárhely", "Fast zero-egress cloud object storage"),
      consoleUrl: "https://dash.cloudflare.com/",
      helpTitle: tr(
        "Cloudflare R2 beállítás weben (Cloudflare Dashboard)",
        "Cloudflare R2 Web Setup (Cloudflare Dashboard)"
      ),
      helpSteps: [
        tr(
          "Jelentkezz be a dash.cloudflare.com oldalra -> R2 Object Storage -> Overview.",
          "Sign in at dash.cloudflare.com -> R2 Object Storage -> Overview."
        ),
        tr(
          "Kattints a 'Manage R2 API Tokens' -> 'Create API token' gombra (Read & Write jogosultsággal).",
          "Click 'Manage R2 API Tokens' -> 'Create API token' (with Read & Write permissions)."
        ),
        tr(
          "Másold ki az R2 Endpoint hostot (<account_id>.r2.cloudflarestorage.com), az Access Key-t és a Secretet.",
          "Copy the R2 Endpoint host (<account_id>.r2.cloudflarestorage.com), Access Key, and Secret."
        ),
      ],
    },
    {
      id: "skillpass_space",
      name: "SkillPass.space Cloud",
      defaultPort: 443,
      defaultHost: "app.skillpass.space",
      color: "#059669",
      tagline: tr(
        "Natív SkillPass S3 tárhely (100 MB ingyenes + Space Kreditek)",
        "Native SkillPass S3 storage (100 MB free + Space Credits)"
      ),
      consoleUrl: "https://app.skillpass.space",
      helpTitle: tr("SkillPass.space Cloud beállítás", "SkillPass.space Cloud Setup"),
      helpSteps: [
        tr(
          "Jelentkezz be a SkillPass.ID fiókoddal a jobb felső menüben.",
          "Sign in with your SkillPass.ID account in the top-right menu."
        ),
        tr(
          "A tárhely kvótádat és krediteket az app.skillpass.space és a skillpass.id/hu/account/credits felületen éred el.",
          "View your storage quota and credits at app.skillpass.space and skillpass.id/en/account/credits."
        ),
      ],
    },
    {
      id: "dropbox",
      name: "Dropbox",
      defaultPort: 443,
      defaultHost: "api.dropboxapi.com",
      color: "#2563eb",
      tagline: "Dropbox Business & App Console",
      consoleUrl: "https://www.dropbox.com/developers/apps",
      helpTitle: tr("Dropbox API beállítás weben", "Dropbox API Web Setup"),
      helpSteps: [
        tr(
          "Nyisd meg a dropbox.com/developers/apps oldalt -> Create app (Scoped access, Full Dropbox).",
          "Open dropbox.com/developers/apps -> Create app (Scoped access, Full Dropbox)."
        ),
        tr(
          "A Permissions fülön kapcsold be a files.content.read és files.content.write jogokat.",
          "On the Permissions tab, enable files.content.read and files.content.write."
        ),
        tr(
          "A Settings fülön generálj egy Access Tokent és másold a Vault mezőbe.",
          "On the Settings tab, generate an Access Token and paste it into the Vault field."
        ),
      ],
    },
    {
      id: "webdav",
      name: "WebDAV / Nextcloud",
      defaultPort: 443,
      defaultHost: "cloud.example.com",
      color: "#7c3aed",
      tagline: "Nextcloud, ownCloud, Synology WebDAV",
      consoleUrl: "https://nextcloud.com/",
      helpTitle: tr("Nextcloud / WebDAV beállítás", "Nextcloud / WebDAV Setup"),
      helpSteps: [
        tr(
          "Nyisd meg a Nextcloud webes felületét -> Beállítások -> Biztonság -> Eszközök és munkamenetek.",
          "Open the Nextcloud web UI -> Settings -> Security -> Devices & sessions."
        ),
        tr(
          "Hozz létre egy 'Alkalmazásjelszót' (App Password) néven 'SkillPass Space'.",
          "Create an App Password named 'SkillPass Space'."
        ),
        tr(
          "Hostnak add meg a szerver címet és a távoli útvonalba a /remote.php/dav/files/<felhasználó>/ részt.",
          "Enter the server address as Host and /remote.php/dav/files/<username>/ as Remote Path."
        ),
      ],
    },
    {
      id: "ftp",
      name: "FTP",
      defaultPort: 21,
      defaultHost: "ftp.example.com",
      color: "#0f766e",
      tagline: tr(
        "Klasszikus FTP szerver kapcsolat (port 21)",
        "Classic FTP server connection (port 21)"
      ),
      consoleUrl: "https://app.skillpass.space",
      helpTitle: tr(
        "FTP szerver adatok beszerzése (tárhelyszolgáltató / cPanel)",
        "Getting FTP Server Credentials (Hosting Provider / cPanel)"
      ),
      helpSteps: [
        tr(
          "Nyisd meg a tárhelyszolgáltatód adminisztrációs felületét (cPanel / Plesk / DirectAdmin) -> FTP Accounts.",
          "Open your hosting control panel (cPanel / Plesk / DirectAdmin) -> FTP Accounts."
        ),
        tr(
          "Másold ki az FTP Host nevet (pl. ftp.ceged.hu), portot (21), FTP felhasználónevet és jelszót.",
          "Copy the FTP host (e.g. ftp.company.com), port (21), FTP username, and password."
        ),
      ],
    },
    {
      id: "ftps",
      name: "FTPS (TLS)",
      defaultPort: 990,
      defaultHost: "ftp.example.com",
      color: "#0891b2",
      tagline: tr("Titkosított TLS FTP kapcsolat", "Encrypted TLS FTP connection"),
      consoleUrl: "https://app.skillpass.space",
      helpTitle: tr("FTPS (TLS) beállítás", "FTPS (TLS) Setup"),
      helpSteps: [
        tr(
          "A tárhelyszolgáltatód FTP paneljén válaszd a 'Require Explicit FTP over TLS' vagy implicit port 990 adatokat.",
          "In your hosting FTP panel, select 'Require Explicit FTP over TLS' or implicit port 990 settings."
        ),
        tr(
          "Írd be a hostot, a 990-es (vagy 21-es TLS) portot, és a belépési jelszót.",
          "Enter the host, port 990 (or 21 for explicit TLS), and your login password."
        ),
      ],
    },
    {
      id: "sftp",
      name: "SFTP (SSH)",
      defaultPort: 22,
      defaultHost: "sftp.example.com",
      color: "#4f46e5",
      tagline: tr(
        "SSH alapú biztonságos SFTP szerver (port 22)",
        "SSH-based secure SFTP server (port 22)"
      ),
      consoleUrl: "https://app.skillpass.space",
      helpTitle: tr(
        "SFTP / SSH szerver kapcsolat beállítása",
        "SFTP / SSH Server Connection Setup"
      ),
      helpSteps: [
        tr(
          "VPS vagy tárhely esetén a szolgáltató SSH/SFTP hozzáférési oldalán találod az IP/host címet, a 22-es portot és az SSH felhasználót.",
          "On a VPS or hosting provider, find the IP/host, port 22, and SSH username on the SSH/SFTP access page."
        ),
        tr(
          "Másold be a jelszót vagy privát kulcs jelszavát a Vault titkos mezőbe.",
          "Paste the password or private key passphrase into the Vault secret field."
        ),
      ],
    },
  ];
}

export const CloudPassView: React.FC<CloudPassViewProps> = ({
  onOpenUriInFilePass,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const cloudProviders = React.useMemo(() => getCloudProviders(tr), [tr]);

  const initialCache = useMemo(
    () =>
      readViewCache<{ conns: CloudConnectionDto[]; projects: ProjectDto[] }>("cloudpass_v1"),
    []
  );
  const [conns, setConns] = useState<CloudConnectionDto[]>(() => initialCache?.conns ?? []);
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [testingId, setTestingId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<"mount" | "backup" | null>(null);

  // Create / Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [provider, setProvider] = useState("google_drive");
  const [name, setName] = useState("Google Drive");
  const [host, setHost] = useState("drive.google.com");
  const [port, setPort] = useState(443);
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("eu-central-1");
  const [remotePath, setRemotePath] = useState("/");
  const [username, setUsername] = useState("");
  const [secretPlain, setSecretPlain] = useState("");
  const [usageMode, setUsageMode] = useState<"virtual_drive" | "backup_only" | "both">("both");
  const [mountLabel, setMountLabel] = useState("");
  const [mountLocalDir, setMountLocalDir] = useState("");
  const [backupSchedule, setBackupSchedule] = useState<"manual" | "hourly" | "daily">("daily");
  const [backupSourceUri, setBackupSourceUri] = useState("");

  const activeMeta =
    cloudProviders.find((p) => p.id === provider) || cloudProviders[0];

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [cList, pList] = await Promise.all([
        api.listCloudConnections(),
        api.listProjects().catch(() => [] as ProjectDto[]),
      ]);
      setConns(cList);
      setProjects(pList);
      hasCacheRef.current = true;
      writeViewCache("cloudpass_v1", { conns: cList, projects: pList });
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const selectProvider = (id: string) => {
    const p = cloudProviders.find((x) => x.id === id);
    setProvider(id);
    if (p) {
      setHost(p.defaultHost);
      setPort(p.defaultPort);
      if (!editingId) setName(p.name);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setName(activeMeta.name);
    setSecretPlain("");
    setMountLabel("");
    setMountLocalDir("");
    setBackupSourceUri("");
  };

  const loadForEdit = (c: CloudConnectionDto) => {
    setEditingId(c.id);
    setProvider(c.provider);
    setName(c.name);
    setHost(c.host);
    setPort(c.port);
    setBucket(c.bucket);
    setRegion(c.region);
    setRemotePath(c.remote_path);
    setUsername(c.username);
    setSecretPlain("");
    setUsageMode(
      (c.usage_mode as "virtual_drive" | "backup_only" | "both") || "backup_only"
    );
    setMountLabel(c.mount_label || "");
    setMountLocalDir(c.mount_local_dir || "");
    setBackupSchedule(
      (c.backup_schedule as "manual" | "hourly" | "daily") || "manual"
    );
    setBackupSourceUri(c.backup_source_uri || "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      const saved = await api.upsertCloudConnection({
        id: editingId || undefined,
        name: name.trim(),
        provider,
        host: host.trim(),
        port: Number(port) || 443,
        bucket: bucket.trim(),
        region: region.trim(),
        remote_path: remotePath.trim() || "/",
        username: username.trim(),
        secret_plaintext: secretPlain.trim() || undefined,
        sync_mode: usageMode === "backup_only" ? "backup" : "mount",
        usage_mode: usageMode,
        mount_label: mountLabel.trim() || name.trim(),
        mount_local_dir: mountLocalDir.trim(),
        backup_schedule: backupSchedule,
        backup_source_uri: backupSourceUri.trim(),
      });
      setConns((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
      onShowToast(
        editingId
          ? tr("Felhő kapcsolat frissítve.", "Cloud connection updated.")
          : tr("Felhő / FTP kapcsolat mentve.", "Cloud / FTP connection saved.")
      );
      resetForm();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleMountToggle = async (c: CloudConnectionDto) => {
    try {
      const updated = c.mounted
        ? await api.unmountCloudConnection(c.id)
        : await api.mountCloudConnection(c.id);
      setConns((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      onShowToast(
        updated.mounted
          ? trf("Csatlakoztatva virtuális meghajtóként: {0}", "Mounted as virtual drive: {0}", [updated.mount_local_dir])
          : tr("Virtuális meghajtó lecsatolva.", "Virtual drive unmounted.")
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleTest = async (c: CloudConnectionDto) => {
    setTestingId(c.id);
    try {
      const res = await api.testCloudConnection(c.id);
      if (res.connection) {
        setConns((prev) =>
          prev.map((x) => (x.id === res.connection!.id ? res.connection! : x))
        );
      }
      onShowToast(`${c.name}: ${res.detail} (${res.latency_ms} ms)`);
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setTestingId(null);
    }
  };

  const isFtpLike = ["ftp", "ftps", "sftp", "webdav"].includes(provider);
  const isS3Like = ["s3", "r2", "skillpass_space"].includes(provider);

  return (
    <div className="suite-page">
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Cloud size={22} color="#2563eb" />
          <div>
            <h2 style={{ margin: 0 }}>
              CloudPass — {tr("Felhő meghajtók, Backup & FTP", "Cloud Drives, Backup & FTP")}
            </h2>
            <div className="muted-sm">
              {tr(
                "Csatlakoztasd a Google Drive, OneDrive, S3, Cloudflare R2 vagy FTP tárhelyeket virtuális meghajtóként a FilePass-ba, vagy használd őket automata backup célként.",
                "Mount Google Drive, OneDrive, S3, Cloudflare R2 or FTP/SFTP as FilePass virtual drives or dedicated backup targets."
              )}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={`btn-sm ${showHelp ? "primary" : ""}`}
            onClick={() => setShowHelp((v) => !v)}
          >
            <HelpCircle size={14} />{" "}
            {tr("Hol találom a weben a beállítást?", "Where is web setup?")}
          </button>
          <button type="button" className="icon-btn" onClick={loadAll}>
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* Expandable Web Setup Help Drawer */}
      {showHelp && (
        <div className="cloud-help-drawer">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <HelpCircle size={15} color={activeMeta.color} /> {activeMeta.helpTitle}
            </strong>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn-xs primary"
                onClick={() => openExternalBrowserUrl(activeMeta.consoleUrl)}
              >
                <ExternalLink size={12} /> {tr("Webes felület megnyitása", "Open Web Console")}
              </button>
              <button type="button" className="icon-btn" onClick={() => setShowHelp(false)}>
                <X size={14} />
              </button>
            </div>
          </div>
          <ol className="cloud-help-steps">
            {activeMeta.helpSteps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>
      )}

      {/* Visual Provider Selector */}
      <div className="cloud-provider-grid">
        {cloudProviders.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`cloud-provider-tile ${provider === p.id ? "active" : ""}`}
            onClick={() => selectProvider(p.id)}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
              <span
                className="cloud-provider-dot"
                style={{ background: p.color }}
              />
              <span className="pill-badge">:{p.defaultPort}</span>
            </div>
            <strong>{p.name}</strong>
            <span className="muted-sm">{p.tagline}</span>
          </button>
        ))}
      </div>

      {/* Expressive Connection + Usage Mode Form */}
      <form className="drive-detail-card" onSubmit={handleSave}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <strong>
            {editingId
              ? trf("Kapcsolat szerkesztése ({0})", "Edit connection ({0})", [name])
              : trf("Új {0} kapcsolat beállítása", "Set up new {0} connection", [activeMeta.name])}
          </strong>
          {editingId && (
            <button type="button" className="btn-xs" onClick={resetForm}>
              <X size={12} /> {tr("Új létrehozása", "Create New")}
            </button>
          )}
        </div>

        {/* Step 1: Role / Usage Mode */}
        <div>
          <div className="muted-sm" style={{ marginBottom: 6, fontWeight: 600 }}>
            {tr("1. Mire használjuk ezt a tárhelyet?", "1. How should this storage be used?")}
          </div>
          <div className="cloud-mode-grid">
            <button
              type="button"
              className={`cloud-mode-card ${usageMode === "virtual_drive" ? "active" : ""}`}
              onClick={() => setUsageMode("virtual_drive")}
            >
              <HardDrive size={18} color="#2563eb" />
              <div>
                <strong>{tr("Csak Virtuális Meghajtó", "Virtual Drive Only")}</strong>
                <div className="muted-sm">
                  {tr(
                    "Megjelenik a FilePass meghajtók között, azonnal böngészhető.",
                    "Appears among FilePass drives for instant browsing."
                  )}
                </div>
              </div>
            </button>
            <button
              type="button"
              className={`cloud-mode-card ${usageMode === "backup_only" ? "active" : ""}`}
              onClick={() => setUsageMode("backup_only")}
            >
              <ShieldCheck size={18} color="#059669" />
              <div>
                <strong>{tr("Csak Biztonsági Mentés (Backup)", "Backup Only")}</strong>
                <div className="muted-sm">
                  {tr(
                    "Nem foglal helyet meghajtóként — csak titkosított 3-2-1 mentésre szolgál.",
                    "Does not mount as a drive — used strictly for encrypted 3-2-1 backups."
                  )}
                </div>
              </div>
            </button>
            <button
              type="button"
              className={`cloud-mode-card ${usageMode === "both" ? "active" : ""}`}
              onClick={() => setUsageMode("both")}
            >
              <Cloud size={18} color="#7c3aed" />
              <div>
                <strong>{tr("Mindkettő (Meghajtó + Backup)", "Both (Drive + Backup)")}</strong>
                <div className="muted-sm">
                  {tr(
                    "Virtuális meghajtóként is elérhető, és backup célként is fut.",
                    "Available both as a virtual drive and as a backup target."
                  )}
                </div>
              </div>
            </button>
          </div>
        </div>

        {/* Step 2: Connection Fields */}
        <div className="prj-datasheet-grid">
          <label className="task-modal-field">
            <span>{tr("Kapcsolat neve *", "Connection Name *")}</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr(
                "pl. Céges Google Drive / Synology SFTP",
                "e.g. Work Google Drive / Synology SFTP"
              )}
              required
            />
          </label>
          <label className="task-modal-field">
            <span>{tr("Kiszolgáló / Végpont", "Host / Endpoint")}</span>
            <input value={host} onChange={(e) => setHost(e.target.value)} />
          </label>
          <label className="task-modal-field">
            <span>{tr("Port", "Port")}</span>
            <input
              type="number"
              value={port}
              onChange={(e) => setPort(Number(e.target.value) || 443)}
            />
          </label>
          {isS3Like && (
            <>
              <label className="task-modal-field">
                <span>{tr("Tároló (Bucket)", "Bucket")}</span>
                <input
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  placeholder="my-bucket"
                />
              </label>
              <label className="task-modal-field">
                <span>{tr("Régió", "Region")}</span>
                <input value={region} onChange={(e) => setRegion(e.target.value)} />
              </label>
            </>
          )}
          <label className="task-modal-field">
            <span>{tr("Távoli útvonal", "Remote Path")}</span>
            <input value={remotePath} onChange={(e) => setRemotePath(e.target.value)} />
          </label>
          <label className="task-modal-field">
            <span>
              {isFtpLike
                ? tr("Felhasználónév", "Username")
                : tr("Access Key / Fiók e-mail", "Access Key / Account Email")}
            </span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={isFtpLike ? "ftpuser" : "user@domain.com"}
            />
          </label>
          <label className="task-modal-field">
            <span>
              <KeyRound size={12} style={{ verticalAlign: "middle" }} />{" "}
              {tr("Titkos jelszó / Token (Vault)", "Secret Password / Token (Vault)")}
            </span>
            <input
              type="password"
              value={secretPlain}
              onChange={(e) => setSecretPlain(e.target.value)}
              placeholder={
                editingId
                  ? tr("Üresen hagyva marad a meglévő kulcs", "Leave blank to keep existing key")
                  : tr("Vault titkosítja...", "Encrypted by Vault...")
              }
            />
          </label>

          {usageMode !== "backup_only" && (
            <>
              <label className="task-modal-field">
                <span>{tr("Meghajtó neve a FilePass-ban", "Drive Label in FilePass")}</span>
                <input
                  value={mountLabel}
                  onChange={(e) => setMountLabel(e.target.value)}
                  placeholder={name || tr("☁️ Felhő meghajtó", "☁️ Cloud Drive")}
                />
              </label>
              <label className="task-modal-field">
                <span>{tr("Lokális csatolási mappa", "Local Mount Folder")}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={mountLocalDir}
                    onChange={(e) => setMountLocalDir(e.target.value)}
                    placeholder={tr(
                      "Üres = ~/SkillPassCloud/<név>",
                      "Empty = ~/SkillPassCloud/<name>"
                    )}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setPickerTarget("mount")}
                  >
                    <FolderOpen size={13} />
                  </button>
                </div>
              </label>
            </>
          )}

          {usageMode !== "virtual_drive" && (
            <>
              <label className="task-modal-field">
                <span>{tr("Backup ütemezés", "Backup Schedule")}</span>
                <select
                  value={backupSchedule}
                  onChange={(e) =>
                    setBackupSchedule(e.target.value as "manual" | "hourly" | "daily")
                  }
                >
                  <option value="manual">{tr("Kézi backup", "Manual backup")}</option>
                  <option value="hourly">
                    {tr("Óránkénti automata backup", "Hourly automatic backup")}
                  </option>
                  <option value="daily">
                    {tr("Napi automata backup", "Daily automatic backup")}
                  </option>
                </select>
              </label>
              <label className="task-modal-field">
                <span>{tr("Mentendő helyi mappa", "Local Folder to Back Up")}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={backupSourceUri}
                    onChange={(e) => setBackupSourceUri(e.target.value)}
                    placeholder={tr(
                      "Válassz mentendő mappát...",
                      "Choose a folder to back up..."
                    )}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setPickerTarget("backup")}
                  >
                    <FolderOpen size={13} />
                  </button>
                </div>
              </label>
            </>
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn-xs"
            onClick={() => openExternalBrowserUrl(activeMeta.consoleUrl)}
          >
            <ExternalLink size={12} />{" "}
            {trf("{0} webes konzol megnyitása", "Open {0} Web Console", [activeMeta.name])}
          </button>
          <button type="submit" className="btn-primary">
            <Plus size={14} />{" "}
            {editingId
              ? tr("Módosítás mentése", "Save Changes")
              : tr("Kapcsolat mentése Vaultba", "Save Connection to Vault")}
          </button>
        </div>
      </form>

      {/* Saved Connections */}
      {loading && conns.length === 0 ? (
        <ModuleSkeleton variant="cards" />
      ) : conns.length === 0 ? (
        <div className="superapp-empty">
          {tr(
            "Még nincs felhő vagy FTP kapcsolat felvéve. Válassz fent egy szolgáltatót!",
            "No cloud or FTP connection configured yet. Select a provider above!"
          )}
        </div>
      ) : (
        <div className="suite-card-list">
          {conns.map((c) => {
            const pMeta = cloudProviders.find((p) => p.id === c.provider);
            return (
              <div key={c.id} className="drive-detail-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span
                      className="cloud-provider-dot"
                      style={{ background: pMeta?.color || "#2563eb" }}
                    />
                    <strong>{c.name}</strong>
                    <span className="pill-badge">{c.provider.toUpperCase()}</span>
                    <span className={`pill-badge ${c.status === "connected" ? "online" : ""}`}>
                      {c.status}
                    </span>
                    <span className="pill-badge">
                      {c.usage_mode === "virtual_drive"
                        ? tr("💾 Virtuális meghajtó", "💾 Virtual Drive")
                        : c.usage_mode === "both"
                          ? tr("💾+🛡️ Meghajtó & Backup", "💾+🛡️ Drive & Backup")
                          : tr("🛡️ Csak Backup", "🛡️ Backup Only")}
                    </span>
                    {c.mounted && (
                      <span className="pill-badge online">{tr("Csatolva", "Mounted")}</span>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {c.usage_mode !== "backup_only" && (
                      <button
                        type="button"
                        className={`btn-sm ${c.mounted ? "danger" : "primary"}`}
                        onClick={() => void handleMountToggle(c)}
                      >
                        <HardDrive size={13} />{" "}
                        {c.mounted
                          ? tr("Lecsatolás", "Unmount")
                          : tr("Csatolás meghajtóként", "Mount as Drive")}
                      </button>
                    )}
                    {c.mounted && c.mount_local_dir && onOpenUriInFilePass && (
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={() => onOpenUriInFilePass(`local://${c.mount_local_dir}`)}
                      >
                        <FolderOpen size={13} /> {tr("FilePass-ban", "Open in FilePass")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={testingId === c.id}
                      onClick={() => void handleTest(c)}
                    >
                      <Activity size={13} />{" "}
                      {testingId === c.id ? tr("Teszt...", "Testing...") : tr("Teszt", "Test")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => loadForEdit(c)}
                    >
                      <Edit3 size={13} /> {tr("Szerkesztés", "Edit")}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={async () => {
                        await api.deleteCloudConnection(c.id);
                        setConns((prev) => prev.filter((x) => x.id !== c.id));
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div className="muted-sm">
                  {tr("Kiszolgáló:", "Host:")} {c.host}:{c.port} · {tr("Útvonal", "Path")}: {c.remote_path}
                  {c.bucket ? ` · ${tr("Tároló (Bucket)", "Bucket")}: ${c.bucket}` : ""}
                  {c.has_secret ? tr(" · 🔐 Vault titkosítva", " · 🔐 Vault encrypted") : ""}
                  {c.mount_local_dir
                    ? trf(" · Helyi pont: {0}", " · Local mount: {0}", [c.mount_local_dir])
                    : ""}
                  {c.backup_source_uri
                    ? trf(" · Backup forrás: {0}", " · Backup source: {0}", [c.backup_source_uri])
                    : ""}
                </div>
                {c.last_error && (
                  <div className="muted-sm" style={{ color: "#f87171" }}>
                    {c.last_error}
                  </div>
                )}

                {projects.length > 0 && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", paddingTop: 4 }}>
                    <FolderPlus size={13} />
                    <span className="muted-sm">
                      {tr("Csatolás projekthez:", "Attach to project:")}
                    </span>
                    <select
                      className="lang-select"
                      defaultValue=""
                      onChange={async (e) => {
                        const pid = e.target.value;
                        if (!pid) return;
                        try {
                          await api.addProjectFolder(pid, {
                            label: `${c.name} (${c.provider})`,
                            uri: `${c.provider}://${c.host}${c.remote_path}`,
                            kind: "cloud",
                            machine_name: c.host,
                          });
                          onShowToast(
                            tr(
                              "Felhő útvonal hozzáadva a projekthez!",
                              "Cloud path added to project!"
                            )
                          );
                        } catch (err) {
                          onShowToast(String(err));
                        }
                      }}
                    >
                      <option value="">{tr("— Válassz projektet —", "— Select project —")}</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {pickerTarget && (
        <FolderPickerModal
          title={
            pickerTarget === "mount"
              ? tr(
                  "Virtuális meghajtó helyi csatolási pontja",
                  "Virtual drive local mount point"
                )
              : tr("Biztonsági mentésre szánt helyi mappa", "Local folder for backup")
          }
          returnFormat="path"
          onSelect={(chosen) => {
            if (pickerTarget === "mount") setMountLocalDir(chosen);
            else setBackupSourceUri(chosen);
            setPickerTarget(null);
          }}
          onClose={() => setPickerTarget(null)}
        />
      )}
    </div>
  );
};
