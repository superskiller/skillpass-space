import { useCallback, useEffect, useState } from "react";
import {
  BookOpenCheck,
  Copy,
  FileSearch,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import {
  govApi,
  type GovDecisionLogDto,
  type GovProviderAccountDto,
  type GovRagSourceRightDto,
  type GovScrubReportDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { KitCard, KitEmptyState } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge, GovTagBar } from "./GovSharedWidgets";

type LegalTab = "traffic" | "decisions" | "rag" | "scrubber" | "art50" | "providers";

export function LegalPassView({
  onShowToast,
}: {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<LegalTab>("traffic");
  const [decisionLogs, setDecisionLogs] = useState<GovDecisionLogDto[]>([]);
  const [ragRights, setRagRights] = useState<GovRagSourceRightDto[]>([]);
  const [providers, setProviders] = useState<GovProviderAccountDto[]>([]);

  // Traffic light + fictionalizer
  const [promptText, setPromptText] = useState("");
  const [fictionalOut, setFictionalOut] = useState<string>("");

  // Decision log creator
  const [dlTitle, setDlTitle] = useState("");
  const [dlGate, setDlGate] = useState<"gate:green_try" | "gate:yellow_consult" | "gate:red_stop">("gate:yellow_consult");
  const [dlPurpose, setDlPurpose] = useState("");

  // Metadata Scrubber
  const [scrubPath, setScrubPath] = useState("");
  const [scrubReport, setScrubReport] = useState<GovScrubReportDto | null>(null);

  // Art. 50 Studio
  const [art50Model, setArt50Model] = useState("local-whisper-v3");
  const [art50Watermark, setArt50Watermark] = useState<"C2PA" | "AudioSeal">("C2PA");
  const [art50Result, setArt50Result] = useState<string>("");

  // Provider account hygiene
  const [provName, setProvName] = useState("");
  const [provCredRef, setProvCredRef] = useState("");
  const [provTier, setProvTier] = useState<"personal" | "business" | "enterprise" | "api">("business");

  const loadData = useCallback(async () => {
    try {
      const [dl, rg, pr] = await Promise.all([
        govApi.decisionLogs(),
        govApi.ragRights(),
        govApi.providerAccounts(),
      ]);
      setDecisionLogs(dl.items);
      setRagRights(rg.items);
      setProviders(pr.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="superapp-view" style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%", overflow: "hidden" }}>
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "20px 88px 96px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <AppIconBadge appId="legalpass" size="lg" />
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{"LegalPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "AI-jogi kisokos Core · 3-színű lámpa, 8-blokkos napló, RAG jogok, Metadata Scrubber & Art. 50 Stúdió",
                  "AI Legal Guide Core · 3-color light, 8-block log, RAG rights, Metadata Scrubber & Art. 50 Studio"
                )}
              </div>
            </div>
          </div>
          <button className="btn-sm primary" onClick={() => void loadData()} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <RefreshCw size={14} /> {tr("Frissítés", "Refresh")}
          </button>
        </div>

        <GovLegalDisclaimerBanner />

        <div className="seg-group" style={{ marginBottom: 14, flexWrap: "wrap" }}>
          {(
            [
              ["traffic", tr("3-színű Lámpa", "Traffic Light")],
              ["decisions", tr("8-blokkos Napló", "8-block Log")],
              ["rag", tr("RAG Forrásnapló", "RAG Rights")],
              ["scrubber", tr("Metadata Scrubber", "Metadata Scrubber")],
              ["art50", tr("Art. 50 Stúdió", "Art. 50 Studio")],
              ["providers", tr("Szolgáltatói Fiókok", "Provider Accounts")],
            ] as Array<[LegalTab, string]>
          ).map(([id, label]) => (
            <button key={id} className={`btn-sm ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {tab === "traffic" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#059669">
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                {tr("4 gyors kérdés mielőtt bemásolod az AI-ba", "4 quick checks before pasting into AI")}
              </div>
              <GovTagBar gateTag="gate:green_try" />
              <ul style={{ margin: "10px 0 0 18px", fontSize: 12.5, lineHeight: 1.7 }}>
                <li>{tr("1. Van-e benne név, e-mail, telefonszám vagy egyedi azonosító?", "1. Does it contain names, emails, phone numbers, or IDs?")}</li>
                <li>{tr("2. Védett-e üzleti titok, NDA vagy ágazati titok (Eüak./Üttv./Hpt.) által?", "2. Is it covered by trade secret, NDA, or sectoral secrecy?")}</li>
                <li>{tr("3. Kinek a szerzői joga / előfizetéses forrása?", "3. Whose copyright / subscription source is it?")}</li>
                <li>{tr("4. Visszafordítható-e a kimenet, és ki hagyja jóvá emberként?", "4. Is the output reversible, and who reviews it as a human?")}</li>
              </ul>
            </KitCard>

            <KitCard accentColor="#2563eb">
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                <Wand2 size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                {tr("Fiktív példa generátor (offline)", "Fictional Example Generator (offline)")}
              </div>
              <textarea
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                rows={3}
                placeholder={tr("Illessz be vázlatot a személyes/titkos adatok előszűréséhez...", "Paste draft text to sanitize into a fictional example...")}
                style={{ width: "100%", marginBottom: 8 }}
              />
              <button
                className="btn-sm primary"
                onClick={async () => {
                  const res = await govApi.fictionalize(promptText);
                  setFictionalOut(res.fictional_prompt);
                }}
              >
                {tr("Fiktivizálás", "Generate Fictional Example")}
              </button>
              {fictionalOut && (
                <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--panel-alt)", border: "1px solid var(--border)", fontSize: 12.5 }}>
                  {fictionalOut}
                </div>
              )}
            </KitCard>
          </div>
        )}

        {tab === "decisions" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#4f46e5">
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <input value={dlTitle} onChange={(e) => setDlTitle(e.target.value)} placeholder={tr("Döntés címe", "Decision title")} style={{ flex: 1, minWidth: 180 }} />
                <select value={dlGate} onChange={(e) => setDlGate(e.target.value as typeof dlGate)}>
                  <option value="gate:green_try">{"gate:green_try"}</option>
                  <option value="gate:yellow_consult">{"gate:yellow_consult"}</option>
                  <option value="gate:red_stop">{"gate:red_stop"}</option>
                </select>
                <input value={dlPurpose} onChange={(e) => setDlPurpose(e.target.value)} placeholder={tr("1. blokk: Cél", "Block 1: Purpose")} style={{ flex: 1, minWidth: 180 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!dlTitle.trim()) return;
                    await govApi.createDecisionLog({ title: dlTitle.trim(), gate_tag: dlGate, b1_purpose: dlPurpose, locked_after_gate: true });
                    setDlTitle("");
                    setDlPurpose("");
                    onShowToast?.(tr("Döntési napló rögzítve (zárolva).", "Decision log saved (locked)."));
                    await loadData();
                  }}
                >
                  <Plus size={14} /> {tr("Rögzítés", "Record")}
                </button>
              </div>
            </KitCard>
            {decisionLogs.length === 0 ? (
              <KitEmptyState icon={<BookOpenCheck size={24} />} title={tr("Még nincs 8-blokkos döntési napló", "No 8-block decision logs yet")} description={tr("Gate döntés után a rekord immutable lesz; módosításhoz klónozható.", "Locked after gate decision; clone to revise.")} />
            ) : (
              decisionLogs.map((dl) => (
                <KitCard key={dl.log_id} accentColor="#4f46e5">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <strong>{dl.title} (v{dl.version})</strong>
                    <GovTagBar gateTag={dl.gate_tag} />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>{dl.b1_purpose}</div>
                  <div style={{ marginTop: 8 }}>
                    <button
                      className="btn-xs"
                      onClick={async () => {
                        await govApi.cloneDecisionLog(dl.log_id);
                        onShowToast?.(tr("Klónozva új verzióként.", "Cloned as new version."));
                        await loadData();
                      }}
                    >
                      <Copy size={12} /> {tr("Klónozás új verzióhoz", "Clone to New Version")}
                    </button>
                  </div>
                </KitCard>
              ))
            )}
          </div>
        )}

        {tab === "rag" && (
          <KitCard accentColor="#0284c7">
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
              <FileSearch size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
              {tr("BrainPass RAG Forrásnapló (Anti-Oracle aktív)", "BrainPass RAG Source Rights (Anti-Oracle Active)")}
            </div>
            {ragRights.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr("Nincs nyilvános/engedélyezett RAG forrás. A tiltott és HR-források címe sem szivárog ki.", "No allowed RAG sources registered. Blocked and HR titles never leak.")}
              </div>
            ) : (
              ragRights.map((r) => (
                <div key={r.source_id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                  <span>{r.title} · <code>{r.ip_tag}</code></span>
                  <GovStatusBadge status="PASS" />
                </div>
              ))
            )}
          </KitCard>
        )}

        {tab === "scrubber" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#0d9488">
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>
                {tr("Non-destructive Metadata Scrubber (Art. 50 / C2PA / AudioSeal Whitelist)", "Non-destructive Metadata Scrubber (Art. 50 / C2PA / AudioSeal Whitelist)")}
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
                {tr(
                  "Mindig új *.scrubbed.* másolatot készít; a C2PA / AudioSeal / Art. 50 eredetjelöléseket kötelezően megőrzi.",
                  "Always writes a *.scrubbed.* copy; preserves C2PA / AudioSeal / Art. 50 provenance markers."
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  value={scrubPath}
                  onChange={(e) => setScrubPath(e.target.value)}
                  placeholder={tr("Teljes útvonal (.xlsx, .docx, .pptx, .jpg, .png, .pdf)", "Full path (.xlsx, .docx, .pptx, .jpg, .png, .pdf)")}
                  style={{ flex: 1, minWidth: 240 }}
                />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    try {
                      const res = await govApi.scrubMetadata(scrubPath);
                      setScrubReport(res.report);
                    } catch (e) {
                      onShowToast?.(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <Sparkles size={14} /> {tr("Másolat tisztítása", "Scrub Copy")}
                </button>
              </div>
            </KitCard>
            {scrubReport && (
              <KitCard accentColor="#059669">
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <strong>{scrubReport.output_path}</strong>
                  <GovStatusBadge status={scrubReport.preserved_ai_provenance ? "PASS" : "DEGRADED"} />
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>
                  {`removed=${scrubReport.removed_count} · warnings=${scrubReport.warning_count} · preserved_ai_provenance=${String(scrubReport.preserved_ai_provenance)}`}
                </div>
              </KitCard>
            )}
          </div>
        )}

        {tab === "art50" && (
          <KitCard accentColor="#2563eb">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
              <strong>{tr("EU AI Act Art. 50 Transzparencia Stúdió", "EU AI Act Art. 50 Transparency Studio")}</strong>
              <GovStatusBadge status="ACTIVE" />
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
              {tr(
                "2026-12-02 óta a Digital Omnibus (EU) 2026/1744 alapján átmeneti mentesség nélkül kötelező minden generatív / szintetikus kimenetre.",
                "Mandatory since 2026-12-02 under Digital Omnibus (EU) 2026/1744 with no transitional exemption."
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input value={art50Model} onChange={(e) => setArt50Model(e.target.value)} placeholder="model_id" />
              <select value={art50Watermark} onChange={(e) => setArt50Watermark(e.target.value as "C2PA" | "AudioSeal")}>
                <option value="C2PA">{"C2PA"}</option>
                <option value="AudioSeal">{"AudioSeal"}</option>
              </select>
              <button
                className="btn-sm primary"
                onClick={async () => {
                  const res = await api.aiProvenance({ watermark: art50Watermark, model_id: art50Model, commercial_ok: true });
                  setArt50Result(JSON.stringify(res, null, 2));
                }}
              >
                <ShieldCheck size={14} /> {tr("Jelölés generálása", "Generate Provenance")}
              </button>
            </div>
            {art50Result && (
              <pre style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--panel-alt)", fontSize: 11.5, overflowX: "auto" }}>
                {art50Result}
              </pre>
            )}
          </KitCard>
        )}

        {tab === "providers" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#0f766e">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input value={provName} onChange={(e) => setProvName(e.target.value)} placeholder={tr("Szolgáltató (pl. OpenAI EU)", "Provider (e.g. OpenAI EU)")} />
                <select value={provTier} onChange={(e) => setProvTier(e.target.value as typeof provTier)}>
                  <option value="personal">{"personal"}</option>
                  <option value="business">{"business"}</option>
                  <option value="enterprise">{"enterprise"}</option>
                  <option value="api">api</option>
                </select>
                <input value={provCredRef} onChange={(e) => setProvCredRef(e.target.value)} placeholder={tr("Csak Vault credential_ref (tilos nyers kulcs!)", "Vault credential_ref only (no raw secrets!)")} style={{ flex: 1, minWidth: 220 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    try {
                      await govApi.createProviderAccount({ provider: provName, account_tier: provTier, credential_ref: provCredRef });
                      setProvName("");
                      setProvCredRef("");
                      await loadData();
                    } catch (e) {
                      onShowToast?.(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <Plus size={14} /> {tr("Mentés", "Save")}
                </button>
              </div>
            </KitCard>
            {providers.length === 0 ? (
              <KitEmptyState icon={<KeyRound size={24} />} title={tr("Nincs fiók rögzítve", "No provider accounts recorded")} description={tr("Csak titok-referencia (credential_ref) tárolható.", "Only vault credential_ref pointers are accepted.")} />
            ) : (
              providers.map((p) => (
                <KitCard key={p.account_id} accentColor="#0f766e">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{p.provider} ({p.account_tier})</strong>
                    <GovStatusBadge status={p.training_opt_out_verified ? "PASS" : "UNVERIFIED"} />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{"ref:"} <code>{p.credential_ref}</code></div>
                </KitCard>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
