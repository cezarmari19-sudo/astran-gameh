"""Groups: sistem de grupuri (Owner/Admin/Member), similar conceptual cu Roblox Groups.

Se ataseaza din server.py, ca toate celelalte module optionale:
    api.include_router(make_group_router(get_current_user, db, _user_public))

Colectiile Mongo:
    groups
        {group_id, owner_id, name, description, logo_url, token, chat_mode,
         created_at, updated_at}
        - owner_id are index UNIC: fiecare cont poate detine MAXIM UN Group.
        - token (~35 caractere alfanumerice, generat random) e privat - doar owner-ul
          grupului il poate vedea/copia (vezi /groups/{id}/token). Jocurile se asociaza
          cu Group-ul DOAR prin acest token, niciodata prin group_id (public).

    group_members
        {group_id, user_id, role, status, muted, joined_at}
        - role: "owner" | "admin" | "member"
        - status: "active" | "banned" - persistent; un user banned nu poate reintra
          (vezi join_group), indiferent cate ori incearca.
        - "owner" primeste automat un rand aici cu role="owner" la crearea grupului.

    group_chat_messages
        {message_id, group_id, user_id, username, text, created_at}
        - Mesajele Group Chat-ului; cine POATE trimite e decis de chat_mode + rolul din
          group_members + muted (vezi can_speak). Simplu REST (poll), ca restul API-ului
          (nu exista websockets nicaieri in platforma).

AGE SCOPE (protectia Adult<->Minor, vezi group_age.py + contact_policy.py):
    groups.age_category ("under_18" | "adult_18") se fixeaza LA CREARE din categoria proprietarului (citita din DB) si
    nu se poate modifica prin nicio ruta. Membri: doar aceeasi categorie (GA.add_member = singura cale de adaugare).
    Chat: se livreaza doar intre aceeasi categorie. Grupurile mostenite fara categorie sunt INGHETATE (423) pana la
    rezolvarea cu group_age_migration.py. Varsta necunoscuta => refuz explicit.

Game <-> Group:
    Games tine un camp `group_id` (nullable), setat in server.py DOAR dupa ce tokenul
    privat a fost validat impotriva colectiei `groups` de aici - vezi server.py
    create_game/update_game. Acest modul nu stie nimic despre jocuri (fara dependinta
    circulara), doar expune colectia `groups` pe care server.py o interogheaza direct.
"""
from __future__ import annotations

import logging
import secrets
import string
import unicodedata
import uuid
from datetime import datetime, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from . import age_policy as _AP
from . import chat_moderation as CM
from . import contact_policy as CP
from . import group_age as GA
from . import money
from .chat_core import _INVISIBLE
from .chat_filter import filter_text, shared_store
from .media_validation import clean_image_ref
from .threat_escalation import ThreatLedger

log = logging.getLogger("astran.groups")

GROUP_CREATE_COST = 200
GROUP_NAME_MIN = 2
GROUP_NAME_MAX = 50
GROUP_DESC_MAX = 500
TOKEN_LEN = 35
TOKEN_CHARS = string.ascii_letters + string.digits
MAX_CHAT_TEXT = 500
CHAT_PAGE_SIZE = 100

ChatMode = Literal["owner_only", "owner_admins", "everyone"]
Role = Literal["owner", "admin", "member"]
MemberStatus = Literal["active", "banned"]


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def new_id(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:16]}"


async def _generate_token(db) -> str:
    """~35 caractere, litere+cifre, greu de ghicit, unic. Nu e niciodata ID-ul grupului."""
    for _ in range(25):
        token = "".join(secrets.choice(TOKEN_CHARS) for _ in range(TOKEN_LEN))
        if not await db.groups.find_one({"token": token}, {"_id": 0, "token": 1}):
            return token
    raise HTTPException(status_code=500, detail="Could not generate a unique group token")


# ---------- request bodies ----------

class CreateGroupBody(BaseModel):
    name: str = Field(min_length=GROUP_NAME_MIN, max_length=GROUP_NAME_MAX)
    description: str = Field(default="", max_length=GROUP_DESC_MAX)
    logo_url: Optional[str] = None


