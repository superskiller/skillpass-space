# Adatvédelmi tájékoztató (Privacy Policy) — SuperSkiller.com ZRt. / SkillPass Space

**Hatályos:** 2026. december 20-tól · **Publikációs URL:** `https://superskiller.com/privacy` · **Webes tájékoztató:** `https://skillpass.space/adatvedelem`

---

## 1. Adatkezelő adatai
- **Cégnév:** SuperSkiller.com ZRt.
- **Székhely:** 1054 Budapest, Szabadság tér 7., Magyarország
- **Cégjegyzékszám:** 01-10-048848 *(bejegyző bíróság / Ekertv. 4. § h): Fővárosi Törvényszék Cégbírósága)*
- **Adószám:** 25561942-2-41
- **Képviselő:** Kerek István
- **Kapcsolat / Adatvédelem:** `support@skillpass.id` · **Biztonsági kapcsolattartó (CVD):** `security@skillpass.space` · **EU DSA 11–12. & 16. cikk (`Notice-and-Action`):** `abuse@skillpass.space` · https://superskiller.com/support
- **Kapcsolódó ökoszisztéma-szabályzatok:** [skillpass.space/adatvedelem](https://skillpass.space/adatvedelem) · [skillpass.space/aszf](https://skillpass.space/aszf) · [skillpass.id/hu/adatvedelem](https://skillpass.id/hu/adatvedelem) · [skillpass.id/hu/impresszum](https://skillpass.id/hu/impresszum)

## 2. Milyen adatokat kezel a SkillPass Space alkalmazás?
A SkillPass Space „**local-first**” szemléletű: a készülékeden vagy külső USB/SD meghajtóidon tárolt fájlok tartalmához alapértelmezés szerint **nem** férünk hozzá központi szervereinken.

1. **SkillPass.ID fiók- és hitelesítési adatok (csak opcionális bejelentkezés esetén):**
   - Név, e-mail cím, felhasználói azonosító (`sub`), OIDC/PKCE munkamenet-tokenek (Windows Credential Manager, Linux Secret Service, macOS Apple Keychain vagy helyi `ChaCha20-Poly1305` titkosított kulcstár `0600` jogosultsággal, Androidon alkalmazás-szintű `ChaCha20-Poly1305` titkosított tároló).
2. **Helyi fájlok, P2P szinkron és hálózati szuverenitási módok (`FilePass`, `P2P Sync`, `EditPass`, `TalkPass`):**
   - A fájlok a helyi eszközön maradnak, vagy közvetlen, végponttól végpontig titkosított (`Iroh QUIC / TLS 1.3`, Ed25519 végpont-hitelesítés, LAN HMAC-SHA256) csatornán mozognak a saját eszközeid/meghívott partnereid között. Opcionális felhőtárhely (`SkillPass.space` / `s3.skillpass.space`) kizárólag kifejezett felhasználói bekapcsolás esetén használatos, és feltöltés előtt **kötelező kliensoldali Zero-Knowledge AEAD (`SPZK1`: `ChaCha20-Poly1305` + `BLAKE3`) titkosításon** megy keresztül.
   - **Gyári alapértelmezés (`eu_cosmos`):** **EU adatközpontban futó, Big-Tech szolgáltatóktól függetlenített infrastruktúra** (`relay.skillpass.space`, `pkarr.skillpass.space`, `dns.skillpass.space`, `turn.skillpass.space`, `signal.skillpass.space`, `updates.skillpass.space`, `registry.skillpass.space`, `models.skillpass.space`) — alapértelmezésben nem továbbítunk adatot Google, Microsoft/GitHub, jsDelivr, HuggingFace vagy `n0.computer` szerverekre.
   - **Választható módok (Zero Vendor Lock-In):** a felhasználó vagy vállalati adminisztrátor szabadon választhat saját üzemeltetésű végpontokat (`custom_self_hosted`), szigorúan helyi hálózati/VPN módot (`local_only` — külső relay és STUN teljesen letiltva), vagy önkéntesen harmadik feles nyílt végpontokat (`standard`), amely esetben a kiválasztott külső szolgáltató saját adatkezelési szabályzata irányadó.
3. **Készülék-engedélyek indoklása (Android / mobil):**
   - **`MANAGE_EXTERNAL_STORAGE` / Tárhely-hozzáférés:** kétpaneles fájlkezelőhöz, BLAKE3 SafeCopy másoláshoz/áthelyezéshez és külső USB-OTG / SD meghajtók eléréséhez szükséges.
   - **`RECORD_AUDIO` és `MODIFY_AUDIO_SETTINGS`:** kizárólag a TalkPass WebRTC hívásokhoz és a teljes egészében **eszközön (helyi CPU-n) futó** Whisper hangdiktáláshoz használatos; a diktálási hanganyagot nem küldjük harmadik fél AI-felhőjébe.
   - **`CAMERA`:** kizárólag a TalkPass videóhívások során, felhasználói engedéllyel aktív.
   - **`POST_NOTIFICATIONS`:** kizárólag a csapatüzenetek (TalkPass), riasztások és P2P szinkronizálási értesítések megjelenítésére (Google FCM- és hirdetésfüggőség nélkül).
   - **`FOREGROUND_SERVICE_DATA_SYNC`:** a felhasználó által indított titkosított P2P mappaszinkron és fájlátvitel háttérben történő megbízható befejezéséhez szükséges (látható állandó értesítéssel).
4. **Támogatási hibajegyek és e-mailek:**
   - A `support@skillpass.id` címre vagy a hibajegy-rendszeren (`https://skillpass.id/hu/account/tickets/add`) beküldött adatok kizárólag a hibaelhárítás céljából kerülnek feldolgozásra. Az alkalmazásbeli **Súgó (`HelpFaqModal`)** űrlapja alapértelmezés szerint **helyi hibajegy-naplóba** (`ProjectPass → Support Ticket Project → SkillPass Space app`) menti a bejegyzést és az opt-in diagnosztikát; hivatalos ügyfélszolgálati panaszhoz (`Fgytv. 17/A. §`) vagy GDPR DSAR kérelemhez használd a közvetlen beküldést (`skillpass.id` / `support@skillpass.id`).
5. **`WebPass`, `CleanPass`, `remote-commands`, `BYO CLI` és zárt társalkalmazások (`v2.43–v2.52.0`):**
   - **`WorldAtlasOfAI` (`Everengine Kft.`, `Cloudflare Workers`):** külön adatkezelői/üzemeltetői határ; a `login_hint` e-mail átadása kizárólag egyszeri, kifejezett felhasználói hozzájárulással történik.
   - **`CleanPass`:** helyi gyorsítótár- és lomtár-elemzés, kizárólag az eszközön fut.
   - **`remote-commands`:** felhasználói fiókhoz kötött eszközök közötti távoli szinkron/frissítés (Store kiadásokban hard-tiltva).
   - **`BYO CLI` ágensek (OpenAI, Anthropic, Google):** a felhasználó saját fiókjai és szolgáltatói — **nem** a SuperSkiller.com ZRt. adatfeldolgozói.
   - **8 zárt forráskódú társalkalmazás (`SP-DEV-*`):** `suite-context.json` és `sibling-assertion` lokális hídon csatlakoznak; külön kereskedelmi licenc alá tartoznak (≠ `MIT OR Apache-2.0` mag).
   - **`ProjectPass` M1 SLA:** az SLA visszaszámláló és helyettesítés kizárólag operatív ügymenet-folytonosságra szolgál (tilos automatizált munkavállalói teljesítményértékelésre / szankcióra használni, `Mt. 11/A. §`).
5. **Elektronikus aláírás és külső aláíró portál (`SignPass` & `https://sign.skillpass.space`):**
   - **Szerepkörök:** A dokumentum tartalma és aláírási meghívói tekintetében a kiküldő szervezet/felhasználó (**Feladó**) az önálló adatkezelő, a SuperSkiller.com ZRt. adatfeldolgozó (B2B DPA); az aláíró opcionális **SkillPass.ID** fióknyitása és *„Claim Signed Documents”* (`email_verified === true` + kanonikus `skillpass_sub`) archívuma tekintetében a SuperSkiller.com ZRt. önálló adatkezelő.
   - **Jogalap és megőrzés:** Szerződés teljesítése (GDPR 6. cikk (1) b)) és jogos érdek az aláírási bizonyíthatóságra (GDPR 6. cikk (1) f) + 17. cikk (3) e)). OTP: **10 perc**; publikus meghívó link: alapért. **30 nap** (7–90 nap); lezáratlan/lejárt/visszavont boríték: **90 nap**; vendég letöltő ablak: **30–90 nap**; feladói Vault/S3 archívum: **1 / 5 / 8 év** (`PAdES-B-LTA`).
   - **Feldolgozási módok:** Böngészős aláírásnál az izolált, `Zero-Egress` `pyHanko` konténer kizárólag **RAM-ban** pecsétel (≤ 120 mp memória-nullázással), majd `SPZK1` / `XChaCha20-Poly1305` AEAD titkosítással kerül S3-ra; asztali/mobil **Local / Hash-Only** módban (`SkillPass Digital ID`, helyi PKCS#11 vagy hash-only CSC v2) a nyers PDF nem hagyja el az eszközt. Opcionális külső BYO szolgáltatók (pl. Adobe Acrobat Sign, Odoo Sign, QTSP-k) csak kifejezett opt-in jóváhagyással és a felhasználó saját fiókjával/DPA-jával használhatók.
6. **Nincs reklám- vagy viselkedéskövető SDK:**
   - Az alkalmazás **nem** tartalmaz hirdetési SDK-t, nem értékesít személyes adatot, és nem végez harmadik feles profilozást.

## 3. Adatfeldolgozók és joghatóság (GDPR 28. cikk és V. fejezet)
- **Képes Art Stúdió Kft.** (Magyarország, EU — infrastruktúra, üzemeltetés, fejlesztés)
- **Everengine Kft.** (Magyarország, EU — rendszerüzemeltetés, szoftverfejlesztés)
- **Hetzner Online GmbH** (Németország, EU — Object Storage tárhely és sütimentes `monitor.cat` webanalitika)
- **Strasmore, Inc. (SSD Nodes)** *(USA bejegyzésű jogi személy; hálózati/adatközponti al-adatfeldolgozó: **Hivelocity, LLC**)* — a Cosmos hálózati közvetítő és tükör-infrastruktúrát az **Iron Mountain AMS-1 adatközpontban (J.W. Lucasweg 35, 2031 BE Haarlem, Hollandia, EU; `cosmos1796415069`, #54127)** üzemelteti. A társasági székhely miatt a GDPR 28. cikk szerinti Adatfeldolgozói Szerződés (DPA), 2021/914/EU Általános Szerződési Feltételek (EU SCC), Transzfer Hatásvizsgálat (TIA) és kiegészítő technikai garanciaként **kötelező kliensoldali Zero-Knowledge AEAD titkosítás (`SPZK1`)** + kérésnapló-eldobás (`log discard`) van érvényben.
- **Mailgun (Sinch AB)** *(opcionális tranzakciós e-mail továbbítás `ConnectPass` / `SignPass` értesítésekhez)* — alapértelmezés szerint **EU régió (`mgeu.skillpass.space` → `api.eu.mailgun.net`)**; a US régió (`mg.skillpass.space` → `api.mailgun.net`) kizárólag kifejezett felhasználói opt-in választás esetén aktív (*Schrems II* figyelmeztetéssel).
- **Cloudflare, Inc.** *(USA)* — kizárólag **`DNS Only`** (szürke felhő, TLS proxy nélkül) hiteles névfeloldó szolgáltatás; a Cloudflare nem áll közbe TLS-proxyként és nem látja az adatforgalmat.

## 4. Adatmegőrzési idő, titkosítás és GDPR 6. cikk szerinti jogalap
- **Helyi Vault, `SQLCipher` és kliensoldali Zero-Knowledge felhőtitkosítás:** A `vault_secrets` érzékeny titkai `Argon2id` + `ChaCha20-Poly1305` AEAD titkosítással védettek a helyi gépen; az exportált biztonsági mentés (`.spvault.json`) kliensoldali `PBKDF2-SHA256 + AES-256-GCM` titkosítást használ. A helyi **`catalog.db` SQLite adatbázis alapértelmezés szerint `SQLCipher` (AES-256-CBC + HMAC-SHA512) titkosítással** tárolódik (kulcsfájl: helyi `0600` jogosultságú `vault/catalog_db.key`, amelyet az MCP homokozó tiltólistája blokkol; OS kulcstár/envelope integráció következő mérföldkőként tervezve; haladó beállításként a felhasználó kifejezett kockázat-elfogadással kikapcsolhatja `plaintext_user_opted_out` módra, ami audit-naplózásra kerül). Minden `SkillPass.space` / `s3.skillpass.space` felhőbe feltöltött profil-, katalógus- és fájladat **a feltöltés előtt a kliensen `ChaCha20-Poly1305` + `BLAKE3` (`SPZK1`) AEAD titkosítással** záródik le (zárolt Vaultnál a felhőfeltöltés tiltott).
- **EU AI Act (4., 5., 50. cikk & Annex III) és Biometria (GDPR 9. & 22. cikk):** A `TalkPass` hangasszisztensei, `AgentPass` chatjei és `SignPass` összefoglalói állandó AI-transzparencia jelvénnyel (`ai_act.art50.*`), hang/kép/videó/PDF esetén `AudioSeal` / `C2PA` metaadattal működnek. Hangklónozáshoz és arc-avatarhoz érvényes, `SignPass`-szal aláírt `voice_consent_id` kötelező (hiányában `HTTP 403`; nyers biometria szigorúan `local-only`; visszavonáskor 1-tranzakciós kaszkád-törlés). Magas kockázatú (`high_annex_iii`) folyamatoknál kötelező emberi jóváhagyás, 5 éves audit-megőrzés és GDPR 22. cikk (3) szerinti *„Felülvizsgálat kérése”* (`ProjectPass` eszkaláció) érvényes.
- **`MonitorPass` & `ScreenPass`:** A távoli gép-telemetria munkahelyi használata kizárólag az Mt. 11/A. § és GDPR szerinti előzetes munkavállalói tájékoztatással végezhető. A `ScreenPass` képernyőfotókból hibajegy csatolása előtt a felhasználó felelőssége a személyes/bizalmas adatok (PII) kitakarása.
- **Szerződés teljesítése (GDPR 6. cikk (1) b)):** Helyi klienshasználat, explicit P2P fájlszinkron, opcionális SkillPass.ID bejelentkezés és felhőtárhely-használat.
- **Jogos érdek (GDPR 6. cikk (1) f)):** Sütimentes, IP-tárolás nélküli webanalitika (`monitor.cat`) és LAN/P2P biztonsági audit-naplózás.
- **Adatmegőrzés:** Fiókadatok a fiók fennállásáig vagy törlési kérelemig kerülnek megőrzésre; hálózati kommunikáció `TLS 1.3` és végponttól végpontig titkosított `Iroh QUIC` csatornán zajlik.

