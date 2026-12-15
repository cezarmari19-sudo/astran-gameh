# Community 16+ (nivelul de joc `16_plus`)

## Model
- `games.age_category`: `under_18` (toate varstele) | `16_plus` | `adult_18`. Categoria UTILIZATORULUI ramane `under_18` | `adult_18`
  (contact_policy: chat/DM/grupuri adult <-> minor NU se amesteca; nemodificat).
- **Acces la jocuri 16+** (`age_policy.can_access_16plus_content`): banda declarata 16-17 sau 18+ (DOB criptat pe server) si cont ne-restrans.
  Sub 16 / fara varsta / cont blocat: refuz. Clientul nu trimite nicio categorie care sa conteze.
- **Publicare 16+** (`age_guard.check_publish_tier`) + poarta de entitlement existenta: cere in plus verificare K-ID/provider (cont ne-limitat).
- **18+ si 16+**: un cont 18+ verificat vede/joaca jocuri 16+; un minor 16-17 nu vede 18+.

## Moderare (`content_policy.py`, reutilizeaza `moderation_service`)
- Respinge: sexual explicit/porno (under_18, 16_plus), cazino/gambling (under_18, 16_plus), gambling cu bani reali (orice nivel),
  malware/phishing/frauda, activitati ilegale, sexualizarea minorilor (orice nivel). Horror/violenta fictiva/limbaj vulgar: permis pe 16+.
- Aplicat la `POST /games`, `PATCH /games/{id}` si `PUT /sandbox/games/{id}/files` (cod). In cod, potrivirile merg la revizuire umana.
- Jurnal: `moderation_audit_log` (`auto_content_rejected`, `auto_content_flagged`). Repetare: dupa `ASTRAN_CONTENT_STRIKE_THRESHOLD`
  respingeri in 30 zile se deschide un caz pe cont; suspendarea o decide un moderator (`moderation_service.decide`).
- Imagini: doar cu un scanner inregistrat (`register_image_scanner`); implicit NU sunt analizate.

## Bani
- Minor 16-17 VERIFICAT: transfer, cumparare Shop/haine, plata cu card (Stripe intent) cu `account_password` (`account_reauth.py`); 18+ fara parola.
- Transferurile raman in aceeasi cohorta (minor verificat -> minor verificat, adult -> adult).
- `ASTRAN_MINOR_REAL_MONEY_REQUIRES_PARENT` (implicit acum `0`) readuce acordul parental. Decizie juridica de validat.


## Varsta declarata pentru grupurile 16+ / 16- (fara provider extern)
Implicit (`ASTRAN_DECLARED_AGE_GROUPS`, ON; `0` = comportamentul vechi) varsta DECLARATA la inregistrare (DOB criptat, salvat si
verificat pe server; clientul nu poate trimite categoria) deschide grupurile 16+ si 16-, fara K-ID / alt provider.
- Nivel nou de eligibilitate `declared` (`age_policy.ELIG_DECLARED`); stare `ui_status = declared_age`. Contul nu mai ramane
  `limited` / `AGE_VERIFICATION_REQUIRED` / `restricted`, iar `pending` abandonat nu blocheaza nimic.
- 16+ declarat (16-17 sau 18+ neatestat): joc, block, prieteni, DM, grupuri, wallet (vizualizare), shop (browse), publicare, jocuri 16+.
- 16- declarat: la fel, fara publicare (scop parental `publish`) si fara jocuri 16+.
- RAMAN pe verificare reala (provider / acord parental), neschimbat: continut 18+, monetizare, cumparare Shop, bani reali, transferuri.
- Contact: treapta `16_plus_declared` (contact_policy) comunica cu grupurile 16+/16- SI cu adultii 18+ (decizie de produs; inainte era separata
  de adultii verificati); sub 16 <-> adult ramane interzis. Un refuz/retragere explicita a parintelui (sub 16) NU se ocoleste prin varsta declarata.
- Corectarea datei (`dob_correction`): reautentificare + o singura corectie aplicata + pauza + plafon anual + jurnal; intre grupurile
  16-/16+ se aplica fara provider; NU poate da 18+ (`age_category` ramane `under_18`; `adult_18` doar prin atestare).
- Risc rezidual (decizie de produs/juridica): un copil poate declara 16+ si intra in grupul 16+. Acordul parental sub 16 (GDPR art. 8)
  trebuie validat juridic; `ASTRAN_DECLARED_AGE_GROUPS=0` il readuce imediat.


## Moderarea mesajelor 16+ (injuraturi libere, amenintari reale blocate) - `chat_moderation.py`, `threat_detector.py`
Aplicata EXCLUSIV pe server, in toate suprafetele sociale: chat din joc (WS), DM (HTTP), chat de grup, nume/descriere de grup si
`anim` (din `state`: acum doar ID-uri dintr-un allowlist fix, deci fara text de moderat - vezi `anim_policy.py`). Clientul nu trimite si nu poate alege nicio treapta/varianta.
- **Injuraturi**: pentru treptele 16+ (`16_17`, `16_plus_declared`, `adult_18`) regulile cu `category: profanity` din
  `config/chat_filter_rules.json` NU se aplica (se livreaza varianta "relaxata", stocata ca `relaxed` langa `safe`). `hate`/`self_harm`/`abuse`
  raman active. Sub 16: comportamentul vechi; mesajele unui copil sub 16 raman filtrate si pentru spectatorii 16+.
  O regula fara `category` primeste implicit `profanity` (mask_word) sau `abuse` (mask_sentence) - o regula serioasa veche nu devine "libera".
- **Amenintari** (`threat_detector.assess`): scor contextual (verb de violenta + tinta + intentie, +semne de realitate, -joc/gluma/idiom/negatie/
  trecut/vorbire raportata/meta), cu normalizare (leet, homoglife, zero-width, litere repetate, separatori) si limbi RO/EN + ES/FR/DE/IT/PT/TR/PL/RU/UK.
  Nu exista lista globala "kill/death/fuck/shit". Scor >= 7 => mesaj REFUZAT inainte de stocare/livrare/Redis, cu codul `threat_blocked` si mesajul
  "Mesajul conține o amenințare interzisă în Astran Game.". Refuzul se aplica indiferent de treapta expeditorului (mesajul ar putea ajunge la un 16+).
  Detector defect => fail-closed (`unavailable`). Mesajele de grup vechi, stocate inainte, se ascund la citire daca sunt amenintari.
- **Escaladare** (`threat_escalation.py`, `chat_threat_events`, TTL 90 zile, FARA text): 1 = avertisment, 2 = ultim avertisment, 3 in 30 zile sau o
  amenintare `credible` = mute temporar de chat (`users.chat_muted_until`, 1h / 24h) + eveniment `chat_threat_escalated` in `moderation_audit_log`
  pentru decizie UMANA. Nu exista ban/suspendare automata; un mesaj ambiguu (scor 4-6) trece si nu se pedepseste.
- Config: `ASTRAN_THREAT_STRIKE_THRESHOLD` (implicit 3). Teste: `python -m unittest astran_sandbox.test_threat_16plus` (+ cazuri DM in `test_dm_routes`).
- Limite: nu intelege ironia subtila; limbi nelistate (ex. araba) neacoperite; imagini/voce neanalizate; ce scapa se prinde prin raportare + moderare umana.
