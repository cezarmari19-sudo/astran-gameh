# Raport – Securizarea animațiilor multiplayer (Astran Game, v17 → v18)

## 1. Vulnerabilitatea inițială

Fluxul multiplayer (`backend/realtime.py`, WebSocket `/ws/games/{game_id}/instances/{instance_id}`) retransmitea câmpul `anim` din mesajul `state` ca **text liber** (până la 32 de caractere), la toți ceilalți jucători din cameră (și prin Redis, către alte procese).

Consecințe reale, confirmate în cod și în teste:

| # | Problemă | Unde |
|---|----------|------|
| 1 | Orice șir de ≤32 caractere era acceptat și livrat: un client modificat putea trimite mesaje către alți jucători („scrie-mi pe discord”), URL-uri, încercări de cod/expresii (`__import__(...)`, `${7*7}`, `<script>`…). Singurul filtru era detectorul de amenințări; restul trecea. | `realtime_validation.py` (`_anim_ok`), `realtime.py` |
| 2 | Canalul de comunicare ocolea moderarea/protecția pe vârstă: textul circula liber între jucători din aceeași categorie. | `_fan_out_state` |
| 3 | **Bug în client:** `animateBody` folosea valoarea primită ca cheie într-un obiect (`GAIT[anim]`). Valori ca `"constructor"`, `"toString"`, `"__proto__"` returnau obiecte din prototip și produceau valori `NaN` în animator. Reprodus pe codul original. | `frontend/src/avatar/avatarTypes.ts` |
| 4 | Nicio limită de frecvență pe schimbările de animație, nicio închidere la abuz, respingerile erau silențioase (fără log). | `realtime.py` |
| 5 | Calea Redis (stare venită de la alt proces) retransmitea payload-ul fără re-validare. | `relay_remote` |
| 6 | `json.loads` neprins pentru `RecursionError`; un `int` cu sute de cifre ridica `OverflowError` în `float()` (cădea doar conexiunea atacatorului, dar ca excepție neprevăzută). | `realtime.py`, `finite_number` |
| 7 | Frame-ul WebSocket era încărcat integral în memorie (implicit uvicorn: 16 MB) înainte ca aplicația să-i verifice lungimea. | `Dockerfile` |

## 2. Protecțiile implementate (server = autoritatea finală)

Sursa unică de adevăr: **`backend/astran_sandbox/anim_policy.py`** (doar stdlib, testabil fără FastAPI).

- **Allowlist de ID-uri**: `idle, walk, run, jump, fall, land`. Potrivire **exactă**, tip exact `str` (nu `int/bool/None/list/dict`, nici subclase de `str`), fără trim / lower-case / conversie. Registrul e `MappingProxyType` (read-only la runtime). Lungimea se verifică înainte de căutare.
- **Respingere integrală**: un `anim` invalid respinge **tot** evenimentul `state` (nu se retransmite nimic din el, nici poziția).
- **Schema `state`**: cel mult 8 chei; doar `x,y,z,ry,anim` se copiază în payload-ul retransmis (restul se ignoră și nu ajunge niciodată la alți jucători); coordonatele trebuie să fie numere finite (NaN/Infinity/bool/str/int uriaș se ignoră, comportamentul de dinainte).
- **Identitate**: `user_id`/`username` vin exclusiv din token/DB; ce trimite clientul în mesaj e ignorat.
- **Permisiuni**: `can_trigger(anim_id, social_allowed)`. Fiecare animație are un `scope`: `basic` (toți jucătorii care au trecut de handshake: token valid, membru al instanței, acces de vârstă) sau `social` (serverul reconfirmă din DB dreptul de comunicare, ca la chat). Scope necunoscut ⇒ refuz.
- **Limite**: frame ≤ 2000 caractere (+ `--ws-max-size 65536` la transport), mesaj `state` ≤ 512 caractere, ≤ 30 mesaje/s/conexiune (preexistent), **≤ 8 schimbări de animație/s/conexiune** (la depășire animația rămâne ultima acceptată, poziția continuă).
- **Abuz sustinut**: ≥ 50 evenimente respinse în 10 s ⇒ conexiunea se închide cu codul **4429** (clientul nu se reconectează automat la el).
- **Logging**: fiecare eveniment respins are cod stabil (`anim_unknown`, `anim_type`, `anim_too_long`, `oversize`, `state_too_large`, `too_many_keys`, `empty_state`, `bad_json`, `unknown_type`, `rate_limited`, `anim_rate_limited`, `anim_forbidden`, `bad_number`), contor în `anim_policy.REJECTS` și linie de log cu `user_id`, `instance_id`, `game_id`, lungime și un eșantion `repr()` truncat (fără injecție de linii noi); maximum 5 linii/10 s/conexiune.
- **Calea Redis**: `sanitize_relayed_state` reconstruiește starea din câmpuri validate; un `anim` în afara allowlist-ului se elimină, identitate invalidă ⇒ eveniment ignorat. Plasă de siguranță și în `_fan_out_state`.
- **Client** (`animIds.ts`, `useRealtime.ts`, `avatarTypes.ts`): același allowlist; nu trimite și nu aplică niciodată un ID în afara listei; nu trimite coordonate non-finite; `animateBody` nu mai folosește valoarea ca cheie; 4429 adăugat la codurile fără reconectare.

