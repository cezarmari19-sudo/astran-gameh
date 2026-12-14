// Catalogul avatarului (date pure, fără three.js). Un item nou = o intrare aici; nu se modifică motorul sau backend-ul.
// Piesă: [ancoră, lățime, înălțime, adâncime, x, y, z, culoare?] ca fracțiuni din mărimea ancorei (head/torso).
export type Piece = [("head" | "torso"), number, number, number, number, number, number, string?];
export type Item = { id: string; label: string; parts?: Piece[]; sleeve?: number; leg?: number; boot?: number };
export type Category = { key: string; label: string; tab: "Corp" | "Haine" | "Accesorii" | "Față"; color?: string; items: Item[] };

const none: Item = { id: "none", label: "Fără" };
const it = (id: string, label: string, parts: Piece[] = [], extra: Partial<Item> = {}): Item => ({ id, label, parts, ...extra });
const eyes = (w: number, h: number): Piece[] => [["head", w, h, .04, -.2, .08, .51, "#14161a"], ["head", w, h, .04, .2, .08, .51, "#14161a"]];
const DARK = "#14161a";

export const CATEGORIES: Category[] = [
  { key: "head_shape", label: "Forma capului", tab: "Corp", items: [it("classic", "Clasic"), it("block", "Cub"), it("round", "Rotund")] },
  { key: "shirt", label: "Tricou", tab: "Haine", color: "shirt_color", items: [
    it("tee", "Tricou", [], { sleeve: .4 }), it("long", "Mânecă lungă", [], { sleeve: .85 }),
    it("stripe", "Cu dungă", [["torso", 1.02, .14, 1.04, 0, .08, 0, "#ccff00"]], { sleeve: .4 }),
    it("astran", "Logo Astran", [["torso", .3, .3, .04, 0, .1, .51, "#ccff00"]], { sleeve: .4 }),
    it("varsity", "Sport", [["torso", 1.02, .08, 1.04, 0, .28, 0, "#eeeeee"], ["torso", 1.02, .08, 1.04, 0, .14, 0, "#eeeeee"]], { sleeve: .85 })] },
  { key: "pants", label: "Pantaloni", tab: "Haine", color: "pants_color", items: [
    it("jeans", "Lungi", [], { leg: 1 }), it("shorts", "Scurți", [], { leg: .45 }),
    it("belt", "Cu curea", [["torso", 1.03, .1, 1.05, 0, -.46, 0, DARK]], { leg: 1 }),
    it("cargo", "Cargo", [["torso", .24, .18, .5, -.46, -.66, 0], ["torso", .24, .18, .5, .46, -.66, 0]], { leg: 1 })] },
  { key: "jacket", label: "Geacă", tab: "Haine", color: "jacket_color", items: [none,
    it("bomber", "Bomber", [["torso", .34, 1.03, 1.12, -.35, 0, 0], ["torso", .34, 1.03, 1.12, .35, 0, 0], ["torso", 1.05, 1.03, .14, 0, 0, -.52]], { sleeve: .85 }),
    it("hoodie", "Hanorac", [["torso", 1.06, 1.02, 1.12, 0, 0, 0], ["torso", .7, .32, .45, 0, .5, -.6]], { sleeve: .85 }),
    it("vest", "Vestă", [["torso", .36, 1.03, 1.14, -.34, 0, 0], ["torso", .36, 1.03, 1.14, .34, 0, 0], ["torso", 1.04, 1.03, .14, 0, 0, -.52]], { sleeve: .4 })] },
  { key: "shoes", label: "Încălțăminte", tab: "Haine", color: "shoes_color", items: [none, it("sneakers", "Sneakers", [], { boot: .12 }), it("boots", "Ghete", [], { boot: .3 })] },
  { key: "hair", label: "Păr", tab: "Accesorii", color: "hair_color", items: [none,
    it("short", "Scurt", [["head", 1.08, .22, 1.08, 0, .46, 0], ["head", 1.08, .6, .18, 0, .15, -.5]]),
    it("long", "Lung", [["head", 1.1, .22, 1.1, 0, .46, 0], ["head", 1.1, 1.25, .2, 0, -.15, -.52]]),
    it("mohawk", "Creastă", [["head", .2, .35, 1.05, 0, .62, 0]]),
    it("ponytail", "Coadă", [["head", 1.08, .22, 1.08, 0, .46, 0], ["head", 1.08, .6, .18, 0, .15, -.5], ["head", .3, .75, .25, 0, -.05, -.7]])] },
  { key: "hat", label: "Pălărie", tab: "Accesorii", color: "hat_color", items: [none,
    it("cap", "Șapcă", [["head", 1.14, .24, 1.14, 0, .55, 0], ["head", .8, .07, .5, 0, .46, .72]]),
    it("top", "Joben", [["head", 1.45, .08, 1.45, 0, .52, 0], ["head", .9, .7, .9, 0, .88, 0]]),
    it("crown", "Coroană", [["head", 1, .16, 1, 0, .58, 0, "#f5c542"], ["head", .18, .25, .18, -.36, .74, .36, "#f5c542"], ["head", .18, .25, .18, .36, .74, .36, "#f5c542"]]),
    it("beanie", "Fes", [["head", 1.12, .34, 1.12, 0, .5, 0], ["head", .22, .2, .22, 0, .75, 0, "#eeeeee"]]),
    it("phones", "Căști", [["head", 1.2, .08, .18, 0, .57, 0], ["head", .16, .4, .4, -.58, .02, 0], ["head", .16, .4, .4, .58, .02, 0]])] },
  { key: "glasses", label: "Ochelari", tab: "Accesorii", items: [none,
    it("shades", "De soare", [["head", .34, .18, .06, -.2, .08, .55, DARK], ["head", .34, .18, .06, .2, .08, .55, DARK], ["head", 1.06, .04, .04, 0, .14, .54, DARK]]),
    it("visor", "Vizor neon", [["head", 1.06, .18, .1, 0, .08, .54, "#ccff00"]]),
    it("square", "De vedere", [["head", .32, .03, .05, -.2, .18, .54, DARK], ["head", .32, .03, .05, .2, .18, .54, DARK], ["head", .32, .03, .05, -.2, -.02, .54, DARK], ["head", .32, .03, .05, .2, -.02, .54, DARK], ["head", .1, .03, .05, 0, .14, .54, DARK]])] },
  { key: "face_acc", label: "Accesoriu facial", tab: "Accesorii", items: [none,
    it("mask", "Mască", [["head", .8, .36, .08, 0, -.26, .54, "#3a4047"]]), it("beard", "Barbă", [["head", .9, .26, .14, 0, -.4, .5, "#4a2f1b"]])] },
  { key: "back", label: "Spate", tab: "Accesorii", items: [none,
    it("backpack", "Rucsac", [["torso", .7, .7, .5, 0, 0, -.82, "#d9534f"]]), it("cape", "Pelerină", [["torso", 1.05, 1.7, .08, 0, -.38, -.66, "#7b2ff7"]]),
    it("wings", "Aripi", [["torso", .8, .9, .08, -.68, .2, -.66, "#eeeeee"], ["torso", .8, .9, .08, .68, .2, -.66, "#eeeeee"]])] },
  { key: "neck", label: "Gât", tab: "Accesorii", items: [none,
    it("scarf", "Fular", [["torso", .75, .14, 1.18, 0, .48, 0, "#e8453c"], ["torso", .18, .45, .08, .2, .22, .62, "#e8453c"]]),
    it("chain", "Lănțișor", [["torso", .4, .05, .04, 0, .3, .58, "#f5c542"], ["torso", .12, .14, .05, 0, .2, .59, "#f5c542"]])] },
  { key: "eyes", label: "Ochi", tab: "Față", items: [it("classic", "Clasici", eyes(.11, .16)), it("wide", "Mari", eyes(.17, .2)), it("sleepy", "Somnoroși", eyes(.16, .05)),
    it("shiny", "Lucioși", [...eyes(.15, .2), ["head", .05, .06, .02, -.17, .13, .54, "#ffffff"], ["head", .05, .06, .02, .23, .13, .54, "#ffffff"]])] },
  { key: "mouth", label: "Gură", tab: "Față", items: [
    it("smile", "Zâmbet", [["head", .36, .06, .04, 0, -.24, .51, DARK], ["head", .07, .07, .04, -.2, -.19, .51, DARK], ["head", .07, .07, .04, .2, -.19, .51, DARK]]),
    it("neutral", "Neutru", [["head", .34, .05, .04, 0, -.22, .51, DARK]]), it("open", "Surprins", [["head", .18, .18, .04, 0, -.24, .51, DARK]]),
    it("grin", "Rânjet", [["head", .4, .14, .04, 0, -.24, .51, DARK], ["head", .32, .05, .02, 0, -.2, .535, "#ffffff"]])] },
  { key: "brows", label: "Expresie", tab: "Față", items: [none,
    it("angry", "Încruntat", [["head", .22, .05, .04, -.18, .2, .51, DARK], ["head", .22, .05, .04, .18, .2, .51, DARK]]),
    it("surprised", "Mirat", [["head", .2, .05, .04, -.2, .31, .51, DARK], ["head", .2, .05, .04, .2, .31, .51, DARK]])] },
];

export type Look = Record<string, string>;
export const DEFAULT_LOOK: Look = {
  head_shape: "classic", shirt: "tee", pants: "jeans", jacket: "none", shoes: "sneakers", hair: "short", hat: "none",
  glasses: "none", face_acc: "none", back: "none", neck: "none", eyes: "classic", mouth: "smile", brows: "none",
  shirt_color: "#3a4047", pants_color: "#24344d", jacket_color: "#1f6f50", shoes_color: "#eeeeee", hair_color: "#4a2f1b", hat_color: "#d9534f",
};
export const PALETTE = ["#eeeeee", "#14161a", "#3a4047", "#24344d", "#1f6f50", "#ccff00", "#f5c542", "#d9534f", "#7b2ff7", "#4ea8ff", "#4a2f1b"];

// id-uri necunoscute (ex. item scos din catalog) cad pe valoarea implicită
export function resolveItem(look: Look | undefined, key: string): Item {
  const items = CATEGORIES.find(c => c.key === key)!.items;
  return items.find(i => i.id === look?.[key]) ?? items.find(i => i.id === DEFAULT_LOOK[key])!;
}
