"""Teste de regresie pentru defectele gasite la auditul sistemului de varsta (vezi raportul de audit).

Ruleaza pe codul REAL (age_policy / age_service / age_entitlement_service / parental_consent / parental_verification),
cu FakeDB in memorie - aceleasi fixture-uri ca test_age_verification_gaps.py.

  F1  `age_assurance.status == "pending"` nu expira niciodata => starea UI "verification_pending" ramane blocata permanent,
      iar ecranul age-status ascunde butonul de reincercare in aceasta stare.
  F2  un acord parental inlocuit (`superseded`) putea fi inca APROBAT printr-un callback valid de verificare parentala,
      suprascriind starea contului copilului cu un consimtamant vechi.
  F3  `SignedAttestationVerifier.parse_callback` ridica AttributeError (HTTP 500) pentru un corp JSON valid, semnat,
      dar care nu e obiect (ex. lista) - `SignedWebhookProvider` il respinge corect cu 400 `invalid_payload`.
"""
from __future__ import annotations

import json
import re
import unittest
from datetime import timedelta
from unittest import mock

from astran_sandbox import age_entitlement_service as ENT
from astran_sandbox import age_policy as AP
from astran_sandbox import age_service as AS
from astran_sandbox import attestation
from astran_sandbox import parental_consent as PC
from astran_sandbox.parental_verification import VerifierError
from astran_sandbox.test_age_system import (BASE, NOW, PROVIDER, SECRET, VERIFIER, Notifier, add_user, attest, fresh,
                                           new_db, run, setUpModule, tearDownModule, years_ago)  # noqa: F401


class F1_PendingAssuranceExpires(unittest.TestCase):
    def test_abandoned_pending_session_does_not_stay_pending_forever(self):
        async def go():
            db = await new_db()
            u = await add_user(db, "teen17", years_ago(17))
            out = await AS.start_assurance(db, u, PROVIDER, now=NOW)
            self.assertEqual(out["status"], AP.ASSURANCE_PENDING)
            u = await fresh(db, "teen17")
            # imediat dupa start: legitim "in asteptare"
            self.assertEqual(ENT.ui_status(u), "verification_pending")
            # dupa expirarea sesiunii (30 min + toleranta) nu mai poate fi finalizata => nu mai e "in asteptare"
            later = NOW + AS.ASSURANCE_SESSION_TTL + timedelta(minutes=5)
            with mock.patch.object(AP, "_now_dt", return_value=later):
                self.assertNotEqual(ENT.ui_status(u), "verification_pending")
                self.assertEqual(AP.evaluate_access(u).assurance_status, AP.ASSURANCE_NONE)
                # ...si utilizatorul poate relua verificarea (backend)
                again = await AS.start_assurance(db, u, PROVIDER, now=later)
                self.assertEqual(again["status"], AP.ASSURANCE_PENDING)
            # nu a primit acces: expirarea NU verifica pe nimeni
            self.assertFalse(AP.evaluate_access(u).consent_features_allowed)
            self.assertIsNone(AP.verified_threshold(u))
        run(go())

    def test_pending_without_timestamp_fails_closed_to_none(self):
        u = {"user_id": "x", "age_assurance": {"status": AP.ASSURANCE_PENDING}}
        self.assertEqual(AP.evaluate_access(u).assurance_status, AP.ASSURANCE_NONE)


class F2_SupersededConsentCannotBeApproved(unittest.TestCase):
    def test_old_request_session_cannot_approve_after_a_new_request(self):
        async def go():
            db = await new_db()
            teen = await add_user(db, "teen", years_ago(16), email="teen@example.com")
            n = Notifier()
            r1 = await PC.request_consent(db, teen, "mama@example.com", lang="ro", notifier=n, app_base_url=BASE, now=NOW)
            tok1 = n.last_token()
            acks = {k: True for k in PC.REQUIRED_ACKS}
            out1 = await PC.decide(db, tok1, "approve", acks, verifier=VERIFIER, now=NOW)
            vid1 = re.search(r"verification=([A-Za-z0-9_\-]+)", out1["verification"]["redirect_url"]).group(1)
            # copilul trimite o cerere NOUA (alt parinte) => prima devine `superseded`
            later = NOW + timedelta(minutes=5)
            r2 = await PC.request_consent(db, await fresh(db, "teen"), "tata@example.com", lang="ro", notifier=n,
                                          app_base_url=BASE, now=later)
            self.assertNotEqual(r1["consent_id"], r2["consent_id"])
            # callback VALID (semnat) pentru sesiunea cererii vechi
            body, sig = attest({"verification_id": vid1, "consent_id": r1["consent_id"], "parent_verified": True,
                                "nonce": "nonce-12345678"})
            with self.assertRaises((PC.ParentalError, VerifierError)):
                await PC.complete_verification(db, VERIFIER.parse_callback(body, sig), now=later)
            u = await fresh(db, "teen")
            self.assertNotEqual(u["parental"]["state"], AP.PARENTAL_APPROVED)
            self.assertEqual(u["parental"]["consent_id"], r2["consent_id"])
            self.assertFalse(AP.evaluate_access(u).consent_features_allowed)
        run(go())


class F3_ParentalCallbackNonObjectPayload(unittest.TestCase):
    def test_signed_json_list_is_rejected_with_400_not_500(self):
        for raw in (b"[]", b"[1,2]", b'"x"', b"null", b"42"):
            sig = attestation.sign(SECRET, raw)
            with self.assertRaises(VerifierError) as c:
                VERIFIER.parse_callback(raw, sig)
            self.assertEqual((c.exception.code, c.exception.status), ("invalid_payload", 400), raw)


if __name__ == "__main__":
    unittest.main()