## 3. Fișiere modificate / adăugate

**Backend**
- `backend/astran_sandbox/anim_policy.py` – **nou** (allowlist, schemă, permisiuni, limitatoare)
- `backend/realtime.py` – handler WS, `relay_remote`, `_fan_out_state`, roster; eliminat `_split_by_category` (cod mort)
- `backend/astran_sandbox/realtime_validation.py` – `_anim_ok` = allowlist (nu mai există a doua cale cu text liber)
- `backend/Dockerfile` – `--ws-max-size 65536`
- `backend/astran_sandbox/test_anim_security.py` – **nou**, 34 teste
- `backend/astran_sandbox/test_group_age_protection.py` – 3 teste rescrise (vezi §6)
- `backend/GROUP_AGE_PROTECTION.md`, `backend/COMMUNITY_16_PLUS.md` – documentație actualizată

**Frontend**
- `frontend/src/play/animIds.ts` – **nou** (allowlist client)
- `frontend/src/play/animIds.test.mts` – **nou**
- `frontend/scripts/test-animate-body.sh` – **nou** (execută `animateBody` real)
- `frontend/src/play/useRealtime.ts`, `frontend/src/avatar/avatarTypes.ts`

**Raport:** `RAPORT_SECURITATE_ANIMATII.md` (acest fișier)

## 4. Rezultatele testelor

Handler-ul WebSocket **real** (`ws_instance`) peste DB în memorie și WebSocket-uri false (același harness ca `test_chat_realtime.py`).

| Scenariu cerut | Clasa de teste | Rezultat |
|---|---|---|
| 1. ID valid | `T1_ValidAnimationId` (toate cele 6 ID-uri, format pe fir, identitate din token, fără ecou) | ✅ |
| 2. ID inexistent | `T2_UnknownAnimationId` (19 variante: `Jump`, ` jump`, `jump\n`, omografe Unicode, etc.; evenimentul nu mută nici jucătorul) | ✅ |
| 3. Text în loc de ID | `T3_FreeTextInsteadOfId` (nu ajunge la nimeni, în nicio categorie de vârstă, nici în roster) | ✅ |
| 4. Payload gol | `T4_EmptyPayload` (16 variante, fără erori în log, conexiunea rămâne) | ✅ |
| 5. Payload uriaș | `T5_OversizedPayload` (frame 5 MB, 600 caractere, 40 chei, JSON bomb, int cu 400 cifre) | ✅ |
| 6. Spam | `T6_Spam` (flapping limitat la ≤ 8 schimbări/s; închidere 4429; client legitim 14 msg/s × 20 s nu e afectat; logurile limitate, fără injecție) | ✅ |
| 7. Tipuri greșite | `T7_WrongTypes` (14 valori greșite pentru `anim`, 14 pentru coordonate, 8 pentru `t`) | ✅ |
| 8. Cod prin `anim` | `T8_CodeInjection` (28 payload-uri, prototype pollution, allowlist imuabil, fără `eval/exec/compile/__import__` în calea animațiilor) | ✅ |
| 9. Sincronizare | `T9_MultiPlayerSync` (4 jucători, 2 minori + 2 adulți, aceeași animație la toți, late-joiner, calea Redis) | ✅ |
| Permisiuni, unități | `Permissions`, `PolicyUnits` (include sincronizarea allowlist client ↔ server) | ✅ |

