"""Re-autentificare cu parola contului pentru plati/transferuri ale minorilor VERIFICATI (Community 16+).

Regula (decisa pe SERVER, la fiecare cerere): un cont 18+ verificat NU trebuie sa reintroduca parola; un minor 16-17
verificat trebuie sa trimita `account_password` la transferuri, cumparari in Shop/haine si cumparari cu bani reali
(`age_entitlement_service.Decision.needs_password`). Clientul nu poate sari peste pas: fara parola corecta, serverul refuza
inainte de orice miscare de sold.

  * cont fara parola (ex. Google): nu exista ce verifica => refuz `account_password_required` / `no_account_password`
    (utilizatorul isi seteaza o parola si apoi poate plati); NU se trece peste verificare;
  * limitare de incercari (20 / 15 min / utilizator) ca sa nu poata fi ghicita parola prin acest endpoint;
  * 403 (nu 401) la parola gresita: 401 ar putea deconecta clientul.
`set_verifier` e apelat o singura data de server.py (verify_pw_async); modulul nu importa server.py (fara import circular).
"""
from __future__ import annotations

from typing import Awaitable, Callable, Optional

try:
    from fastapi import HTTPException
except ImportError:          # medii de test fara FastAPI: aceeasi forma (status_code, detail, headers)
    class HTTPException(Exception):  # type: ignore[no-redef]
        def __init__(self, status_code: int, detail=None, headers=None):
            super().__init__(status_code, detail)
            self.status_code, self.detail, self.headers = status_code, detail, headers

from . import age_entitlement_service as ENT
from .ratelimit import SlidingWindowLimiter

_verifier: Optional[Callable[[str, str], Awaitable[bool]]] = None
_limiter = SlidingWindowLimiter(20, 900)


def set_verifier(fn: Optional[Callable[[str, str], Awaitable[bool]]]) -> None:
    global _verifier
    _verifier = fn


def reset_limiter() -> None:
    _limiter._events.clear()


async def require(user: Optional[dict], feature: str, account_password: Optional[str]) -> None:
    """Refuza (HTTPException 403) daca functia nu e permisa contului SAU daca e permisa doar cu parola si aceasta lipseste/e gresita."""
    d = ENT.evaluate(user, feature)
    if not d.allowed:
        raise HTTPException(status_code=403, detail=d.detail())
    if not d.needs_password:
        return
    if not isinstance(user, dict) or not user.get("password_hash"):
        raise HTTPException(status_code=403, detail={"code": "account_password_not_set", "reason": "no_account_password", "feature": feature})
    if not account_password:
        raise HTTPException(status_code=403, detail={"code": "account_password_required", "reason": "password_missing", "feature": feature})
    if _verifier is None:                      # fail-closed: fara verificator nu acordam nimic
        raise HTTPException(status_code=503, detail={"code": "account_password_unavailable"})
    wait = _limiter.hit(str(user.get("user_id")))
    if wait is not None:
        raise HTTPException(status_code=429, detail={"code": "too_many_attempts", "retry_after": wait}, headers={"Retry-After": str(wait)})
    if not await _verifier(account_password, user["password_hash"]):
        raise HTTPException(status_code=403, detail={"code": "account_password_incorrect", "feature": feature})
