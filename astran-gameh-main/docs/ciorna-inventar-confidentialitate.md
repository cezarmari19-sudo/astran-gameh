# CIORNĂ: colecții noi nedeclarate în politica de confidențialitate

Neverificată juridic. Nu înlocuiește documentele publicate din `backend/legal/`.

| Colecție | Date personale | Păstrare în cod | De confirmat |
|---|---|---|---|
| `game_versions` | copii ale jocului (scenă, scripturi), legate de joc | ultimele 30 pe joc; șterse cu jocul | temei, ștergere la închiderea contului |
| `game_changes` | `user_id`, tip, rezumat, dată | limitat la un număr maxim pe joc; șterse cu jocul | temei, ștergere la închiderea contului |
| `user_plugins` | `owner_id`, codul și descrierea pluginului, date | nu am verificat o limită | durată, export, ștergere |
| `plugin_listings` | `owner_id`, nume autor, cod public, recenzie | nu am verificat o limită | durată, ce rămâne după ștergerea contului |
| `content_policy_strikes` | `user_id`, dată, nivel, categorii de încălcare | la ștergerea contului: pseudonimizate și păstrate 30 de zile (implementat) | temei, text în politică, durata cât contul e activ |

Alte nume raportate de test (`child_safety`, `casino_gambling_theme` etc.) par a fi constante de categorie
din `content_policy.py`, nu colecții: testul le prinde din cauza prefixului `C_`.
