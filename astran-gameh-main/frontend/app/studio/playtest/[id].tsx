// Playtest din Studio: aceeasi ecran de joc (app/play/[id].tsx), in modul test - ruleaza SNAPSHOT-ul editorului
// (scena si scripturile nesalvate, vezi src/play/playtest.ts), fara sesiune pe server, cu bara Stop/Pause/Restart si Output.
// Restart = remontare completa a ecranului de joc (stare, fizica si scripturi pornesc de la zero din acelasi snapshot).
import React, { useState } from "react";
import PlayScreen from "../../play/[id]";

export default function Playtest() {
  const [runKey, setRunKey] = useState(0);
  return <PlayScreen key={runKey} testMode onRestart={() => setRunKey(k => k + 1)} />;
}
