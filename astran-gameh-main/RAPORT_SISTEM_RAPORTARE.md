# Sistem de raportare: profiluri, grupuri, obiecte din Shop (2026-12-14)

## Implementat
- Butoane: „Raportează utilizatorul” (profil), „Raportează grupul” (pagina de grup), „Raportează obiectul” (detaliul din Shop și magazinul de haine).
- Motive pe tip, explicații, până la 3 imagini (PNG/JPEG/WEBP, max. 1,5 MB), confirmare, mesaj de succes cu ID, erori clare.
- Totul intră în moderarea/DSA existentă (aceeași colecție `reports`, dovezi, audit, decizii Art. 17, plângeri Art. 20). Notificările Art. 16 merg și pentru grupuri și obiecte.
- Panou: filtre tip/motiv/status, căutare după ID, imagini atașate, proprietar, istoric, rezolvare/respingere, măsuri. Doar moderatori/admini.
- Măsuri noi pe grupuri și obiecte: restricționare/eliminare, reversibile prin plângere.
- Server: tinta verificată (există, vizibilă, nu e a ta), raportorul din sesiune, proprietarul din DB, limită 10/oră și 30/zi persistentă, un singur raport deschis per țintă + 24 h după închidere.
- Un moderator nu mai poate decide un raport despre el însuși.

## Endpoint-uri
- `POST /api/reports` (modificat): `target_type` include `group`, `shop_item`; câmp nou `attachments`; 409 `duplicate_report`, 429 `rate_limited`.
- `POST /api/moderation/notices`, `/api/dsa/*`: acceptă noile tipuri.
- `GET /api/moderation/admin/reports`: filtru nou `reason_code`; detaliul întoarce `attachments`.

## Baza de date (aditiv, fără migrare distructivă)
- Colecții noi: `report_attachments`, `report_dedupe`.
- `reports`: `reason_code`, `target_ref`, `attachment_count`. `groups`/`shop_items`/`clothes_items`: `moderation_state`, `moderation_decision_id`.
- Status: `pending`, `under_review`, `resolved`, `rejected`.

## Schimbări de comportament
- Anti-duplicate se aplică tuturor tipurilor raportate prin `POST /reports` (și joc, mesaj, plugin).
- Un obiect eliminat dispare și la cumpărători. Rambursarea NU este automată.
- Un grup cu măsură devine indisponibil pentru toți, inclusiv proprietar (plângerea se face din Moderare).

## Fișiere
Noi: `backend/astran_sandbox/report_intake.py`, `backend/astran_sandbox/test_report_system.py`, acest raport.
Modificate (backend): `server.py`, `moderation_service.py`, `moderation_routes.py`, `dsa_routes.py`, `group_routes.py`, `group_age.py`,
`shop_routes.py`, `clothes_routes.py`, `avatar_routes.py`, `routes.py`, `privacy.py`, `test_plugin_dsa.py` (lista de tipuri), `legal/data_inventory.json`.
Modificate (frontend): `ReportSheet.tsx`, `api/moderation.ts`, `i18n/modStrings.ts`, `app/user/[id].tsx`, `app/group/[id].tsx`, `app/shop.tsx`,
`app/clothes.tsx`, `app/moderation/admin/index.tsx`, `app/moderation/admin/report/[id].tsx`.

## Teste
- `test_report_system`: 10/10 (profil, grup, obiect, salvare, validare, duplicate, rate limit, filtre/status/istoric, neautorizat, măsură + anulare).
- Verificare separată: 16 rute admin au garda de moderator; obiectele eliminate nu se pot cumpăra/vedea.
- Suita completă: rezultatul este în mesajul de livrare. Frontend: sintaxă 9/9 fișiere, `modStrings.test` 5/5.

## NETESTAT / rămas
- Fără FastAPI, pydantic, MongoDB în mediul de test: nu am făcut cereri HTTP reale și nici scrieri în Mongo real (am folosit FakeDB și stub-uri).
- Android și ecrane mici: NETESTATE. Fără `node_modules` nu am rulat typecheck complet, lint sau aplicația.
- Eșecuri preexistente (identice înainte de modificări): `test_ticket_expired` și erori din dependențe lipsă.
- De verificat juridic: politica de confidențialitate să menționeze imaginile atașate la rapoarte.
- Imaginile atașate nu intră în exportul GDPR al raportorului.
- Limita de cerere a serverului e 12 MB; 3 imagini la maximum încap.
