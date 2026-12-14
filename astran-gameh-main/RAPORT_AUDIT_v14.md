# Raport v14 (audit parțial, 14.12.2026)

## Găsit și reparat
1. Friends nu se actualiza cât timp tab-ul rămânea montat. Acum: la revenire + la 10 s (polling, nu WebSocket). `app/(tabs)/friends.tsx`
2. Căutarea de utilizatori: un răspuns vechi putea suprascrie unul nou. Același fișier.
3. Home („Jucate recent”) se încărca doar o dată. `app/(tabs)/index.tsx`
4. Profilul păstra avatarul vechi după editare. `app/(tabs)/profile.tsx`
5. Cu tastatura deschisă, prima atingere pe un buton doar închidea tastatura (liste fără `keyboardShouldPersistTaps`): ecranele de grupuri, friends și componentele Studio cu câmpuri text.
6. Login: spațiu la finalul emailului sau conturi vechi cu majuscule => „Invalid credentials”. `backend/server.py`
7. 5 teste TS nu porneau (aliasul `@/`). Nou: `scripts/run-tests.sh`, `scripts/ts-alias-loader.mjs`.

## Teste
- Trecute: 43/43 TS; 56 fișiere Python; compilare server.py; verificare de sintaxă TSX pe fișierele atinse.
- Eșuate (lipsește pytest): test_real_jail.py, test_sandbox_security.py.
- Verificare statică: apelurile api() din frontend au rută în backend (după verificarea manuală a potrivirilor ratate; metoda HTTP neverificată).

## Netestat
Fixurile 1-6 nu au teste dedicate și nu au fost rulate pe dispozitiv sau pe server pornit (lipsesc FastAPI, MongoDB, node_modules). Fără typecheck complet, build Android sau test cu doi jucători.

## Neimplementat / neauditat în această tură
Redesign tip Roblox, verificarea hainelor pe avatarul din Profil, DM, economie, Studio în UI, securitate, performanță pe telefoane slabe.

## Servicii externe necesare
MongoDB, opțional Redis, SMTP, procesator de plăți, Expo/EAS.