class UpdateGroupBody(BaseModel):
    model_config = {"extra": "forbid"}   # un camp necunoscut (ex. age_category) => 422, nu e ignorat in tacere
    name: Optional[str] = Field(default=None, min_length=GROUP_NAME_MIN, max_length=GROUP_NAME_MAX)
    description: Optional[str] = Field(default=None, max_length=GROUP_DESC_MAX)
    logo_url: Optional[str] = None
    chat_mode: Optional[ChatMode] = None


class ChatMessageBody(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_CHAT_TEXT)


# ---------- response shaping ----------

def _clean_logo(value):
    """Logo de grup: doar data URL imagine (limitat) sau https (aceeasi regula ca la thumbnail-urile de joc)."""
    try:
        return clean_image_ref(value, any_https=True)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


def _group_public(g: dict, member_count: int) -> dict:
    """Niciodata nu include 'token' aici - vezi /groups/{id}/token (doar owner)."""
    return {
        "group_id": g["group_id"],
        "owner_id": g["owner_id"],
        "name": g["name"],
        "description": g.get("description", ""),
        "logo_url": g.get("logo_url"),
        "chat_mode": g.get("chat_mode", "everyone"),
        "member_count": member_count,
        "age_restricted": GA.group_frozen(g),   # True = inghetat pentru revizuire de siguranta; categoria NU se expune
        "created_at": g["created_at"],
        "updated_at": g.get("updated_at", g["created_at"]),
    }


_LEGACY_STRING_CODES = frozenset({"banned", "already_member", "group_not_found"})


def _age_http(e: "GA.GroupAccessError") -> HTTPException:
    """Erorile vechi pastreaza detaliul-sir (compatibilitate clienti); cele de varsta au {code, message} stabil."""
    return HTTPException(status_code=e.status, detail=e.message if e.code in _LEGACY_STRING_CODES else e.detail())


