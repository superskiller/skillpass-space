# SkillPass Space — Google Play Store Listing (HU & EN)

A szövegek ellenőrzött hosszúságúak, közvetlenül bemásolhatók a Google Play Console **Store listing (Áruházi adatlap)** mezőibe.

---

## Alapadatok

- **Alkalmazás neve (max. 30 karakter):** `SkillPass Space` *(15 karakter)*
- **Android Package Name:** `space.skillpass.desktop`
- **Alapértelmezett nyelv:** Magyar (`hu-HU`) vagy Angol (`en-US`) — javasolt mindkettőt felvenni
- **Kategória:** Termelékenység (*Productivity*) vagy Eszközök (*Tools*)
- **Címkék (Tags):** File Manager, Cloud Storage, Team Chat, Collaboration, Project Management, Code Editor
- **Tartalom besorolás (Content rating):** Minden korosztálynak (*PEGI 3 / Everyone*) — nincs hirdetés, nincs szerencsejáték
- **Árazás:** Ingyenes (*Free* — opcionális fizetős tárhely/szolgáltatás külső SkillPass.ID fiókhoz kötve)
- **Elérhetőségek (Store Contact):**
  - Webhely: `https://skillpass.space`
  - E-mail: `support@skillpass.id`
  - Adatvédelem URL: `https://superskiller.com/privacy`

---

## Magyar adatlap (`hu-HU`)

### Rövid leírás (max. 80 karakter — pontosan 76 karakter)
```text
Kétpaneles fájlkezelő, titkosított P2P szinkron, IDE, projekt- és csapattér.
```

### Teljes leírás (max. 4000 karakter)
```text
A SkillPass Space a SuperSkiller.com ZRt. egységes mobil- és asztali munkatere: professzionális fájlkezelő, hibatűrő adattovábbító, titkosított peer-to-peer mappaszinkronizáló, fejlesztői szerkesztő, projektmenedzser és csapatkommunikációs központ egyetlen alkalmazásban.

FŐBB MODULOK ÉS FUNKCIÓK

• FilePass — Két- és hárompaneles fájlkezelő + SafeCopy motor
  - Teljes hozzáférés a belső tárhelyhez és csatlakoztatott külső USB-OTG / SD meghajtókhoz (automatikus újracsatlakozási figyeléssel).
  - BLAKE3 ellenőrzött SafeCopy másolás és áthelyezés azonnali átnevezéssel, több lapos (tab) böngészéssel, tömeges átnevezéssel, mappaösszehasonlítással és Markdown / PDF / kép / videó előnézettel.

• P2P Sync — Közvetlen, titkosított eszközközi szinkron
  - Felhő-közvetítő nélküli, végponttól végpontig titkosított Iroh QUIC fájlszinkron telefonok, laptopok, asztali gépek és szerverek között.
  - Gépek és külső meghajtók szerinti bontás (DrivePass), meghajtónként ki-/bekapcsolható szinkronnal.

• EditPass IDE — Mobil- és asztali kód- és dokumentumszerkesztő
  - Több fájl egyidejű szerkesztése oldalsó projektfával, piszkozat/automatikus mentéssel, „Mentés másként” opcióval, CSV oszlopszínezéssel és Git verziókövetéssel.
  - Export HTML / PDF / Word formátumba és közvetlen csatolás projektekhez vagy feladatokhoz.

• ProjectPass — Részletes projekt- és feladatkezelő
  - Lista és Kanban nézetek, részletes feladat-adatlapok felelőssel, határidővel, helyi vagy külső meghajtós mappákkal és mellékletekkel.

• TalkPass — Csapatkommunikáció és lokális CPU hangdiktálás
  - Valós idejű chat (@említés emberre, +projekt, #feladat létrehozás), képernyő- és fájlmegosztás, hang- és videohívás.
  - Beépített, eszközön (lokális CPU-n) futó beszédfelismerés és hangdiktálás külső hangfeltöltés nélkül.

• Vault & SkillPass.ID — Titkosított kulcstartó és 3-2-1 mentés
  - Argon2id + ChaCha20-Poly1305 alapú helyi széf, fájlkatalógus-kereső és Zero-Knowledge AEAD (SPZK1) S3 tárhely-integráció.
  - Biztonságos OIDC + PKCE belépés a SkillPass.ID fiókkal és közvetlen hibajegy-beküldés az alkalmazásból.

BIZTONSÁG ÉS ADATVÉDELEM
A fájlok elsődlegesen a saját eszközeiden maradnak. Nem használunk hirdetési vagy viselkedéskövető SDK-kat. Részletes adatvédelmi tájékoztató: https://superskiller.com/privacy
```

