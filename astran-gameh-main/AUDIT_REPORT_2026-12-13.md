# Raport audit — 13.12.2026

Domeniu: scanare automată + teste. NU este o citire linie cu linie a întregului cod.

## Inspectat
492 fișiere în arhivă. Module scanate: backend (server.py, realtime.py, astran_sandbox), frontend (app, src), app.json.

## FIXED
BUG-1 (Ridicat, mobil; dedus din cod, NEREPRODUS pe dispozitiv): KeyboardAvoidingView nu avea efect pe Android
(behavior=undefined) deși edgeToEdgeEnabled=true, deci tastatura putea acoperi câmpurile.
Fișiere: (auth)/login, register, forgot; group/chat; wallet; studio/create; ScriptEditor; AccountPasswordModal.
BUG-2 (Mediu, aceeași cauză): setările grupului și foaia de publicare din Shop nu aveau KeyboardAvoidingView.
Fișiere: app/group/[id].tsx, app/shop.tsx.
Test de regresie nou: frontend/src/keyboard.test.mts

## VERIFIED (simulat, în container)
- Teste frontend (node --test): 207 trecute, 0 picate.
- Sintaxă TS/TSX: 245 fișiere, 0 erori (NU este type-check complet).
- Python se compilează.
- Teste backend cu stub-uri, rulate modul cu modul: 1040; singurele probleme sunt cele de mai jos.
- Toate componentele <Modal> au onRequestClose (butonul Back).
- Rutele fără autentificare din server.py (după nume): login/register/reset/config/webhook; autentificarea internă a webhook-ului nu a fost reverificată.

## NOT FIXED
- test_privacy_policy.test_mongo_collections_are_inventoried PICĂ: colecții nedeclarate în backend/legal/data_inventory.json
  (ex. game_versions, game_changes, user_plugins, plugin_listings, content_policy_strikes; unele nume pot fi fals pozitive).
  Cere reevaluarea politicii de confidențialitate (decizie juridică), nu doar adăugare în listă.
- `unittest discover` dă erori când modulele rulează împreună (stub-urile FastAPI se calcă între ele).
  Rulează fiecare modul separat: python -m unittest astran_sandbox.test_xxx

## BLOCKED (lipsesc dependențe, fără rețea)
Build Expo/APK, tsc complet, ESLint, FastAPI/MongoDB reale, test_real_jail și test_sandbox_security (pytest).

## NOT TESTED
Dispozitiv Android real, orientări/rezoluții, performanță/RAM, 3D, multiplayer, plăți, apelurile API frontend↔backend,
audit de securitate manual aprofundat.

## Performanță / securitate
Nicio modificare și nicio vulnerabilitate nouă confirmată în această trecere.

## Riscuri rămase
Verifică pe telefon ecranele de mai sus cu tastatura deschisă (mai ales modalele). Modificările afectează și iOS doar unde
behavior era deja "padding" sau în cele două foi noi.

## Trecerea 2 — autentificare, Wallet, Astrans (backend/server.py)
FIXED (testat: astran_sandbox/test_wallet_handlers.py pentru BUG-3 și BUG-5):
- BUG-3: aceeași cheie de idempotență cu altă sumă/alt destinatar întorcea "ok" cu tranzacția veche; acum 409.
- BUG-4 (netestat automat): /wallet/buy putea returna tranzacția altui cont pentru aceeași plată; acum 409.
- BUG-5: dacă apelul Stripe eșua, checkout-ul rămânea blocat; acum se eliberează.

NOT FIXED / risc:
- Google Play: verificarea nu leagă purchase token-ul de cont (ex. obfuscatedAccountId). Cine obține un token
  necreditat îl poate revendica. Cere modificare și în client; de verificat și la Apple.

Revizuite fără probleme găsite (citire de cod, nu pentest): login, parolă uitată/reset/schimbare,
debit/credit atomic, semnătura webhook-ului Stripe (apelată; implementarea nu a fost citită).

## Trecerea 3 — Astran Studio, salvare/încărcare
FIXED (dedus din cod; test static frontend/src/studio/loadGuard.test.mts, nereprodus pe dispozitiv):
- BUG-6: dacă jocul nu se încărca, Save putea suprascrie scena de pe server cu una goală (app/studio/create.tsx).
- BUG-7: dacă modelul nu se încărca, Save putea înlocui piesele salvate (app/model-studio/[id].tsx).
- BUG-8: dacă fișierele proiectului nu se încărcau, un Save ștergea ciorna locală de cod încă nerecuperată.
NOT TESTED: undo/redo pe dispozitiv, rulare joc, export, restaurare versiuni, endpoint-urile de salvare din backend.