def make_group_router(get_current_user, db, user_public) -> APIRouter:
    router = APIRouter(prefix="/groups", tags=["groups"])
    indexes_ready = False
    ledger = ThreatLedger(db)

    async def reject_threat(user_id: str, surface: str, text: str) -> None:
        """Refuza (422) un text cu amenintare reala: grup chat / nume / descriere. Aplicat PE SERVER, fara a stoca textul.
        Escaladarea (avertisment -> mute temporar -> revizuire umana) nu deblocheaza niciodata mesajul daca esueaza."""
        try:
            verdict = CM.check_outgoing(text)
        except CM.ModerationUnavailable:
            raise HTTPException(status_code=503, detail="Chat temporarily unavailable")
        if not verdict.blocked:
            return
        detail: dict = {"code": CM.THREAT_BLOCKED_CODE, "message": CM.THREAT_BLOCKED_MESSAGE}
        try:
            esc = await ledger.record(user_id, surface, verdict)
            detail["level"] = esc.level
            if esc.muted_until is not None:
                detail["muted_until"] = esc.muted_until.isoformat()
        except Exception:  # noqa: BLE001
            log.warning("group: escaladarea amenintarii a esuat", exc_info=True)
        raise HTTPException(status_code=422, detail=detail)

    async def ensure_indexes() -> None:
        nonlocal indexes_ready
        if indexes_ready:
            return
        try:
            await db.groups.create_index("group_id", unique=True)
            # Un singur Group per cont - impus la nivel de baza de date, nu doar in cod.
            await db.groups.create_index("owner_id", unique=True)
            await db.groups.create_index("token", unique=True)
            await db.group_members.create_index([("group_id", 1), ("user_id", 1)], unique=True)
            await db.group_members.create_index("user_id")
            await db.group_chat_messages.create_index([("group_id", 1), ("created_at", -1)])
            indexes_ready = True
        except Exception:  # noqa: BLE001
            log.warning("could not create group indexes", exc_info=True)

    async def get_group_or_404(group_id: str) -> dict:
        g = await db.groups.find_one({"group_id": group_id}, {"_id": 0})
        if not g:
            raise HTTPException(status_code=404, detail="Group not found")
        if g.get("moderation_state"):   # decizie de moderare: grup indisponibil (plangerea se face din Moderare)
            raise HTTPException(status_code=403, detail={"code": "group_moderated", "message": "This group is unavailable after a moderation decision"})
        return g

    async def get_membership(group_id: str, user_id: str) -> Optional[dict]:
        return await db.group_members.find_one({"group_id": group_id, "user_id": user_id}, {"_id": 0})

    async def require_membership(group_id: str, user_id: str) -> dict:
        m = await get_membership(group_id, user_id)
        if not m or m["status"] != "active":
            raise HTTPException(status_code=403, detail="Not a member of this Group")
        return m

    async def require_owner(group: dict, user_id: str) -> None:
        if group["owner_id"] != user_id:
            raise HTTPException(status_code=403, detail="Only the Group Owner can do this")

    async def member_count(group_id: str) -> int:
        return await db.group_members.count_documents({"group_id": group_id, "status": "active"})

    # ---------- create / read / update group ----------

    @router.post("")
    async def create_group(body: CreateGroupBody, current=Depends(get_current_user)):
        await ensure_indexes()
        await reject_threat(current["user_id"], "group_text", f"{body.name}\n{body.description}")
        if await db.groups.find_one({"owner_id": current["user_id"]}, {"_id": 0, "group_id": 1}):
            raise HTTPException(status_code=400, detail="You already own a Group (max one per account)")

        # Tot ce poate esua (generarea tokenului) se face INAINTE de debit: inainte, daca
        # _generate_token ridica 500 dupa debit, taxa de 200 Astrans era luata fara grup si fara refund.
        # CATEGORIA GRUPULUI = categoria proprietarului, din DB (nu din cerere). Fara categorie cunoscuta nu se creeaza
        # grup (nu presupunem adult/minor), si asta se decide INAINTE de orice debit.
        owner_cat = await GA.user_category(db, current["user_id"])
        if owner_cat is None:
            GA.audit("create_denied", user_id=current["user_id"], code=CP.CODE_AGE_UNKNOWN)
            raise _age_http(GA.GroupAccessError(403, CP.CODE_AGE_UNKNOWN))
        token = await _generate_token(db)
        gid = new_id("group_")
        now = now_utc()
        doc = {
            "group_id": gid,
            "owner_id": current["user_id"],
            "name": body.name,
            "description": body.description,
            "logo_url": _clean_logo(body.logo_url),
            "token": token,
            "chat_mode": "everyone",
            "age_category": owner_cat,      # persistent si imuabil: nicio ruta nu il modifica
            "created_at": now,
            "updated_at": now,
        }
        member_doc = {
            "group_id": gid, "user_id": current["user_id"], "role": "owner",
            "status": "active", "muted": False, "joined_at": now,
        }
        ledger_doc = {
            "tx_id": new_id("tx_"), "user_id": current["user_id"], "counterparty_id": "system",
            "type": "group_create", "amount": GROUP_CREATE_COST, "fee": 0, "net": -GROUP_CREATE_COST,
            "status": "completed", "timestamp": now, "reference": f"group:{body.name}",
        }

        # Jurnal -> debit -> grup -> membru + ledger (vezi money.py). Daca procesul pica dupa debit,
        # task-ul de recuperare insereaza grupul/membrul/ledger-ul lipsa; banii nu dispar.
        op_id = money.new_op_id("grp_")
        await money.begin(
            db, op_id=op_id, kind="group_create", payer_id=current["user_id"], amount=GROUP_CREATE_COST,
            inserts=[
                {"collection": "groups", "doc": doc},
                {"collection": "group_members", "doc": member_doc},
                {"collection": "astran_ledger", "doc": ledger_doc},
            ],
        )
        if await money.debit(db, current["user_id"], GROUP_CREATE_COST, op_id) == "insufficient":
            await money.rollback(db, op_id, "insufficient funds")
            raise HTTPException(status_code=402, detail=f"Insufficient Astrans balance (need {GROUP_CREATE_COST})")

        try:
            await db.groups.insert_one(dict(doc))
        except DuplicateKeyError:  # cursa pe indexul unic owner_id / token: refund complet
            await money.rollback(db, op_id, "group already exists")
            raise HTTPException(status_code=400, detail="You already own a Group (max one per account)")
        except Exception:  # noqa: BLE001
            log.exception("group insert failed after debit")
            await money.rollback(db, op_id, "group insert failed")
            raise HTTPException(status_code=500, detail="Could not create Group, try again")

        try:
            await money.settle(db, op_id)
        except Exception:  # noqa: BLE001 - grupul exista si banii sunt luati: recuperarea termina restul
            log.exception("group settle failed - left for money recovery (op %s)", op_id)
        return {"group": _group_public(doc, 1)}

    @router.get("/mine")
    async def my_groups(current=Depends(get_current_user)):
        """Grupul detinut (daca exista) + toate apartenentele curente (owned + joined)."""
        await ensure_indexes()
        owned = await db.groups.find_one({"owner_id": current["user_id"]}, {"_id": 0})
        memberships = await db.group_members.find(
            {"user_id": current["user_id"], "status": "active"}, {"_id": 0},
        ).to_list(200)
        group_ids = [m["group_id"] for m in memberships]
        groups_by_id = {}
        if group_ids:
            docs = await db.groups.find({"group_id": {"$in": group_ids}}, {"_id": 0}).to_list(200)
            groups_by_id = {d["group_id"]: d for d in docs}
        membership_out = [
            {
                "group_id": m["group_id"],
                "name": groups_by_id[m["group_id"]]["name"],
                "logo_url": groups_by_id[m["group_id"]].get("logo_url"),
                "role": m["role"],
            }
            for m in memberships if m["group_id"] in groups_by_id
        ]
        owned_out = None
        if owned:
            owned_out = _group_public(owned, await member_count(owned["group_id"]))
        return {"owned_group": owned_out, "memberships": membership_out}

    @router.get("/{group_id}")
    async def get_group(group_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        out = _group_public(g, await member_count(group_id))
        mine = await get_membership(group_id, current["user_id"])
        out["my_membership"] = mine
        return {"group": out}

    @router.patch("/{group_id}")
    async def update_group(group_id: str, body: UpdateGroupBody, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        provided = body.dict(exclude_unset=True)
        updates = {k: v for k, v in provided.items() if v is not None}
        await reject_threat(current["user_id"], "group_text", "\n".join(str(updates[k]) for k in ("name", "description") if k in updates))
        # logo_url: null / "" trimis explicit = STERGE logo-ul (inainte None era ignorat, deci nu se putea elimina)
        if "logo_url" in provided and not provided["logo_url"]:
            updates["logo_url"] = None
        if updates.get("logo_url"):
            updates["logo_url"] = _clean_logo(updates["logo_url"])
        if updates:
            updates["updated_at"] = now_utc()
            await db.groups.update_one({"group_id": group_id}, {"$set": updates})
        g2 = await get_group_or_404(group_id)
        return {"group": _group_public(g2, await member_count(group_id))}

    @router.get("/{group_id}/token")
    async def get_token(group_id: str, current=Depends(get_current_user)):
        """Doar OWNER-ul vede/copiaza tokenul privat (asociere joc <-> Group)."""
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        return {"token": g["token"]}

    @router.post("/{group_id}/token/regenerate")
    async def regenerate_token(group_id: str, current=Depends(get_current_user)):
        """Daca tokenul s-a scurs undeva, owner-ul poate genera unul nou (jocurile deja
        asociate raman asociate - asocierea foloseste group_id intern, nu tokenul)."""
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        token = await _generate_token(db)
        await db.groups.update_one({"group_id": group_id}, {"$set": {"token": token, "updated_at": now_utc()}})
        return {"token": token}

    # ---------- members ----------

    @router.get("/{group_id}/members")
    async def list_members(group_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        # Lista de membri nu se poate folosi ca sa descoperi conturi din cealalta categorie de varsta.
        if GA.group_frozen(g):
            await require_membership(group_id, current["user_id"])
        else:
            try:
                GA.check_group_access(g, await GA.user_tier(db, current["user_id"]),
                                      user_id=current["user_id"], event="members_denied")
            except GA.GroupAccessError as e:
                raise _age_http(e)
        rows = await db.group_members.find(
            {"group_id": group_id, "status": "active"}, {"_id": 0},
        ).sort("joined_at", 1).to_list(1000)
        user_ids = [r["user_id"] for r in rows]
        users = await db.users.find({"user_id": {"$in": user_ids}}, {"_id": 0, "password_hash": 0}).to_list(1000)
        users_by_id = {u["user_id"]: user_public(u) for u in users}
        # Spectatorul nu vede conturile cu care nu are voie sa comunice (18+ <-> sub 16, contact_policy). Treapta lui
        # si a membrilor vine din DB; necunoscuta (cont limitat) => ascuns pentru un adult, vizibil intre minori.
        viewer_tier = await GA.user_tier(db, current["user_id"])
        tiers = await GA.user_tiers(db, user_ids)
        out = []
        for r in rows:
            u = users_by_id.get(r["user_id"])
            if not u:
                continue
            if r["user_id"] != current["user_id"] and not CP.contact_allowed(viewer_tier, tiers.get(r["user_id"])):
                continue
            out.append({**u, "role": r["role"], "muted": r.get("muted", False), "joined_at": r["joined_at"]})
        return {"members": out}

    @router.post("/{group_id}/join")
    async def join_group(group_id: str, current=Depends(get_current_user)):
        # Categoria vine din DB (GA.add_member), niciodata din cerere. Aceeasi functie ruleaza si la REINTRARE
        # (status "left"), deci verificarea se executa din nou de fiecare data.
        try:
            await GA.add_member(db, group_id, current["user_id"])
        except GA.GroupAccessError as e:
            raise _age_http(e)
        return {"ok": True}

    @router.post("/{group_id}/leave")
    async def leave_group(group_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        if g["owner_id"] == current["user_id"]:
            raise HTTPException(status_code=400, detail="The Owner cannot leave their own Group")
        # Un membru BANAT nu are voie sa-si stearga singur randul de membership prin /leave -
        # asta ar sterge si interdictia (ban_member doar marcheaza status="banned", nu sterge
        # randul), lasandu-l liber sa intre din nou cu /join imediat dupa. Doar un membru activ
        # poate pleca de bunavoie; un ban se ridica exclusiv de un owner/admin (unban_member).
        existing = await get_membership(group_id, current["user_id"])
        if existing and existing["status"] == "banned":
            raise HTTPException(status_code=403, detail="You are banned from this Group")
        if existing and existing.get("muted"):
            # Un membru mutat nu isi poate sterge mute-ul parasind si re-intrand: pastram
            # randul (status "left") si il reactivam la join cu muted neschimbat.
            await db.group_members.update_one(
                {"group_id": group_id, "user_id": current["user_id"]}, {"$set": {"status": "left", "role": "member"}})
        else:
            await db.group_members.delete_one({"group_id": group_id, "user_id": current["user_id"]})
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/promote")
    async def promote_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        m = await get_membership(group_id, user_id)
        if not m or m["status"] != "active":
            raise HTTPException(status_code=404, detail="Member not found")
        if m["role"] == "owner":
            raise HTTPException(status_code=400, detail="Owner role cannot change")
        await db.group_members.update_one({"group_id": group_id, "user_id": user_id}, {"$set": {"role": "admin"}})
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/demote")
    async def demote_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        m = await get_membership(group_id, user_id)
        if not m or m["status"] != "active" or m["role"] != "admin":
            raise HTTPException(status_code=400, detail="User is not an Admin of this Group")
        await db.group_members.update_one({"group_id": group_id, "user_id": user_id}, {"$set": {"role": "member"}})
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/mute")
    async def mute_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        actor = await require_membership(group_id, current["user_id"])
        if actor["role"] not in ("owner", "admin"):
            raise HTTPException(status_code=403, detail="Only Owner or Admins can mute")
        target = await get_membership(group_id, user_id)
        if not target or target["status"] != "active":
            raise HTTPException(status_code=404, detail="Member not found")
        if target["role"] == "owner":
            raise HTTPException(status_code=403, detail="Cannot mute the Owner")
        # Adminii nu pot modifica permisiunile Owner-ului; un Admin NU poate muta alt Admin -
        # doar Owner-ul poate muta Admini (Adminii gestioneaza doar Membri).
        if actor["role"] == "admin" and target["role"] == "admin":
            raise HTTPException(status_code=403, detail="Admins cannot mute other Admins")
        await db.group_members.update_one({"group_id": group_id, "user_id": user_id}, {"$set": {"muted": True}})
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/unmute")
    async def unmute_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        actor = await require_membership(group_id, current["user_id"])
        if actor["role"] not in ("owner", "admin"):
            raise HTTPException(status_code=403, detail="Only Owner or Admins can unmute")
        target = await get_membership(group_id, user_id)
        if not target:
            raise HTTPException(status_code=404, detail="Member not found")
        if actor["role"] == "admin" and target["role"] in ("admin", "owner"):
            raise HTTPException(status_code=403, detail="Admins cannot unmute Admins or the Owner")
        await db.group_members.update_one({"group_id": group_id, "user_id": user_id}, {"$set": {"muted": False}})
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/ban")
    async def ban_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        """Doar OWNER-ul poate bloca permanent un membru (Adminii nu pot)."""
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        if user_id == current["user_id"]:
            raise HTTPException(status_code=400, detail="Owner cannot ban themselves")
        target = await get_membership(group_id, user_id)
        if not target or target["status"] != "active":
            raise HTTPException(status_code=404, detail="Member not found")
        await db.group_members.update_one(
            {"group_id": group_id, "user_id": user_id},
            {"$set": {"status": "banned", "role": "member", "muted": False, "banned_at": now_utc()}},
        )
        return {"ok": True}

    @router.post("/{group_id}/members/{user_id}/unban")
    async def unban_member(group_id: str, user_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        await require_owner(g, current["user_id"])
        target = await get_membership(group_id, user_id)
        if not target or target["status"] != "banned":
            raise HTTPException(status_code=404, detail="No banned record for this user")
        await db.group_members.delete_one({"group_id": group_id, "user_id": user_id})
        return {"ok": True}

    # ---------- group chat (persistent, permisiuni verificate mereu in backend) ----------

    async def can_speak(group: dict, membership: Optional[dict]) -> bool:
        if not membership or membership["status"] != "active":
            return False
        if membership.get("muted"):
            return False
        mode = group.get("chat_mode", "everyone")
        if mode == "everyone":
            return True
        if mode == "owner_admins":
            return membership["role"] in ("owner", "admin")
        return membership["role"] == "owner"  # owner_only

    async def _viewer_state(uid: str) -> dict:
        doc = await db.users.find_one({"user_id": uid}, {**_AP.ACCESS_PROJECTION, "chat_muted_until": 1}) or {}
        return {**doc, "age_category": _AP.effective_category(doc) if doc else None}

    async def _blocked_with(uid: str) -> set:
        """Utilizatorii blocati in ORICARE directie fata de `uid` (blocker sau blocat)."""
        rows = await db.blocks.find(
            {"$or": [{"blocker_id": uid}, {"blocked_id": uid}]}, {"_id": 0, "blocker_id": 1, "blocked_id": 1},
        ).to_list(5000)
        return {r["blocked_id"] if r["blocker_id"] == uid else r["blocker_id"] for r in rows}

    @router.get("/{group_id}/chat/messages")
    async def list_chat(group_id: str, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        await require_membership(group_id, current["user_id"])
        cursor = db.group_chat_messages.find({"group_id": group_id, "moderation_hidden": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).limit(CHAT_PAGE_SIZE)
        msgs = await cursor.to_list(CHAT_PAGE_SIZE)
        msgs.reverse()
        try:
            viewer_adult = (await _viewer_state(current["user_id"])).get("age_category") == "adult_18"
            viewer_tier = await GA.user_tier(db, current["user_id"])
            blocked = await _blocked_with(current["user_id"])
            compiled = await shared_store(db).get_compiled()
        except Exception:  # noqa: BLE001 - fail closed: nu livram mesaje nefiltrate daca nu putem filtra
            log.warning("group chat: filtrul/blocarile nu au putut fi citite", exc_info=True)
            raise HTTPException(status_code=503, detail="Chat temporarily unavailable")
        try:
            msgs = await GA.visible_messages(db, g, current["user_id"], msgs)   # DOAR aceeasi categorie de varsta
        except GA.GroupAccessError as e:
            raise _age_http(e)
        out = []
        for m in msgs:
            if m["user_id"] in blocked and m["user_id"] != current["user_id"]:
                continue
            raw = m.get("text", "")
            if not CM.safe_for_display(raw):
                continue     # defense-in-depth: o amenintare stocata inainte de detector nu se mai arata nimanui
            # Aceeasi regula ca in chat-ul din joc (chat_core.text_for): textul ORIGINAL il vad doar
            # adultii, si doar daca autorul e adult; in rest se livreaza varianta filtrata. Mesajele
            # vechi (fara sender_adult) se trateaza ca "autor necunoscut" -> filtrate pentru toti.
            if viewer_adult and m.get("sender_adult") is True:
                text = raw
            else:
                # 16+ <-> 16+ : fara mascarea injuraturilor (hate/self_harm/abuse raman); orice alt caz: toate regulile
                relaxed_ok = CM.is_free_speech_tier(m.get("sender_age_category")) and CM.is_free_speech_tier(viewer_tier)
                text = filter_text(raw, compiled, profanity=not relaxed_ok).text
            out.append({k: v for k, v in m.items() if k not in ("sender_adult", "sender_age_category")} | {"text": text})
        return {"messages": out}

    @router.post("/{group_id}/chat/messages")
    async def send_chat(group_id: str, body: ChatMessageBody, current=Depends(get_current_user)):
        g = await get_group_or_404(group_id)
        m = await get_membership(group_id, current["user_id"])
        if not await can_speak(g, m):
            raise HTTPException(status_code=403, detail="You are not allowed to speak in this Group right now")
        # Politica Adult<->Minor in chat: expeditorul trebuie sa aiba categoria grupului (din DB) INAINTE de a se salva
        # sau distribui ceva; varsta necunoscuta => refuz.
        try:
            sender_cat = await GA.sender_category_or_deny(db, g, current["user_id"])
        except GA.GroupAccessError as e:
            raise _age_http(e)
        try:
            state = await _viewer_state(current["user_id"])
            compiled = await shared_store(db).get_compiled()
        except Exception:  # noqa: BLE001
            log.warning("group chat: starea/regulile nu au putut fi citite", exc_info=True)
            raise HTTPException(status_code=503, detail="Chat temporarily unavailable")
        # mute global de chat (admin), la fel ca in chat-ul din joc
        until = state.get("chat_muted_until")
        if isinstance(until, datetime):
            until = until if until.tzinfo else until.replace(tzinfo=timezone.utc)
            if until > now_utc():
                raise HTTPException(status_code=403, detail="You are muted")
        text = unicodedata.normalize("NFC", body.text)
        text = _INVISIBLE.sub("", text).strip()  # caractere de control / zero-width / bidi
        if not text:
            raise HTTPException(status_code=400, detail="Message is empty")
        await reject_threat(current["user_id"], "group_chat", text)   # AMENINTARE reala => refuz, nimic stocat/livrat
        sender_adult = sender_cat == CP.ADULT  # DOAR din DB
        doc = {
            "message_id": new_id("gmsg_"), "group_id": group_id, "user_id": current["user_id"],
            "username": current["username"], "text": text, "sender_adult": sender_adult,
            "sender_age_category": sender_cat, "created_at": now_utc(),
        }
        await db.group_chat_messages.insert_one(doc)
        shown = text if sender_adult else filter_text(text, compiled, profanity=not CM.is_free_speech_tier(sender_cat)).text
        return {"message": {k: v for k, v in doc.items() if k not in ("_id", "sender_adult", "sender_age_category")} | {"text": shown}}

    return router