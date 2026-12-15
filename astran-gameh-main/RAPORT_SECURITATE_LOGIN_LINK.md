# Login prin link: reparare account takeover (14.12.2026)

## Cauza
Singurul login prin link din aplicație este întoarcerea de la Google (broker Emergent): `?session_id=...`.
Aplicația (web și deep link) trimitea ORICE `session_id` primit la `POST /api/auth/session`, iar serverul nu
verifica dacă autentificarea fusese pornită de acel dispozitiv. Un link cu `session_id`-ul atacatorului conecta
victima la contul atacatorului, chiar peste o sesiune existentă. Secundar: tokenul de sesiune era preluat de la broker.
Reprodus pe codul vechi (handler real, broker simulat): linkul străin a creat sesiune.
Nu există în cod un „magic link” generat de Astran pe email.

## Măsuri
- `POST /api/auth/session/start`: `login_state` (în URL) + `verifier` (doar pe dispozitiv), aleatorii; pe server doar hash.
- `POST /api/auth/session`: ambele obligatorii, expirare 10 min, consum atomic, `session_id` acceptat o singură dată.
- Cerere nouă de pe același dispozitiv o anulează pe cea veche.
- Sesiune nouă generată de server; identitatea vine doar din răspunsul brokerului.
- Limită 20 cereri / 15 min / IP; `session_id` nu mai ajunge în log.
- Aplicația ignoră linkurile străine și curăță adresa web.

## Teste
| Cerința | Rezultat |
|---|---|
| 1 link valid, 2 modificat, 3-4 user ID/email schimbat | trecut |
| 5 expirat, 6 refolosit, 7 inexistent | trecut |
| 8 simultane, 9 cerere nouă, 10 sesiunea altcuiva | trecut |
| hash-only, limitare | trecut |
| frontend `loginLink.test.mts` (2 teste) | trecut |
| suita existentă | fără regresii; `test_real_jail` și `test_sandbox_security` eșuau și înainte; unele teste HTTP sunt sărite |

Testele folosesc DB și broker simulate (fastapi/MongoDB nu sunt disponibile în mediul de lucru).

## Rămas nerezolvat / de verificat
1. **Înainte de lansare:** un login Google real pe Android și web. Brokerul trebuie să păstreze `?login_state=` în
   adresa de întoarcere. Dacă îl elimină, loginul Google nu se finalizează (se refuză, nu devine nesigur).
2. **Aplicație + backend se publică împreună.** APK-urile vechi nu mai pot face login Google. Sesiunile existente rămân.
3. Un `session_id` furat (ex. altă aplicație care interceptează deep link-ul) poate fi folosit de cine îl prezintă primul,
   pentru că brokerul nu îl leagă de dispozitiv. Soluție: Android App Links sau OAuth Google direct cu PKCE.
4. Nu se controlează durata/unicitatea `session_id` la broker dincolo de verificarea de mai sus.
5. `/auth/register` răspunde 409 dacă emailul/username-ul există (enumerare). Neschimbat, ca să nu afecteze înregistrarea.
6. `user_sessions` păstrează tokenul în clar; hashing cere migrarea sesiunilor existente.
7. Fără cookie-uri: aplicația folosește Bearer (SecureStore nativ, localStorage pe web).
8. Limitarea pe IP este în memoria fiecărei instanțe.
9. `data_inventory.json` declară cele 2 colecții noi (doar hash-uri, temporare); politica de confidențialitate de revizuit juridic.
10. TypeScript nu a putut fi verificat complet (fără `node_modules`); fără build APK.

## Fișiere
backend: `server.py`, `astran_sandbox/login_link.py` (nou), `astran_sandbox/test_login_link.py` (nou), `legal/data_inventory.json`
frontend: `app/index.tsx`, `app/(auth)/login.tsx`, `src/context/AuthContext.tsx`, `src/api/client.ts`,
`src/auth/loginLink.ts`, `src/auth/pendingLogin.ts`, `src/auth/loginLink.test.mts` (noi)

## Reverificare (14.12.2026, pe v15)
- Testele de login prin link: 12/12 trecute (11 existente + 1 nou: linkul atacatorului peste un login pornit de victimă).
- Control: cu verificarea `login_state`/`verifier` scoasă temporar, testele pică; cu ea repusă, trec.
- Problemă găsită și reparată: codul de email (verificare / resetare parolă) putea fi acceptat de 4 cereri
  simultane din 4. Acum consumul este atomic (`email_verification.py`, test `test_code_single_use.py`).
- Module rulate separat: toate trec, cu teste sărite; `test_real_jail` și `test_sandbox_security` nu au rulat
  (lipsește `pytest`). Rularea cu `unittest discover` într-un singur proces dă erori și 1 eșec
  (`test_ticket_expired`), deși modulele trec separat: izolarea testelor trebuie reparată.