## Trecerea 4 — legături aplicație–server, mesagerie
VERIFIED (static): 238 apeluri api() din aplicație au o rută corespunzătoare între cele 303 de pe server
(cale și, unde se poate deduce, metodă). Nu verifică forma datelor trimise/primite și nici WebSocket-urile.
FIXED:
- BUG-9: în chatul de grup, mesajul scris se pierdea dacă trimiterea eșua (app/group/chat.tsx).
- BUG-10: copii vechi ale modulelor DM în app/dm (DmContext, DmAvatar, dmStore + testul lor), tratate de expo-router
  ca ecrane. Șterse; aplicația folosește src/dm (versiunea mai nouă). Numărul de teste scade din acest motiv.
NOT TESTED: DM și grupuri în timp real, moderare (logică), multiplayer.

## Trecerea 5 — cumpărarea de Astrans (Google Play)
FIXED:
- BUG-11 (critic, dedus din documentația de migrare expo-iap, nereprodus): package.json cere expo-iap ^5.3.2, iar 5.x a
  înlocuit request.ios/android cu request.apple/google. app/wallet.tsx folosea cheile vechi.
- Legarea achiziției de cont (testat: test_play_account_binding.py). Înlocuiește riscul Google Play din trecerea 2.
NOT FIXED / risc:
- Achizițiile fără obfuscatedAccountId (versiuni vechi ale aplicației) sunt acceptate ca înainte.
- iOS: aplicația citește transactionReceipt/jwsRepresentationIOS (eliminate din expo-iap), iar serverul folosește
  verifyReceipt; cumpărarea pe iOS trebuie refăcută separat.
NOT TESTED: cumpărare reală cu cont de test Google Play.

## Trecerea 6 — multiplayer (backend/realtime.py)
FIXED (testat cu pubsub fals: astran_sandbox/test_redis_bridge.py; nu cu Redis real):
- BUG-12: cu REDIS_URL setat, bucla de recepție pornea fără niciun abonament, iar redis-py listen() se oprește în
  acest caz. Jucătorii și mesajele private de pe procese diferite nu s-ar fi primit. Fără REDIS_URL nu are efect.
- Bucla se reia acum după o eroare.
NOT TESTED: clientul de multiplayer din aplicație, reconectarea, încărcarea cu mulți jucători. Logica de moderare.

---

## Trecerea 7 — arhiva v6 (verificare de tipuri parțială, navigare)

### Raport (12 puncte)
1. Fișiere: 494 în arhivă, scanate automat. Citite direct doar zonele legate de problemele de mai jos (NU audit linie cu linie).
2. Module: navigare, importuri, dependențe, profil/avatar, acoperirea GDPR (ștergere/export), testele backend și frontend.
3–4. Bug-uri găsite și reparate (FIXED; dispozitiv: NOT TESTED):
   - BUG-13 (Ridicat): ecranul /user/[id] lipsea; apăsarea pe un prieten (Acasă) sau pe creatorul unui joc ducea la o rută
     inexistentă. Adăugat app/user/[id].tsx (profil minimal, adaugă/acceptă prieten, mesaj).
   - BUG-14 (Mediu): profile.tsx importa 6 nume care nu există în avatarTypes; codul de haine nu putea rula. Eliminat.
   - BUG-15 (Mediu, dedus din cod): previzualizările din Profil și Avatar puteau afișa corpul implicit dacă serverul
     răspundea înaintea pornirii contextului GL.
   - BUG-16 (Scăzut): GET /users/{id} returna și conturi în curs de ștergere. Doar compilat, fără test.
5. NOT FIXED: inventarul GDPR (testul pică; ștergerea și exportul acoperă user_plugins, plugin_listings, game_changes,
   content_policy_strikes după citirea codului, dar textul politicii cere decizie juridică); afișarea hainelor pe avatar
   (neimplementată în frontend); cumpărarea pe iOS; achizițiile Google Play fără obfuscatedAccountId; unele texte
   din Prieteni sunt doar în engleză; testele eșuează dacă sunt rulate toate într-un singur proces.
6. Securitate: doar BUG-16. Nu s-a făcut test de penetrare.
7. Performanță: nicio modificare, nemăsurată.
8. Teste (simulate, în container): frontend 199/199; backend 1047 rulate modul cu modul, cu 3 module picate:
   test_privacy_policy (1 eșec, vezi pct. 5), test_real_jail și test_sandbox_security (lipsește pytest, BLOCKED).
   tsc cu dependențe lipsă: verificare PARȚIALĂ (rămân erori de tip din lipsa bibliotecilor și câteva de tip `unknown`).
9. Build APK/Expo, ESLint: BLOCKED (fără node_modules și rețea).
10. NOT TESTED: dispozitiv Android, orientări, 3D, multiplayer, plăți, FastAPI/MongoDB/Redis reale.
11. Modificate: backend/server.py, app/(tabs)/profile.tsx, app/(tabs)/avatar.tsx; noi: app/user/[id].tsx,
    src/navigation.test.mts.
12. Riscuri: ecranul nou de profil trebuie încercat pe telefon.
