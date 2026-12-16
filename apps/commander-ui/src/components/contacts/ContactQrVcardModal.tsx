import React, { useMemo, useState } from "react";
import { Check, Copy, QrCode, X } from "lucide-react";
import { useI18n } from "../../i18n/I18nContext";
import { encodeQrMatrix, renderQrPngDataUrl, renderQrSvg } from "../../utils/qrCode";
import { buildCompanyVcard, buildPersonVcard } from "../../utils/vcard";
import type { CompanyDto, PersonDirectoryDto } from "../../types/api";
import { SaveActionButton, saveContentToDisk } from "../SaveActionButton";

interface ContactQrVcardModalProps {
  person?: PersonDirectoryDto | null;
  company?: CompanyDto | null;
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

export const ContactQrVcardModal: React.FC<ContactQrVcardModalProps> = ({
  person,
  company,
  onClose,
  onShowToast,
}) => {
  const { tr } = useI18n();
  const [compact, setCompact] = useState(true);
  const [copied, setCopied] = useState(false);

  const entityName = person?.name || company?.name || "contact";
  const vcardText = useMemo(() => {
    if (person) return buildPersonVcard(person, company, compact);
    if (company) return buildCompanyVcard(company, compact);
    return "";
  }, [person, company, compact]);

  const qrResult = useMemo(() => {
    try {
      const mat = encodeQrMatrix(vcardText, "M");
      return { mat, err: "" };
    } catch (e) {
      return { mat: null, err: String(e) };
    }
  }, [vcardText]);

  const safeFileBase = entityName
    .trim()
    .replace(/[^a-zA-Z0-9\u00C0-\u024F._-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "contact";

  const triggerDownload = (href: string, filename: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDownloadVcf = () => {
    const full = person
      ? buildPersonVcard(person, company, false)
      : company
        ? buildCompanyVcard(company, false)
        : vcardText;
    const blob = new Blob([full], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `${safeFileBase}.vcf`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast(tr("vCard (.vcf) letöltve.", "vCard (.vcf) downloaded."));
  };

  const handleDownloadSvg = () => {
    const svg = renderQrSvg(vcardText, 480);
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `${safeFileBase}_vcard_qr.svg`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast(tr("QR kód SVG letöltve.", "QR code SVG downloaded."));
  };

  const handleDownloadPng = () => {
    const dataUrl = renderQrPngDataUrl(vcardText, 512);
    if (!dataUrl) return;
    triggerDownload(dataUrl, `${safeFileBase}_vcard_qr.png`);
    onShowToast(tr("QR kód PNG letöltve.", "QR code PNG downloaded."));
  };

  const handleCopyVcf = async () => {
    try {
      await navigator.clipboard.writeText(vcardText);
      setCopied(true);
      onShowToast(tr("vCard vágólapra másolva.", "vCard copied to clipboard."));
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onShowToast(tr("Vágólap hozzáférés sikertelen.", "Clipboard write failed."));
    }
  };

  const mat = qrResult.mat;
  const quiet = 4;
  const totalView = mat ? mat.size + quiet * 2 : 33;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: "min(480px, 95vw)", maxHeight: "90vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <QrCode size={16} />
            <strong>{tr("QR vCard névjegy (100% offline)", "QR vCard (100% offline)")}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Bezárás", "Close")}>
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, display: "grid", gap: 12, justifyItems: "center" }}>
          <div style={{ textAlign: "center" }}>
            <strong style={{ fontSize: 15 }}>{entityName}</strong>
            <div className="muted-sm">
              {tr(
                "Telefon kamerával beolvasva azonnal menthető a névjegyzékbe (külső szerver nélkül).",
                "Scan with any phone camera to save directly to contacts (no external servers)."
              )}
            </div>
          </div>

          <div
            style={{
              background: "#ffffff",
              padding: 12,
              borderRadius: 12,
              border: "1px solid #d1d5db",
              boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
            }}
          >
            {mat ? (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox={`0 0 ${totalView} ${totalView}`}
                width={236}
                height={236}
                shapeRendering="crispEdges"
                aria-label={tr("vCard QR kód", "vCard QR Code")}
              >
                <rect width="100%" height="100%" fill="#ffffff" />
                <g fill="#000000">
                  {Array.from({ length: mat.size }, (_, r) =>
                    Array.from({ length: mat.size }, (_, c) =>
                      mat.modules[r * mat.size + c] === 1 ? (
                        <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} />
                      ) : null
                    )
                  )}
                </g>
              </svg>
            ) : (
              <div style={{ padding: 20, color: "#dc2626", fontSize: 12 }}>{qrResult.err}</div>
            )}
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={compact}
              onChange={(e) => setCompact(e.target.checked)}
            />
            <span>{tr("Kompakt QR (gyorsabb kamera fókusz)", "Compact QR (easier camera scan)")}</span>
          </label>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center", alignItems: "center" }}>
            <SaveActionButton
              fileName={`${safeFileBase}_vcard_qr.png`}
              label="PNG"
              size="sm"
              variant="primary"
              defaultSubdir="SkillPass-Contacts"
              onSaveToDir={async (destDir, chosenName, overwrite) => {
                const dataUrl = renderQrPngDataUrl(vcardText, 512);
                if (!dataUrl) throw new Error(tr("PNG generálás sikertelen", "PNG render failed"));
                return saveContentToDisk({
                  destDir,
                  filename: chosenName,
                  contentBase64: dataUrl,
                  overwrite,
                  defaultSubdir: "SkillPass-Contacts",
                });
              }}
              onShowToast={onShowToast}
              fallbackBrowserDownload={handleDownloadPng}
            />
            <SaveActionButton
              fileName={`${safeFileBase}_vcard_qr.svg`}
              label="SVG"
              size="sm"
              defaultSubdir="SkillPass-Contacts"
              onSaveToDir={(destDir, chosenName, overwrite) =>
                saveContentToDisk({
                  destDir,
                  filename: chosenName,
                  contentText: renderQrSvg(vcardText, 480),
                  overwrite,
                  defaultSubdir: "SkillPass-Contacts",
                  fallbackBlobMime: "image/svg+xml;charset=utf-8",
                })
              }
              onShowToast={onShowToast}
              fallbackBrowserDownload={handleDownloadSvg}
            />
            <SaveActionButton
              fileName={`${safeFileBase}.vcf`}
              label=".vcf"
              size="sm"
              defaultSubdir="SkillPass-Contacts"
              onSaveToDir={(destDir, chosenName, overwrite) => {
                const full = person
                  ? buildPersonVcard(person, company, false)
                  : company
                    ? buildCompanyVcard(company, false)
                    : vcardText;
                return saveContentToDisk({
                  destDir,
                  filename: chosenName,
                  contentText: full,
                  overwrite,
                  defaultSubdir: "SkillPass-Contacts",
                  fallbackBlobMime: "text/vcard;charset=utf-8",
                });
              }}
              onShowToast={onShowToast}
              fallbackBrowserDownload={handleDownloadVcf}
            />
            <button type="button" className="btn-sm" onClick={() => void handleCopyVcf()}>
              {copied ? <Check size={13} /> : <Copy size={13} />} {tr("Másolás", "Copy")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
