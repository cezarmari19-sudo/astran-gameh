// frontend/src/studio/luauComplete.ts
// Logica autocomplete-ului, scrisa ca JavaScript simplu intr-un string: acelasi cod ruleaza in pagina CodeMirror
// (WebView, unde nu putem importa TypeScript) SI in teste (new Function), deci nu exista doua variante care sa se
// departeze una de alta. Functie pura: primeste textul din fata cursorului pe linia curenta.
//   luauComplete(before, explicit, docWords, API) -> { from, options } | null
//   `from` = pozitia (in `before`) de unde incepe cuvantul inlocuit.
export const LUAU_COMPLETE_JS = `
function luauComplete(before, explicit, docWords, API) {
  // in comentarii "-- ..." si in siruri de caractere nu completam
  var stripped = before.replace(/\\\\./g, "");
  if (/--/.test(stripped.replace(/"[^"]*"|'[^']*'/g, ""))) return null;
  var quotes = (stripped.match(/"/g) || []).length, single = (stripped.match(/'/g) || []).length;
  if (quotes % 2 === 1 || single % 2 === 1) return null;
  var dot = /([A-Za-z_][A-Za-z0-9_]*)([.:])([A-Za-z0-9_]*)$/.exec(before);
  if (dot) {
    var recv = dot[1], sep = dot[2], typed = dot[3];
    var list = sep === "." && API.members[recv] ? API.members[recv] : (sep === ":" ? API.instanceMethods : API.instance);
    return { from: before.length - typed.length, options: list.slice() };
  }
  var w = /[A-Za-z_][A-Za-z0-9_]*$/.exec(before);
  var typedWord = w ? w[0] : "";
  if (!explicit && typedWord.length < 2) return null;
  var seen = {}, out = [];
  function add(o) { if (!seen[o.label]) { seen[o.label] = 1; out.push(o); } }
  API.globals.forEach(add);
  for (var i = 0; i < docWords.length; i++) {
    if (docWords[i] !== typedWord) add({ label: docWords[i], type: "variable" });
  }
  return { from: before.length - typedWord.length, options: out };
}
`;
