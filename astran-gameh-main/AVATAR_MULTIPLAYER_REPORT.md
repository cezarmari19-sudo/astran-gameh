# Raport: avatare multiplayer (v11)

## Cauze
- Capsule: protocolul trimitea doar poziție/rotație/anim; Play desena explicit o capsulă.
- Membre: cei la distanță nu aveau rig; `anim` era eliminat între categorii de vârstă diferite; local exista doar balansul de mers.
- Umbre: renderer-ul nu avea shadowMap și nicio lumină/mesh nu arunca sau primea umbre.
- Haine din Clothes Shop: Play citea doar `body`; `equipped` era ignorat. Nu exista nici UI de echipare.
- Personaj custom: suprascrierea e comportament intenționat (Mod B) și a rămas; acum se aplică și celorlalți jucători.

## Implementat
- Aspect citit din DB de server (join, roster, la salvare), cu reverificarea deținerii.
- Avatare reale, fără capsule; aceeași funcție pentru local și remote.
- idle / walk / run / jump / fall / land, cu tranziții netede.
- Umbre PCF (512 pe calitate low, 1024 altfel).
- Echipare/dezechipare itemi 3D în tab-ul Avatar.

## Fișiere
backend/realtime.py, backend/server.py, backend/astran_sandbox/avatar_routes.py,
frontend/app/play/[id].tsx, frontend/app/(tabs)/avatar.tsx, frontend/src/avatar/avatarTypes.ts,
frontend/src/avatar/appearance.ts (nou), frontend/src/play/useRealtime.ts

## Teste
- PASS: două conexiuni simulate (push de aspect, filtrare `anim`), cu FastAPI înlocuit de stub.
- PASS: 25 teste din frontend/src/play.
- PASS: compilare Python; nicio eroare de sintaxă TS (fără verificare de tipuri, lipsesc node_modules).
- NETESTAT: doi clienți reali, reconectare, randarea 3D, animații, umbre, itemi, personaj custom, Android, testele backend cu pytest.

## Limitări rămase
- Tricourile/pantalonii din Shop bazați pe textură NU se randează încă.
- Nu există în frontend magazin de haine (cumpărare) și nici editor de itemi; există doar API-ul.
- Poziția itemilor 3D presupune coordonate relative la centrul capului/trunchiului; de verificat vizual.
- Preview-ul din tab-ul Avatar nu arată itemii din Shop.
- Cu Redis și mai multe procese, cine intră mai târziu vede avatarul implicit pentru jucătorii de pe alt proces până la o nouă salvare.

## Actualizare: haine pe textură (după v11)
- Cauză: `public_appearance` trimitea doar itemii cu geometrie, clientul nu avea mapare UV, iar tab-ul Avatar filtra tricourile/pantalonii din lista de echipare.
- Implementat: `frontend/src/avatar/clothing.ts` (template 585x559, local + remote + preview), endpoint `GET /avatar/texture/{item_id}`, textură descărcată o dată per client, echipare din tab-ul Avatar.
- Modificate: avatar_routes.py, appearance.ts, app/(tabs)/avatar.tsx. Nou: clothing.ts.
- PASS: test cu DB simulat (doar haina deținută e trimisă), compilare Python, sintaxă TS.
- NETESTAT: încărcarea texturii în expo-gl pe telefon, alinierea UV, doi clienți reali, umbre, animații, personaj custom.
- Rămase: cumpărarea/crearea de haine din aplicație (există doar API), itemii 3D în preview, roster cu Redis multi-proces.