### Kiadási megjegyzések — v2.40.2 (`hu-HU`, max. 500 karakter)
```text
• 30 ellenőrzött nyelv (köztük héber és arab RTL + javított munkatér-nyelv & Orb)
• SQLCipher (AES-256) helyi adatbázis-titkosítás & megerősített MCP kulcsfájl-védelem
• EU AI Act 50. cikk jelvények, GDPR 9. cikk biometrikus hozzájárulás & Annex III HITL
• Play/Apple/Microsoft Store védelem: cleartext tiltás, in-app fióktörlés, PrivacyInfo.xcprivacy
• Zero-Knowledge AEAD (SPZK1) S3, POST_NOTIFICATIONS & Foreground Service (dataSync)
```

### Android engedélyek indoklása (Google Play Review)
- `MANAGE_EXTERNAL_STORAGE`: A **FilePass** kétpaneles fájlkezelő, SafeCopy BLAKE3 másoló és külső USB-OTG / SD meghajtó-szinkron alapfunkciója.
- `POST_NOTIFICATIONS` + `Foreground Service (dataSync)`: Csapatüzenetek (TalkPass) és titkosított P2P mappaszinkron értesítései háttérben, hirdetés- és Google FCM-függőség nélkül.

---

## Angol adatlap (`en-US`)

### Short Description (max. 80 chars — exact: 78 chars)
```text
Dual-pane file manager, encrypted P2P sync, EditPass IDE, projects & team chat.
```

### Full Description (max. 4000 chars)
```text
SkillPass Space by SuperSkiller.com ZRt. is a unified mobile and desktop operations workspace combining a pro file manager, fault-tolerant transfer engine, encrypted peer-to-peer sync, multi-file IDE, project tracker, and team collaboration hub.

KEY FEATURES

• FilePass — Dual/Triple-Pane Commander & SafeCopy Engine
  - Full access to internal storage and external USB-OTG / SD drives with live hot-plug refresh.
  - BLAKE3-verified SafeCopy copy/move with inline rename, tabs, multi-rename, directory diffing, and Markdown / PDF / image / video previews.

• P2P Sync — Direct Encrypted Device-to-Device Sync
  - End-to-end encrypted Iroh QUIC synchronization across Android, macOS, Windows, Linux, and Raspberry Pi without mandatory cloud relays.
  - DrivePass device and drive inventory with per-drive sync controls.

• EditPass IDE — Mobile & Desktop Code / Markdown Editor
  - Open project folders with an explorer sidebar, switch between open tabs, Save As dialog, draft autosave protection, CSV syntax highlighting, Git versioning, and HTML/PDF/Word export.

• ProjectPass — Task & Folder Tracking
  - Switch between List and Kanban views, assign owners and due dates, and link project folders across machines and external drives.

• TalkPass — Team Hub & Offline CPU Speech Dictation
  - Collaborate with @mentions, +project / #task shortcuts, audio/video calls, screen sharing, and on-device CPU speech-to-text dictation without sending audio to third-party ad clouds.

• Vault & SkillPass.ID
  - Local Argon2id + ChaCha20-Poly1305 vault, 3-2-1 redundancy catalog, optional Zero-Knowledge AEAD (SPZK1) S3 cloud storage, and secure OIDC + PKCE sign-in.

PRIVACY FIRST
Zero ad trackers, zero third-party ad SDKs. Read our privacy policy at https://superskiller.com/privacy
```

### Release Notes — v2.40.2 (`en-US`, max. 500 chars)
```text
• 30 QA-verified languages (incl. Hebrew/Arabic RTL, workspace-switch fix & Orb mirroring)
• Default SQLCipher (AES-256) DB encryption & hardened MCP vault keyfile denylist
• EU AI Act Art. 50 badges, GDPR Art. 9 biometric consent & Annex III human oversight
• Play/Apple/Microsoft Store compliance: cleartext block, in-app Delete Account, PrivacyInfo.xcprivacy
• Zero-Knowledge AEAD (SPZK1) S3, POST_NOTIFICATIONS & Foreground Service (dataSync)
```