- `test_anim_security`: **34/34 OK**.
- **Aceleași teste pe codul original** (copie cu `realtime.py`/`realtime_validation.py` neatinse): **18 din cele 33 inițiale pică** – cele care detectează vulnerabilitatea (text livrat, fără limite, fără 4429, fără sanitizare Redis ș.a.); cele 15 de regresie trec în ambele variante.
- Suita backend completă: **1104 teste; 29 eșuate (2 FAIL + 27 ERROR) – același set, nume cu nume, ca pe arhiva originală (1071 teste)**. Zero eșecuri noi. Cele 29 sunt în module neatinse (rambursări, jail/sandbox, studio_mesh, etc.) și aparțin mediului de test (fără `pytest`/`fastapi`/`pymongo`).
- Frontend: **45/45 fișiere de test OK** (44 + `animIds.test.mts`); `test-animate-body.sh` 2/2 OK. Același test pe `avatarTypes.ts` **original** pică la `"constructor"` (NaN).
- Typecheck țintit (`tsc`) pe cele 3 fișiere client modificate: 0 erori în codul meu; singurele erori sunt module terțe lipsă în sandbox (`three`, `react-native`, `expo-secure-store`, tipuri Node).

## 5. Probleme rămase / ce NU s-a putut testa

1. **Nu s-a rulat cu Starlette/uvicorn reali, Mongo real, Redis real** (fără rețea/dependențe în sandbox). Handler-ul e real, transportul nu. Testele de integrare reale rămân de rulat în CI/staging.
2. **`--ws-max-size 65536`** e netestat aici (uvicorn nu e instalat). Verificați după deploy că un frame > 64 KB este refuzat și că chatul normal merge. Dacă backend-ul rulează în alt mod decât prin `Dockerfile`, flag-ul trebuie adăugat și acolo.
3. **Nu s-a testat pe telefon/desktop real** și nu s-a rulat `expo lint`/build (lipsesc `node_modules`). Nu am atins cod specific platformei; `animateBody` a fost executat cu un rig fals și un stub pentru `three`, nu randat. **Avatarele din încărcarea din DB (`public_appearance`) nu sunt acoperite de aceste teste** (harness-ul `FakeDb` nu are colecția de avatare; eroarea „appearance load failed” din log e preexistentă) – nu am modificat acel cod.
4. **Permisiunile per animație sunt un mecanism, nu o politică bogată**: azi toate cele 6 ID-uri sunt `basic`, deci verificarea se reduce la porțile de la handshake. Ramura `social` e testată doar cu un ID adăugat în test; nu există emote-uri reale.
5. **Allowlist duplicat** (client `animIds.ts`, server `anim_policy.py`). Un test verifică sincronizarea. La adăugarea unei animații: **întâi serverul, apoi clientul**, altfel un client nou ar fi respins de un server vechi (și, la volum, închis cu 4429).
6. **Deploy gradual**: nodurile vechi încă acceptă text liber de la propriii clienți până la actualizare; nodurile noi sanitizează tot ce primesc prin Redis. Actualizați toate nodurile.
7. **Fără pedeapsă persistentă**: după 4429 clientul se poate reconecta imediat; contoarele (`REJECTS`) și limitatoarele sunt în memoria procesului, nu într-un sistem de metrici/alertare și nu escaladează la nivel de cont.
8. **Serverul validează ID-ul, nu coerența lui cu mișcarea** (un client poate afișa `jump` stând pe loc). E doar cosmetic (enum fix), dar nu e „autoritate de fizică”. Lipsa autorității de fizică/anti-speedhack pe poziții rămâne documentată în `realtime.py` (LIMITAREA #2) și nu face parte din această corecție.

## 6. Modificări de comportament (deliberate)

- **3 teste existente** din `test_group_age_protection.py` descriau comportamentul vulnerabil (text liber din `anim` livrat între jucători din aceeași categorie). Le-am rescris pe invariantul nou: niciun text liber nu ajunge la nimeni; ID-urile din allowlist ajung la toți. Acesta e efectul direct al cerinței „fără text liber”.
- `last_state` se **contopește** (nu se mai înlocuiește) la fiecare update: altfel un update fără `anim` (limitat sau doar poziție) ar șterge ultima animație acceptată din roster.
- JSON invalid, tipuri necunoscute de mesaj și frame-uri mari (non-chat) se loghează și contează la pragul de abuz (înainte erau ignorate silențios). Un client legitim nu le produce.
