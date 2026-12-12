// frontend/src/studio/luauApi.ts
// Lista pentru autocomplete din Script Editor: cuvinte cheie Luau, biblioteca standard si API-ul Astran EXPUS de prelude
// (backend/astran_sandbox/prelude.luau). Modul PUR (date). Testul luauApi.test.mts compara lista cu prelude-ul, deci
// o functie noua adaugata in prelude fara intrare aici face testul sa pice (lista nu poate ramane in urma tacut).
export type ApiItem = {
  label: string;
  type: "keyword" | "function" | "class" | "variable" | "method" | "property" | "constant" | "namespace";
  detail?: string;
};

const kw = (label: string): ApiItem => ({ label, type: "keyword" });
const fn = (label: string, detail?: string): ApiItem => ({ label, type: "function", detail });
const prop = (label: string, detail?: string): ApiItem => ({ label, type: "property", detail });
const method = (label: string, detail?: string): ApiItem => ({ label, type: "method", detail });
const ns = (label: string, detail?: string): ApiItem => ({ label, type: "namespace", detail });

export const LUAU_KEYWORDS: ApiItem[] = [
  "and", "break", "continue", "do", "else", "elseif", "end", "false", "for", "function", "if", "in", "local", "nil", "not",
  "or", "repeat", "return", "then", "true", "until", "while",
].map(kw);

export const LUAU_GLOBALS: ApiItem[] = [
  ...LUAU_KEYWORDS,
  fn("print", "print(...)"), fn("warn", "warn(...)"), fn("error", "error(message, level?)"), fn("assert", "assert(v, message?)"),
  fn("pcall", "pcall(f, ...)"), fn("xpcall", "xpcall(f, handler, ...)"), fn("select", "select(n, ...)"),
  fn("type", "type(v)"), fn("typeof", "typeof(v)"), fn("tostring", "tostring(v)"), fn("tonumber", "tonumber(v, base?)"),
  fn("pairs", "pairs(t)"), fn("ipairs", "ipairs(t)"), fn("next", "next(t, k?)"),
  fn("setmetatable", "setmetatable(t, mt)"), fn("getmetatable", "getmetatable(t)"),
  fn("rawget", "rawget(t, k)"), fn("rawset", "rawset(t, k, v)"), fn("rawequal", "rawequal(a, b)"),
  fn("require", "require(\"path/to/module\")"), fn("unpack", "unpack(t, i?, j?)"),
  ns("math"), ns("string"), ns("table"), ns("coroutine"), ns("utf8"), ns("bit32"),
  // ---- API Astran (prelude.luau) ----
  { label: "workspace", type: "variable", detail: "Workspace" },
  { label: "game", type: "variable", detail: "DataModel" },
  ns("task", "task.wait / spawn / delay / defer / cancel"),
  { label: "Instance", type: "class", detail: "Instance.new(\"Part\")" },
  { label: "Vector3", type: "class", detail: "Vector3.new(x, y, z)" },
  { label: "Color3", type: "class", detail: "Color3.new / fromRGB / fromHex" },
  { label: "Material", type: "class", detail: "Material.new(name)" },
  { label: "Assets", type: "class", detail: "Assets.load(id)" },
];

// Membri ai spatiilor de nume (dupa "Nume.")
export const LUAU_MEMBERS: Record<string, ApiItem[]> = {
  Vector3: [fn("new", "Vector3.new(x, y, z)"), fn("Dot", "Vector3.Dot(a, b)"), fn("Lerp", "Vector3.Lerp(a, b, t)")],
  Color3: [fn("new", "Color3.new(r, g, b)  (0..1)"), fn("fromRGB", "Color3.fromRGB(r, g, b)  (0..255)"), fn("fromHex", "Color3.fromHex(\"#rrggbb\")")],
  Instance: [fn("new", "Instance.new(className)")],
  Material: [fn("new", "Material.new(name)")],
  Assets: [fn("load", "Assets.load(id)")],
  task: [fn("wait", "task.wait(seconds?)"), fn("spawn", "task.spawn(f, ...)"), fn("delay", "task.delay(seconds, f, ...)"), fn("defer", "task.defer(f, ...)"), fn("cancel", "task.cancel(thread)")],
  workspace: [
    prop("Gravity"), prop("JumpSpeed"), prop("MoveSpeed"), prop("AirDensity"), prop("Name"), prop("ClassName"),
    method("GetChildren", "workspace:GetChildren()"), method("FindFirstChild", "workspace:FindFirstChild(name)"),
  ],
  game: [method("GetService", "game:GetService(name)"), prop("Workspace")],
  math: ["abs", "acos", "asin", "atan", "atan2", "ceil", "clamp", "cos", "deg", "exp", "floor", "fmod", "log", "max", "min", "modf", "noise", "pow", "rad", "random", "randomseed", "round", "sign", "sin", "sqrt", "tan"].map(l => fn(l)).concat([{ label: "pi", type: "constant" }, { label: "huge", type: "constant" }]),
  string: ["byte", "char", "find", "format", "gmatch", "gsub", "len", "lower", "match", "rep", "reverse", "split", "sub", "upper"].map(l => fn(l)),
  table: ["clear", "clone", "concat", "create", "find", "freeze", "insert", "move", "pack", "remove", "sort", "unpack"].map(l => fn(l)),
  coroutine: ["close", "create", "isyieldable", "resume", "running", "status", "wrap", "yield"].map(l => fn(l)),
};

// Proprietati si metode ale unei piese (Instance.new("Part") / obiectele din scena). Receptor necunoscut => se ofera acestea.
export const INSTANCE_PROPS: ApiItem[] = [
  "Anchored", "CanCollide", "ClassName", "Color", "Material", "Name", "Parent", "Position", "Shape", "Size", "Velocity",
].map(l => prop(l));
export const INSTANCE_METHODS: ApiItem[] = [
  method("Clone", "part:Clone()"), method("Destroy", "part:Destroy()"), method("GetAttribute", "part:GetAttribute(name)"),
  method("GetAttributes", "part:GetAttributes()"), method("IsA", "part:IsA(className)"),
  method("GetChildren", "part:GetChildren()"), method("FindFirstChild", "part:FindFirstChild(name)"),
];
export const VECTOR_PROPS: ApiItem[] = [prop("X"), prop("Y"), prop("Z"), prop("Magnitude")];

export const LUAU_API = {
  globals: LUAU_GLOBALS,
  members: LUAU_MEMBERS,
  instance: [...INSTANCE_PROPS, ...INSTANCE_METHODS],
  instanceMethods: INSTANCE_METHODS,
};
