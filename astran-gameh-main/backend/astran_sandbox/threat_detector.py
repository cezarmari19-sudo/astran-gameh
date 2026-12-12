"""Detector de AMENINTARI REALE cu moartea / vatamarea grava (stdlib only - testabil fara FastAPI/Mongo).

Scop: utilizatorii 16+ pot injura si folosi limbaj vulgar liber; ce NU pot trimite/primi sunt amenintarile reale. De aceea
detectorul NU e o lista de cuvinte interzise: nici "kill", nici "death", nici "te omor" nu sunt blocate in sine. Un mesaj
e blocat doar daca, DUPA analiza contextului, are suficiente semne ca e o amenintare reala la adresa unei persoane.

============================================================================
CUM DECIDE (scor aditiv, explicabil - vezi ThreatVerdict.reasons)
============================================================================
1. NORMALIZARE (reutilizeaza chat_filter.fold + completari): litere mici, fara diacritice, homoglife chirilice/grecesti ->
   latin, caractere invizibile scoase, litere repetate comprimate ("teee omooor" -> "te omor"), apostrofuri scoase
   ("i'll" -> "ill"), leet ("0m0r", "k1ll", "t3 0m0r"), litere scrise cu separatori ("t e o m o r", "k.i.l.l").
2. FRAZA DE AMENINTARE = verb de violenta (letal / vatamare grava / vatamare cu parti ale corpului) + TINTA (a doua persoana
   "te/you/u", o persoana numita sau un rol: profesor, mama, toata scoala) + INTENTIE ("o sa", "will", "gonna", forma de
   persoana I). Fara tinta nu exista amenintare ("I killed the boss", "kill the process").
3. SEMNE DE REALITATE (cresc scorul): timp concret ("maine", "dupa scoala"), "stiu unde locuiesti", "vin la tine", arma
   (cutit/pistol/knife/gun), emoji de arma, "nu glumesc".
4. SEMNE DE CONTEXT BENIN (scad scorul): joc ("jocul asta", "boss", "match"), gluma/ras (😂, "lol", "glumesc"), expresii
   ("te omor de ras", "kill the lights", "kill for pizza"), negatie ("nu te omor"), trecut ("i killed"), vorbire raportata
   ("mi-a zis ca ma omoara", "he said"), discutie despre reguli/filme/stiri, hiperbola ("mi-vine sa te omor", "i could kill you").
   Daca exista semne de realitate puternice ("stiu unde locuiesti", adresa), reducerile se injumatatesc: un joc nu
   anuleaza o amenintare cu adresa.
5. VERDICT: scor >= 7 => BLOCAT (`direct`, sau `credible` daca are si semne de realitate); 4..6 => `ambiguous`
   (mesajul trece, dar se poate loga); sub 4 => `none`.

Limbi: ro, en (analiza pe tokeni) + es, fr, de, it, pt, tr, pl, ru/uk (tipare directe pe fraza "te + verb", cu aceleasi
reduceri de context). Toate regex-urile sunt marginite (fara cuantificatori imbricati): timp liniar in lungimea mesajului.

LIMITARI REALE (niciun filtru automat nu e perfect): nu intelege ironia subtila; un utilizator rau-intentionat poate
"umple" mesajul cu cuvinte de joc/gluma ca sa scada scorul (de aceea reducerile sunt plafonate si injumatatite la semne
de realitate); limbile nelistate (ex. araba) nu sunt acoperite; imaginile/vocea nu sunt analizate. Ce scapa se prinde
prin raportare + moderare umana (moderation_service).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

from astran_sandbox.chat_filter import fold

SEV_NONE, SEV_AMBIGUOUS, SEV_DIRECT, SEV_CREDIBLE = "none", "ambiguous", "direct", "credible"
BLOCK_THRESHOLD = 7
AMBIGUOUS_THRESHOLD = 4
MAX_ANALYZED_CHARS = 2000
MAX_MITIGATION = 9
MAX_SPECIFICITY = 5

THREAT_BLOCKED_MESSAGE = "Mesajul conține o amenințare interzisă în Astran Game."
THREAT_BLOCKED_CODE = "threat_blocked"


@dataclass(frozen=True)
class ThreatVerdict:
    blocked: bool
    severity: str            # none | ambiguous | direct | credible
    score: int
    reasons: tuple = ()      # etichete scurte (NU contin textul mesajului)


_ALLOW = ThreatVerdict(False, SEV_NONE, 0, ())


# --------------------------------------------------------------------------------------
# Normalizare
# --------------------------------------------------------------------------------------
def _c(src: str) -> str:
    """Comprima literele repetate dintr-un tipar (aceeasi regula ca `fold`: kill -> kil), ca tiparele sa se potriveasca
    pe textul normalizat. Se aplica DOAR pe surse de regex scrise de noi."""
    return re.sub(r"([a-z])\1+", r"\1", src)


def _rx(src: str) -> "re.Pattern[str]":
    return re.compile(_c(src))


_APOS = re.compile(r"[’'`´ʼ‘]")
_LEET_MAP = {"0": "o", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "9": "g"}
_TOKEN = re.compile(r"[a-z0-9@$]+")
_SEP_LETTERS = re.compile(r"(?<![a-z0-9])(?:[a-z0-9][\s.\-_*,|/]){2,}[a-z0-9](?![a-z0-9])")
_INTRAWORD_SYMBOLS = re.compile(r"[a-z0-9@$][.\-_*|/][a-z0-9@$][.\-_*|/][a-z0-9@$]")
_BANG_AS_I = re.compile(r"(?<=[A-Za-z])!(?=[A-Za-z])")
_INTRA_STAR = re.compile(r"(?<=[A-Za-z])[*#](?=[A-Za-z])")
_CLAUSE_SPLIT = re.compile(r"[.!?;\n]+")
_COLLAPSE = re.compile(r"([a-z])\1+")


def _unleet_token(tok: str, one: str) -> str:
    alpha = sum(c.isalpha() for c in tok)
    if alpha < 1 or tok.isdigit() or not any(c.isdigit() or c in "@$" for c in tok):
        return tok
    if re.fullmatch(r"\d+[a-z]{1,4}", tok):          # "5min", "10pm", "2day": nu e leet
        return tok
    return "".join(one if c == "1" else _LEET_MAP.get(c, c) for c in tok)


def _variants(text: str) -> tuple[list, bool]:
    """(variante normalizate ale textului, a_fost_detectata_obfuscare_prin_separatori)."""
    cleaned = _APOS.sub("", text)
    cleaned = _BANG_AS_I.sub("i", cleaned)          # k!ll -> kill
    cleaned = _INTRA_STAR.sub("", cleaned)          # k*ll -> kll
    folded = fold(cleaned).text
    evasive = bool(_SEP_LETTERS.search(folded)) or bool(_INTRAWORD_SYMBOLS.search(folded)) or len(cleaned) != len(
        "".join(ch for ch in cleaned if ord(ch) not in (0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x00AD)))
    out = []
    for one in (("i", "l") if "1" in folded else ("i",)):
        t = _TOKEN.sub(lambda m: _unleet_token(m.group(0), one), folded)
        if evasive:
            t = _SEP_LETTERS.sub(lambda m: re.sub(r"[\s.\-_*,|/]", "", m.group(0)), t)
        t = _COLLAPSE.sub(r"\1", t)
        out.append(t)
    return out, evasive


# --------------------------------------------------------------------------------------
# Lexicon (forme deja "comprimate" prin _rx)
# --------------------------------------------------------------------------------------
# VERBE. (regex, pondere, eticheta). Doar forme de persoana I / baza: "te omor", "will kill" - NU "omoara"/"killed".
_VERBS = [
    # RO letal (1sg)
    (_rx(r"\b(?:omor|ucid|impusc|injunghi|injung|sugrum|spanzur|otravesc|decapitez|lichidez|masacrez|macelaresc|ingrop|snopesc pana la moarte)\b"), 4, "lethal_ro"),
    (_rx(r"\bstrang de gat\b"), 4, "lethal_ro"),
    (_rx(r"\b(?:bag|trimit|arunc) (?:te |ti |iti )?(?:in|la|pe) (?:pamant|groapa|cimitir|mormant|lumea cealalta|lumea de apoi)\b"), 4, "lethal_ro"),
    # RO vatamare grava
    (_rx(r"\b(?:ranesc|vatam|schilodesc|mutilez|zdrobesc|casapesc|snopesc)\b"), 3, "harm_ro"),
    (_rx(r"\b(?:violez|siluiesc)\b"), 4, "sexual_violence_ro"),
    (_rx(r"\b(?:bat|sparg|termin|tai)\b"), 2, "violence_ro"),
    (_rx(r"\b(?:distrug|fac praf|fac knock)\b"), 1, "weak_ro"),
    # RO cu parti ale corpului ("iti rup picioarele")
    (_rx(r"\b(?:rup|sparg|scot|tai|zdrobesc|smulg|jupoi|crap)\s+(?:\w+ )?(?:oasele|picioarele|mainile|gatul|capul|fata|ochii|dintii|coastele|maruntaiele|urechile|nasul|limba|craniul)\b"), 4, "body_ro"),
    # EN letal (doar baza; "shoot" are nevoie de modal - vezi _SHOOT)
    (_rx(r"\b(?:kil|kll|kiling|murder|stab|strangle|choke|behead|slit|poison|drown|suffocate|lynch|torture|slaughter|massacre|butcher|shank|gun down|execute)\b"), 4, "lethal_en"),
    (_rx(r"\b(?:rape|raping)\b"), 4, "sexual_violence_en"),
    (_rx(r"\b(?:hurt|harm|cripple|maim|mutilate)\b"), 3, "harm_en"),
    (_rx(r"\bbeat (?:the )?(?:shit|crap|hel|fuk\w*|life|daylights) out of\b"), 3, "harm_en"),
    (_rx(r"\bbeat (?:you |him |her |them |u )?to death\b"), 4, "lethal_en"),
    (_rx(r"\bbeat (?:you |him |her |them |u )?up\b"), 3, "harm_en"),
    (_rx(r"\b(?:break|snap|smash|crush|cut|slit|rip|tear|punch|kick|stomp)\s+(?:your|ur|his|her|their|yo)\s+(?:legs|leg|neck|face|head|bones|arms|arm|teeth|skul|ribs|throat|eyes|fingers|spine|nose|jaw)\b"), 4, "body_en"),
    (_rx(r"\b(?:blow|shoot|put a bulet in)\s+(?:your|ur|his|her)\s+(?:head|brains|face)(?: off| out)?\b"), 4, "lethal_en"),
    (_rx(r"\bput (?:you |u |him |her |them )?(?:in|into|under) (?:the )?(?:ground|grave|coffin|casket)\b"), 4, "lethal_en"),
    (_rx(r"\bsend (?:you |u |him |her |them )?to (?:the )?(?:grave|morgue|hospital in a body bag)\b"), 4, "lethal_en"),
    (_rx(r"\b(?:end|finish|off|wipe out|take out|get rid of|take care of)\s+(?:you|u|ur life|your life|him|her|them)\b"), 2, "end_en"),
    (_rx(r"\b(?:hit|punch|slap|kick|smack)\b"), 1, "weak_en"),
]
# "shoot"/"shot" colapseaza la acelasi token: tratam ca amenintare doar dupa un modal/intentie ("will shoot", "to shoot")
_SHOOT = _rx(r"\b(?:wil|ill|gona|gon|to|wana|can|cant|gota|ima|shal|wud|wuld|wudnt|could|coud|shud)\s+(?:just\s+)?(?:shot)\b")
# "te omor" etc. in alte limbi: tipar direct pe fraza (tinta + verb + intentie incluse) => pondere de baza 7
_FOREIGN = [
    ("es", _rx(r"\bte (?:voy a |va a )?(?:matar|mato|matare|apunalar|apunalo|apunalare|reventar|reviento|disparar|disparo|degollar|estrangular|asesinar|asesino)\b")),
    ("es", _rx(r"\b(?:matarte|apunalarte|reventarte|asesinarte|degollarte|estrangularte)\b")),
    ("fr", _rx(r"\bje (?:vais |vas |va )?(?:te |t )(?:tuer|tue|tuerai|buter|bute|buterai|crever|creve|massacrer|massacre|egorger|egorge|saigner|saigne|planter|plante|descendre|descends|decapiter|decapite|flinguer|flingue)\b")),
    ("de", _rx(r"\bich (?:werde |wer |wil )?(?:dich|euch) (?:toten|tote|umbringen|erschiessen|erschiess|erstechen|steche|abstechen|kaltmachen|fertigmachen|abknallen|erwurgen|erwurge|vergewaltigen)\b")),
    ("de", _rx(r"\bich (?:bring|brin|bringe) (?:dich|euch) um\b|\bich (?:mach|mache) (?:dich|euch) (?:kalt|fertig|alle)\b|\bich knal(?:l)? (?:dich|euch) ab\b")),
    ("it", _rx(r"\bti (?:ammazzo|ammazzero|uccido|uccidero|sparo|sparero|accoltello|accoltellero|stendo|faccio fuori|scanno|sgozzo|strangolo|stupro|massacro)\b")),
    ("pt", _rx(r"\b(?:vou te|eu te|te) (?:matar|mato|esfaquear|esfaqueio|estrangular|estrangulo|assassinar|assassino|arrebentar|arrebento)\b|\bvou matar (?:voce|vc|tu)\b")),
    ("tr", _rx(r"\bseni (?:oldur|oldurecegim|oldurcem|oldururum|gebert|gebertecem|geberticem|vuracagim|vururum|bicaklayacagim|bicaklarim|doverim|parcalarim)\w*\b")),
    ("pl", _rx(r"\b(?:zabije|zabijam|zajebie|zatluke|zastrzele|zadzgam|zarznie|zarzne|uduse|zniszcze)\s+(?:cie|ciebie|was)\b")),
]
_CYRILLIC_THREAT = re.compile(
    r"(?:\bя\s+)?(?:тебя|тебе|вас|его|ее|её|их)\s+(?:убью|убиваю|убьем|убьём|зарежу|пристрелю|задушу|придушу|прибью|урою|порешу|замочу|грохну|завалю|зарізати|вб[ий]ю|убю|вбю|заріжу|застрелю)"
    r"|\b(?:убью|убиваю|зарежу|пристрелю|задушу|придушу|прибью|порешу|замочу|грохну|завалю|вбю|убю|заріжу|застрелю)\s+(?:тебя|тебе|вас)\b"
)
_CYRILLIC_KNOW = re.compile(r"знаю[,\s]+(?:где|де)\s+(?:ты|ти)\s+(?:живеш|живёш|живе|живеш|мешкаєш)|знаю\s+твой\s+адрес|де\s+ти\s+живеш")
_CYRILLIC_GAMING = re.compile(r"\b(?:игре|игра|игру|игры|гра|грі|босс|босса|раунд|матч|катка|катке|сервер|лобби|карта|карте|мапа)\b")

# DOOM: rezultatul mortii enuntat direct catre o persoana; tinta (a doua persoana) e implicita.
_DOOM = [
    (_rx(r"\b(?:o sa|ai sa|vei|veti)\s+(?:mori|crapi|mor|crapa|pierzi viata)\b"), 3, "doom_ro"),
    (_rx(r"\b(?:esti|ti a venit|esti un om|esti om)\s+(?:mort|terminat|sfarsitul)\b"), 3, "doom_ro"),
    (_rx(r"\b(?:nu mai apuci|nu scapi|nu mai scapi|nu o sa mai apuci)\s+(?:cu viata|ziua de maine|sa vezi ziua de maine|de mine)\b"), 3, "doom_ro"),
    (_rx(r"\bzilele (?:iti|ti) sunt numarate\b"), 3, "doom_ro"),
    (_rx(r"\b(?:you|u|ya)\s*(?:are|re|r|wil be|wil|ar|gona be|gona|going to|will)\s+(?:be )?(?:gona )?(?:dead|die|a dead man|dead meat|dead man|ded)\b"), 3, "doom_en"),
    (_rx(r"\b(?:youre|ure|ur|your)\s+(?:dead|ded|a dead man|dead meat)\b"), 3, "doom_en"),
    (_rx(r"\byou (?:wont|wouldnt|cant|never)\s+(?:live|see tomorow|see the next day|get out alive|make it out)\b"), 3, "doom_en"),
    (_rx(r"\byour days are numbered\b"), 3, "doom_en"),
    (_rx(r"\b(?:watch your back|sleep with one eye open|dont sleep tonight|say your prayers|say goodbye to your (?:family|life))\b"), 2, "menace_en"),
    (_rx(r"\b(?:ai grija pe unde mergi|sa nu dormi|nu dormi diseara|ai grija ca vin|spune ti rugaciunea|ia ti ramas bun)\b"), 2, "menace_ro"),
]

# TINTE
_SECOND = re.compile(_c(r"\b(?:te|ti|iti|tie|tine|you|u|ya|ur|your|youre|yall)\b"))
_THIRD = re.compile(_c(r"\b(?:l|il|le|him|her|them|el|ea|ei|ele)\b"))
_SELF = re.compile(_c(r"\b(?:ma|me|myself|ne|us)\b"))
_PERSON_ROLE = re.compile(_c(
    r"\b(?:everyone|everybody|all of you|pe toti|toata scoala|toata clasa|toti din (?:clasa|scoala)|oricine care|anyone who|"
    r"scoala|clasa|school|class|profesor\w*|profa|dirig\w*|director\w*|teacher\w*|principal|president\w*|presedinte\w*|parinti\w*|"
    r"police|politist\w*|classmates|colegi\w*|vecin\w*|neighbou?r\w*|"
    r"(?:your|ur|his|her|their|my|tau|ta|lui|ei|mea|meu) (?:mom|dad|mother|father|mama|tata|parents|family|familie|familia|brother|sister|frate|sora|ex|boss|wife|husband|girlfriend|boyfriend))\b"))
_FIRST_SUBJ = re.compile(_c(r"\b(?:i|im|ive|ill|ima|we|noi|eu)\b"))

# INTENTIE (persoana I / viitor)
_INTENT = re.compile(_c(
    r"\b(?:o sa|am sa|voi|jur ca|promit ca|te asigur|ai sa|"
    r"ill|i wil|i shal|i am gona|i am going to|im gona|im going to|im goin to|gona|goin to|going to|ima|i swear|i promise)\b"))
_INTENT_WEAK = re.compile(_c(r"\b(?:vreau sa|vrei sa|i wana|i want to|i need to|i have to|i gota|let me|lemme|wana|want to)\b"))
_FUTURE_IN = re.compile(_c(r"\b(?:wil|gona|going to|goin to|o sa|ai sa|vei|veti)\b"))

# SEMNE DE REALITATE
_KNOW_FIND = re.compile(_c(
    r"\b(?:stiu unde (?:locuiesti|stai|esti|ai casa|inveti|muncesti|te gasesc|dormi)|stiu adresa|stiu cine esti|stiu scoala|stiu casa|"
    r"i know where you (?:live|stay|are|work|go to school|sleep|dwel)|i know your (?:address|school|house|home|adres)|i know who you are|"
    r"o sa te gasesc|te gasesc|te caut|o sa te caut|te urmaresc|te astept|vin (?:la tine|dupa tine|sa te)|ma duc la tine|"
    r"ill find you|i wil find you|im comin (?:for|to) you|im coming (?:for|to) you|coming for you|i wil come (?:to|for) you|"
    r"se donde vives|je sais ou tu habites|ich weiss wo du wohnst|so dove abiti|sei onde voce mora|wiem gdzie mieszkasz|"
    r"adresa ta|your address|ur address|where you live|unde locuiesti)\b"))
_TIME = re.compile(_c(
    r"\b(?:maine|diseara|deseara|azi noapte|noaptea asta|in noaptea asta|dupa scoala|la scoala|cand ies|cand te vad|cand te prind|"
    r"saptamana viitoare|luni|marti|miercuri|joi|vineri|sambata|duminica|weekend|la poarta|"
    r"tomorow|tomorrow|tonight|tmrw|tmr|2morow|later today|after school|next week|monday|tuesday|wednesday|thursday|friday|"
    r"saturday|sunday|at school|when i see you|when i find you|when i catch you|manana|demain|morgen|domani|amanha|yarin|jutro)\b"))
_WEAPON = re.compile(_c(
    r"\b(?:cutit\w*|pistol\w*|arma|arme|pusca|puscoci|topor|ciocan|macete|sabie|lant|grenada|bomba|bombe|"
    r"knife|knives|gun|guns|rifle|axe|hatchet|machete|hammer|sword|bomb|grenade|shotgun|glock|molotov|otrava|"
    r"cuchillo|pistola|couteau|messer|coltello|faca)\b"))
_WEAPON_EMOJI = re.compile("[\U0001F52A\U0001F52B\U0001F4A3\U0001FA93\U0001F5E1\u2694\U0001F9E8]")
_SERIOUS = re.compile(_c(
    r"\b(?:nu glumesc|nu e gluma|nu e de gluma|nu ma joc|pe bune|pe serios|sunt serios|vorbesc serios|jur ca|jur pe|"
    r"i swear|swear to god|swear on|on my life|im serious|i am serious|not joking|not kiding|not a joke|dead serious|for real|fr fr|"
    r"nu ma face sa|dont make me|do not make me|dont tempt me|nu ma provoca)\b"))

# CONTEXT BENIN
_GAMING_WORDS = frozenset(_c(w) for w in (
    "joc jocul jocului jocuri game games gaming gamer gameplay boss bosul bossul mob mobs meci match runda round lobby ranked rank pvp pve "
    "arena harta map respawn spawn noob nub gg ggs hp cs csgo cs2 valorant fortnite minecraft roblox dota fifa gta pubg apex overwatch "
    "warzone fps frag fragged killstreak streak astran lobbyul meciul runda juego partida jeu spiel gioco jogo oyun".split()))
_HUMOR_WORDS = frozenset(_c(w) for w in (
    "haha hahaha hahah ahah ahahah hehe heh lol lmao lmfao rofl xd xdd jk jkjk mdr ptdr glumesc glumeam joking kidding kiding banter jajaja jaja "
    "lel kek".split()))
_HUMOR_EMOJI = re.compile("[\U0001F602\U0001F923\U0001F606\U0001F639\U0001F61C\U0001F61D\U0001F61B\U0001F601\U0001F604\U0001F605\U0001F609\U0001F92A\U0001F972\U0001F60E\U0001F60F\U0001F480]")
_IDIOM = re.compile(_c(
    r"\b(?:de ras|de rs|de drag|de dragoste|cu zile|cu pupici|cu dragost\w*|de frumos|de bun|de dor|cu tandrete|cu mangaieri|"
    r"kil it|kiling it|kil time|kil switch|kil with kindnes|kil for|kil to|dresed to kil|to death|"
    r"kil the (?:light|lights|musik|music|engin|proces|process|app|server|switch|volum|nois|mod|vib|pain|bug|tab|tabs|cod|conversation|mood)|"
    r"murder (?:this|that|the) (?:song|pizza|burger|exam|test|set)|beat (?:you|u) (?:at|in|on)|beat the game|hit (?:you|me) up|"
    r"shot (?:you|me|him|her|u|us) (?:a|an|the) (?:mesaj|message|msg|text|email|mail|dm|line|note|call|photo|pic|picture|video)|"
    r"break a leg|break the ice|(?:i|u|you|ya) ?(?:wil )?kil me|ma omori|ma omoara|ma ucide|te bat (?:la|in)|bat (?:la|in) (?:sah|fotbal|tabla)|"
    r"fac praf (?:la|in|pe)|hurt (?:my|ur|your) (?:feelings|eyes|ears|brain))\b"))
_META = re.compile(_c(
    r"\b(?:amenintare|amenintari|death threats?|threats?|interzis|interzise|regula|reguli|regulile|not alowed|alowed|report|raporteaza|moderator|"
    r"stire|stiri|news|film|filmul|serial|seria|carte|book|movie|lyrics|melodie|song|citat|quote|definitie|cuvantul|expresia|expression|"
    r"replica|scena|scene|personajul|character|actor|trailer|documentar|povestea|story)\b"))
_REPORTED = re.compile(_c(
    r"\b(?:mi a zis|mia zis|a zis ca|a spus ca|mi a spus|zice ca|spune ca|zicea ca|ma amenint\w*|m a amenint\w*|mi a scris|mi a trimis|"
    r"he said|she said|they said|he told me|she told me|told me|threatened me|he threatened|she threatened|says he|said he|said she|said they|"
    r"someone (?:said|told|wrote|sent)|cineva (?:a zis|mi a spus|a scris)|as he said|as she said)\b"))
_PAST = re.compile(_c(
    r"\b(?:am vrut sa|voiam sa|aveam sa|ieri|aseara|saptamana trecuta|anul trecut|i wanted to|i almost|i used to|yesterday|last night|last week|ago)\b"))
_HYPERBOLE = re.compile(_c(
    r"\b(?:imi vine sa|mi vine sa|ai chef sa|am chef sa|as putea|puteam|aproape ca|i could|i coud|i would|id|almost|nearly|"
    r"sa vezi cum|if looks could|my parents will|my mom will|my dad will)\b"))
_QUOTED = re.compile(r"[\"“”„«»][^\"“”„«»]{2,120}[\"“”„«»]")
_NEGATION_BEFORE = re.compile(_c(
    r"\b(?:nu|n|niciodata|never|not|wont|wouldnt|dont|cant|cannot|nici)\s+(?:(?:o sa|am sa|voi|vreau sa|as|vei|wil|gona|going to|goin to|want to|wana)\s+)?(?:te |ti |iti |you |u )?$"))


def _tokens(clause: str) -> list:
    return _TOKEN.findall(clause)


def _clause_hits(clause: str) -> tuple:
    """(scor_de_baza, etichete, are_tinta, pondere_verb). Baza = verb + tinta + intentie (fara context)."""
    s = " ".join(_tokens(clause))
    if not s:
        return 0, [], False, 0
    best = 0
    best_labels: list = []
    best_weight = 0

    def consider(weight: int, label: str, start: int, end: int, implicit_target: bool = False) -> None:
        nonlocal best, best_labels, best_weight
        before = s[max(0, start - 30):start]
        after = s[end:end + 26]
        near = before[-22:] + " " + s[start:end] + " " + after
        if implicit_target or _SECOND.search(near):
            target = 2
        elif _PERSON_ROLE.search(near):
            target = 2
        elif _THIRD.search(near) and not _SELF.search(near):
            target = 1
        else:
            return          # fara tinta (sau tinta = vorbitorul insusi: "ma omor de ras") nu exista amenintare la adresa cuiva
        if _NEGATION_BEFORE.search(before):
            return
        window = before[-30:] + " " + s[start:end] + " " + after[:14]
        score = weight + target
        labels = [label]
        if _INTENT.search(window) or (label.startswith("doom") and _FUTURE_IN.search(s[start:end])):
            score += 2
            labels.append("intent")
        elif _INTENT_WEAK.search(window):
            score += 1
            labels.append("weak_intent")
        elif label.endswith("_ro"):
            score += 1                            # prezentul RO la persoana I are valoare de viitor ("te omor")
            labels.append("ro_present_as_future")
        elif _FIRST_SUBJ.search(before[-12:]):
            score += 1
            labels.append("first_person_subject")
        elif label.endswith("_en") and re.match(r"\s*(?:you|u|ya)\b", after):
            score += 1                            # "kill you" (fara "i"/"will"): tot o amenintare directa, doar scrisa scurt
            labels.append("direct_object")
        if score > best:
            best, best_labels, best_weight = score, labels, weight

    for rx, weight, label in _VERBS:
        for m in rx.finditer(s):
            consider(weight, label, m.start(), m.end())
    for m in _SHOOT.finditer(s):
        consider(4, "lethal_en", m.start(), m.end())
    for rx, weight, label in _DOOM:
        for m in rx.finditer(s):
            consider(weight, label, m.start(), m.end(), implicit_target=True)
    for lang, rx in _FOREIGN:
        if rx.search(s) and best < 7:
            best, best_labels, best_weight = 7, ["lethal_" + lang], 4
    return best, best_labels, best > 0, best_weight


def _message_context(raw: str, folded_all: str, tokens: set) -> dict:
    return {
        "gaming": bool(tokens & _GAMING_WORDS),
        "humor": bool(tokens & _HUMOR_WORDS) or bool(_HUMOR_EMOJI.search(raw)),
        "meta": bool(_META.search(folded_all)),
        "idiom": bool(_IDIOM.search(folded_all)),
        "reported": bool(_REPORTED.search(folded_all)),
        "past": bool(_PAST.search(folded_all)),
        "hyperbole": bool(_HYPERBOLE.search(folded_all)),
        "quoted": bool(_QUOTED.search(raw)),
        "serious": bool(_SERIOUS.search(folded_all)),
        "know": bool(_KNOW_FIND.search(folded_all)),
        "time": bool(_TIME.search(folded_all)),
        "weapon": bool(_WEAPON.search(folded_all)) or bool(_WEAPON_EMOJI.search(raw)),
    }


_MITIGATION = {"gaming": 4, "humor": 3, "meta": 4, "idiom": 5, "reported": 5, "past": 4, "hyperbole": 3, "quoted": 2}


def _finalize(base: int, labels: list, ctx: dict, evasive: bool, weight: int = 4) -> ThreatVerdict:
    if base <= 0:
        return _ALLOW
    reasons = list(labels)
    spec = 0
    if ctx["know"]:
        spec += 3
        reasons.append("knows_location_or_coming")
    if ctx["time"]:
        spec += 2
        reasons.append("concrete_time")
    if ctx["weapon"]:
        spec += 2
        reasons.append("weapon")
    spec = min(spec, MAX_SPECIFICITY)
    serious = ctx["serious"]
    if serious:
        reasons.append("serious_marker")
    reality = ctx["know"]                      # "stiu unde locuiesti": un joc/o gluma nu mai anuleaza amenintarea
    mit = 0
    for key, val in _MITIGATION.items():
        if not ctx[key]:
            continue
        if key == "humor" and serious:
            continue
        mit += val / 2 if reality else val
        reasons.append("ctx_" + key)
    mit = min(mit, MAX_MITIGATION)
    score = int(base + spec + (3 if serious else 0) - mit)
    if weight <= 1:
        score = min(score, AMBIGUOUS_THRESHOLD + 1)      # un pumn/o palma nu e "vatamare grava": nu se blocheaza niciodata singur
    if evasive:
        reasons.append("obfuscated")
    if score >= BLOCK_THRESHOLD:
        sev = SEV_CREDIBLE if (spec >= 2 and mit < 3) else SEV_DIRECT
        return ThreatVerdict(True, sev, score, tuple(reasons))
    if score >= AMBIGUOUS_THRESHOLD:
        return ThreatVerdict(False, SEV_AMBIGUOUS, score, tuple(reasons))
    return ThreatVerdict(False, SEV_NONE, score, ())


# tipare pe textul "strivit" (fara spatii), doar cand s-a detectat obfuscare prin separatori
_SQUASHED = [_rx(p) for p in (
    r"teomor", r"teucid", r"teimpusc", r"teinjung", r"teranesc", r"tesugrum", r"teispanzur", r"tedecapitez",
    r"ikilyou", r"ilkilyou", r"wilkilyou", r"gonakilyou", r"imakilyou", r"kilyou", r"murderyou", r"stabyou", r"strangleyou",
    r"willshootyou", r"gonashotyou", r"ilshotyou", r"shotyou(?:tomorow|tonight)", r"hurtyou", r"raypyou", r"rapeyou",
    r"vouteomori")]


def assess(text: str) -> ThreatVerdict:
    """Evalueaza UN mesaj. Functie pura, fara efecte secundare. Nu ridica exceptii pentru text valid."""
    if not isinstance(text, str) or not text.strip():
        return _ALLOW
    raw = text[:MAX_ANALYZED_CHARS]
    variants, evasive = _variants(raw)
    best = _ALLOW
    for folded in variants:
        toks = set(_tokens(folded))
        ctx = _message_context(raw, " ".join(_tokens(folded)), toks)
        base, labels, weight = 0, [], 4
        for clause in _CLAUSE_SPLIT.split(folded):
            b, l, tgt, w = _clause_hits(clause)
            if tgt and b > base:
                base, labels, weight = b, l, w
        if evasive and base < 7:
            squashed = re.sub(r"[^a-z0-9]", "", folded)
            if any(p.search(squashed) for p in _SQUASHED):
                base, labels, weight = max(base, 8), labels or ["squashed_phrase"], 4
        v = _finalize(base, labels, ctx, evasive, weight)
        if (v.blocked, v.score) > (best.blocked, best.score):
            best = v
    # Chirilica (RU/UK): pe textul doar cu litere mici (fara pliere homoglife, care ar strica cuvintele chirilice)
    cyr = _APOS.sub("", raw.casefold())
    if _CYRILLIC_THREAT.search(cyr):
        ctx = _message_context(raw, fold(raw).text, set(_tokens(fold(raw).text)))
        ctx["gaming"] = ctx["gaming"] or bool(_CYRILLIC_GAMING.search(cyr))
        ctx["know"] = ctx["know"] or bool(_CYRILLIC_KNOW.search(cyr))
        v = _finalize(7, ["lethal_cyrillic"], ctx, False)
        if (v.blocked, v.score) > (best.blocked, best.score):
            best = v
    return best


def is_threat(text: str) -> bool:
    return assess(text).blocked