## 5. Fiók- és adattörlés kérelmezése {#account-deletion}
A felhasználó bármikor kérheti SkillPass.ID fiókja és kapcsolódó szerveroldali adatai végleges törlését:
1. **Alkalmazáson belül / Online:** a *Beállítások → Adatvédelem és biztonság* menüpont natív **Fióktörlés** gombjával (helyi munkamenet azonnali törlése + átirányítás: [skillpass.id/account/delete](https://skillpass.id/account/delete)), vagy tartalékként a [skillpass.id/hu/account](https://skillpass.id/hu/account) fiókkezelőn és hibajegyben: [skillpass.id/hu/account/tickets/add](https://skillpass.id/hu/account/tickets/add).
2. **E-mailben:** küldj „*Fióktörlési kérelem / Account Deletion*” tárgyú levelet a regisztrált e-mail címedről a `support@skillpass.id` címre.
3. **Határidő:** a kérelmet legfeljebb **30 napon belül** teljesítjük; a helyi készülékeden tárolt fájlokat az alkalmazás eltávolításával (`uninstall`) vagy a lokális tároló törlésével tudod megszüntetni.

## 6. Érintetti jogok és jogorvoslat (GDPR)
Az EU 2016/679 rendelete (GDPR) alapján kérelmezheted személyes adataidhoz való hozzáférést, helyesbítését, törlését, kezelésük korlátozását, az adathordozhatóságot, illetve tiltakozhatsz az adatkezelés ellen a `support@skillpass.id` címen.
- **Felügyeleti hatóság:** Nemzeti Adatvédelmi és Információszabadság Hatóság (NAIH), 1055 Budapest, Falk Miksa utca 9-11., [naih.hu](https://naih.hu), `ugyfelszolgalat@naih.hu`.

---

## English Summary — Privacy Policy (`SkillPass Space`)
- **Data Controller:** SuperSkiller.com ZRt., 1054 Budapest, Szabadság tér 7., Hungary (Tax ID: `25561942-2-41`, Reg: `01-10-048848`, Representative: Kerek István). Contact: `support@skillpass.id`.
- **Processors & Infrastructure Jurisdiction:** Képes Art Stúdió Kft. (HU/EU), Everengine Kft. (HU/EU), Hetzner Online GmbH (DE/EU — Object Storage & cookie-free `monitor.cat`), **Strasmore, Inc. d/b/a SSD Nodes** (US legal entity operating our Cosmos server physically located at **Iron Mountain AMS-1, J.W. Lucasweg 35, 2031 BE Haarlem, Netherlands (EU; `cosmos1796415069`)** with sub-processor **Hivelocity, LLC**, covered by GDPR Art. 28 DPA, 2021 EU SCCs, TIA, and client-side Zero-Knowledge AEAD), **Mailgun (Sinch AB)** (EU default `mgeu.skillpass.space` → `api.eu.mailgun.net`, US opt-in only with Schrems II notice), and **Cloudflare, Inc.** (US — authoritative **`DNS Only`** resolution without TLS proxying). EU CRA CVD: `security@skillpass.space`; EU DSA Art. 11–12 & 16 Notice-and-Action: `abuse@skillpass.space`.
- **EU Datacenter & Big-Tech-Free Default (`eu_cosmos`):** By default, SkillPass Space routes relay, discovery, TURN, updates, marketplace, and Whisper WASM/ONNX mirrors through our EU-datacenter Cosmos endpoints without contacting Google, GitHub, jsDelivr, HuggingFace, or `n0.computer`. Users may freely switch to `custom_self_hosted`, `local_only`, or optional third-party `standard` endpoints (Zero Vendor Lock-In).
- **Local-First, Zero-Knowledge Cloud & SignPass:** SkillPass Space contains **no advertising or third-party tracking SDKs**. All optional `SkillPass.space` / `s3.skillpass.space` cloud uploads are encrypted client-side before upload using `SPZK1` (`ChaCha20-Poly1305` + `BLAKE3` AEAD) with keys retained strictly on your device (uploads fail closed while Vault is locked). For `SignPass` & `sign.skillpass.space` (GDPR Art. 6(1)(b) & 6(1)(f)/17(3)(e)), Senders act as Controllers and SuperSkiller.com ZRt. as Processor (and Controller solely for optional SkillPass.ID `email_verified === true` *Claim Signed Documents* linking via `skillpass_sub`); web PDF sealing runs **RAM-only** (≤ 120s zeroizing, `Zero-Egress`) while Local / Hash-Only signing keeps raw PDFs on-device. Optional BYO providers (e.g. Adobe Acrobat Sign) require explicit opt-in under the user's own account/DPA.
- **Account Data:** Only name, email, and OIDC/PKCE authentication tokens are processed when signing in via SkillPass.ID (stored in OS credential stores or local `ChaCha20-Poly1305` encrypted token stores). All network traffic uses `TLS 1.3` / `Iroh QUIC` E2E encryption.
- **Account & Data Deletion:** Request full account deletion anytime via the in-app **Delete Account** button in *Settings → Privacy & Security* (clears the local session and opens [skillpass.id/account/delete](https://skillpass.id/account/delete)), fallback [skillpass.id/hu/account](https://skillpass.id/hu/account), or by emailing `support@skillpass.id` (processed within 30 days).
