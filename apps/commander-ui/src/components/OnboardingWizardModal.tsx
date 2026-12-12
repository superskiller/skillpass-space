import React, { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FolderKanban,
  HardDrive,
  MessageSquare,
  Monitor,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { SpaceAppId } from "../types/api";

interface OnboardingWizardModalProps {
  isAuthenticated: boolean;
  onClose: () => void;
  onStartLogin: () => void;
  onNavigateApp: (app: SpaceAppId) => void;
}

export const ONBOARDING_STORAGE_KEY = "skillpass-onboarding-done-v21";

export const OnboardingWizardModal: React.FC<OnboardingWizardModalProps> = ({
  isAuthenticated,
  onClose,
  onStartLogin,
  onNavigateApp,
}) => {
  const { tr } = useI18n();
  const [step, setStep] = useState(0);

  const steps = [
    {
      icon: <HardDrive size={26} />,
      title: tr(
        "1. FilePass & EditPass IDE — Gyors fájlkezelés és profi szerkesztés",
        "1. FilePass & EditPass IDE — Fast File Ops & Multi-Tab Editor"
      ),
      body: tr(
        "Két- vagy hárompaneles fájlböngésző BLAKE3 SafeCopy motorral, egykattintásos útvonalmásolással és önálló EditPass IDE szerkesztővel (több lap, autosave, CSV színezés, Git verzióvisszaállítás, HTML/Word/PDF export).",
        "Dual/triple-pane file manager powered by BLAKE3 SafeCopy plus standalone EditPass IDE with multi-file tabs, autosave, colorized CSV tables, Git version restore, and HTML/Word/PDF export."
      ),
      target: "editpass" as SpaceAppId,
      cta: tr("EditPass kipróbálása", "Open EditPass"),
    },
    {
      icon: <FolderKanban size={26} />,
      title: tr(
        "2. ProjectPass — Projektek, feladatok & meghajtók egyben",
        "2. ProjectPass — Unified Projects, Tasks & Linked Drives"
      ),
      body: tr(
        "Hozz létre projekteket, csatolj hozzájuk helyi mappákat, USB / külső meghajtókat vagy felhő linkeket, és rendeld hozzá a Kanban feladatokat. A FilePassból és az EditPassból 1 kattintással küldhetsz fájlokat projektbe.",
        "Create projects linking folders from multiple machines, USB drives, P2P sync roots, or cloud paths, and manage tasks on Kanban/List boards. Send files straight from FilePass or EditPass in 1 click."
      ),
      target: "projectpass" as SpaceAppId,
      cta: tr("ProjectPass megnyitása", "Open ProjectPass"),
    },
    {
      icon: <MessageSquare size={26} />,
      title: tr(
        "3. TalkPass — Kommunikáció, hangátírás & whiteboard",
        "3. TalkPass — Meetings, Live Transcript & Whiteboard"
      ),
      body: tr(
        "Csapatbeszélgetések beszélőkhöz kötött élő hangátírással, felirat-fordítással, közös jegyzetekkel, interaktív vászonnal (Whiteboard), fájlmegosztással és 1 kattintásos Projekt/Feladat konverzióval.",
        "Team channels with speech-to-text transcripts, translated subtitles, shared notes, interactive canvas Whiteboard, file sharing, and 1-click convert to Project or Task."
      ),
      target: "talkpass" as SpaceAppId,
      cta: tr("TalkPass megnyitása", "Open TalkPass"),
    },
    {
      icon: <Monitor size={26} />,
      title: tr(
        "4. RemotePass & DrivePass — Távoli vezérlés & adatleltár",
        "4. RemotePass & DrivePass — Remote Desktop & Drive Mesh"
      ),
      body: tr(
        "Biztonságos, PIN-védett képernyőmegosztás és távoli vezérlés WebRTC-n keresztül, plusz külső meghajtók hardveres azonosítása, bit-rot ellenőrzés és VPS / NodePass nyilvántartás.",
        "PIN-protected WebRTC screen sharing and remote input relay, hardware drive fingerprinting, bit-rot checks, and VPS/NodePass management."
      ),
      target: "remotepass" as SpaceAppId,
      cta: tr("RemotePass megnyitása", "Open RemotePass"),
    },
    {
      icon: <ShieldCheck size={26} />,
      title: tr(
        "5. SkillPass.ID összekötése — Közös munka, Ticketek & Ökoszisztéma",
        "5. Connect SkillPass.ID — Sync, Tickets & Ecosystem"
      ),
      body: tr(
        "A SkillPass.ID fiókoddal szinkronizálod a beállításokat, eléred a Ticketeket, közös szerkesztésnél látszanak a munkatársak, és elérhetővé válnak a SkillPass.space felhő és token ökoszisztéma modulok.",
        "Connect your SkillPass.ID account to sync workspaces, collaborate safely, manage support tickets, unlock ContactsPass, and switch seamlessly across all SkillPass ecosystem apps."
      ),
      target: "hub" as SpaceAppId,
      cta: tr("Space Hub megnyitása", "Open Space Hub"),
    },
  ];

  const current = steps[step];

  const finishWizard = (navigateTarget?: SpaceAppId) => {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    } catch {
      // ignore storage errors
    }
    if (navigateTarget) {
      onNavigateApp(navigateTarget);
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => finishWizard()}>
      <div className="modal-box wizard-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} color="#2563eb" />
            <strong>
              {tr("SkillPass Space Varázsló — Gyors bemutató", "SkillPass Space Guided Tour")}
            </strong>
          </div>
          <button className="icon-btn" onClick={() => finishWizard()}>
            <X size={16} />
          </button>
        </div>

        <div className="wizard-body">
          <div className="wizard-hero-card">
            <div className="wizard-icon-badge">{current.icon}</div>
            <div>
              <h3>{current.title}</h3>
              <p>{current.body}</p>
            </div>
          </div>

          {step === steps.length - 1 && (
            <div className="wizard-auth-box">
              {isAuthenticated ? (
                <div className="wizard-auth-ok">
                  <CheckCircle2 size={18} />
                  <span>
                    {tr("SkillPass.ID fiókod csatlakoztatva van — minden együttműködési funkció aktív!", "Your SkillPass.ID account is connected — collaborative features are active!")}
                  </span>
                </div>
              ) : (
                <div className="wizard-auth-promo">
                  <div>
                    <strong>
                      {tr("Kösd össze a SkillPass.ID fiókodat most!", "Connect your SkillPass.ID account now!")}
                    </strong>
                    <div className="muted-sm">
                      {tr("Közös szerkesztés, automatikus eszköz/meghajtó-felismerés, jegykezelés és felhő-szinkron.", "Unlock collaborative editing, device/drive attribution, support tickets, and cloud sync.")}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      onStartLogin();
                      finishWizard();
                    }}
                  >
                    {tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="wizard-dots">
            {steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={`wizard-dot ${idx === step ? "active" : ""}`}
                onClick={() => setStep(idx)}
                aria-label={`Step ${idx + 1}`}
              />
            ))}
          </div>
        </div>

        <div className="modal-actions wizard-foot">
          <button
            type="button"
            className="btn-sm"
            onClick={() => finishWizard(current.target)}
          >
            {current.cta}
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn-sm"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              <ArrowLeft size={14} />
              <span>{tr("Vissza", "Back")}</span>
            </button>
            {step < steps.length - 1 ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
              >
                <span>{tr("Tovább", "Next")}</span>
                <ArrowRight size={14} />
              </button>
            ) : (
              <button type="button" className="btn-primary" onClick={() => finishWizard()}>
                <CheckCircle2 size={14} />
                <span>{tr("Befejezés", "Finish")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
