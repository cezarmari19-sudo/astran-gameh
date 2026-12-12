# Plugin-uri Studio si DSA

Plugin-urile publicate de utilizatori (piata de plugin-uri) folosesc **fluxul DSA existent** al platformei (`moderation_service`),
cu tinta `plugin`. Nu exista un sistem paralel de raportari.

## Cine poate publica
Doar utilizatorii din grupele **16+ si 18+**. Varsta o calculeaza SERVERUL (`age_policy.evaluate_access`: data nasterii criptata +
atestare); campurile `age_band` / `age_category` trimise sau stocate pe cont nu conteaza. Conturile fara varsta valida sau cu
functii limitate pana la verificare sunt blocate (fail-closed), la fel ca la celelalte functii de continut generat de utilizatori.
Instalarea si folosirea plugin-urilor raman permise conform regulilor existente.

## Ciclul de viata al unui plugin
1. **Trimis la review** (`pending`): politica automata de continut (`content_policy`, aceeasi ca la jocuri) + snapshot imuabil al versiunii.
   Nu e vizibil public.
2. **Aprobat** de personalul de moderare (`approved`): singura actiune de personal fara efect restrictiv. Apare in piata.
3. **Respins** (un plugin `pending`) sau **suspendat** (un plugin `approved`) = **decizie DSA**, nu o nota de admin: caz din proprie
   initiativa + `decide` (motivare Art. 17 catre autor, drept de plangere Art. 20, jurnal de audit, raport de transparenta).
4. **Eliminat** de moderare (`removed`) dupa o raportare / notificare: la fel, decizie DSA.
5. **Retras** de autor (`withdrawn`): doar `pending` / `approved`. Un plugin aflat sub moderare nu poate fi retras ca sa ocoleasca plangerea.

## Raportare si notificare
Orice utilizator poate raporta un plugin **publicat** al altcuiva prin formularul existent (`ReportSheet`, `targetType="plugin"`):
raportare de regula sau notificare Art. 16, cu confirmare de primire. Dovezile (`report_evidence`) contin snapshot-ul cu **codul integral**
(pana la 50.000 de caractere), permisiunile, autorul si un hash SHA-256. Autorul plugin-ului devine "utilizatorul raportat". Un plugin
nevizibil altora (in review / respins) nu poate fi raportat (nu confirmam existenta lui).

## Efectul unei decizii
* `remove_content_policy` / `restrict_content` pe listare: `removed` / `suspended` (un plugin respins din review: `rejected`).
* **Copiile deja instalate** (`user_plugins.origin_listing_id`) se dezactiveaza: `moderation_disabled`, clientul refuza sa le ruleze si
  serverul nu mai ofera codul lor. Efectul e legat de `moderation_decision_id`.
* **Plangere admisa** (reversal): listarea revine la starea anterioara (`approved` / `pending`), iar copiile legate de ACEA decizie se
  reactiveaza; copiile blocate de alta decizie raman blocate.

## Ce NU acopera (inca)
* **Notificarile publice neautentificate** (`dsa_public_notices`) raman doar pentru `user` / `game`: plugin-urile se vad doar in aplicatie.
* **Ordinele autoritatilor** (Art. 9, `authority_orders`) nu au tinta `plugin`.
* Conturi de personal: rolul vine din `moderation_service.role_of` (citit din baza de date la fiecare cerere).
