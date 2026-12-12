// Sectiunile barei de unelte din Studio (ca in editoarele clasice). Doar unelte care exista deja.
export const RIBBON_TABS = ["Home", "Model", "Test", "View", "Plugins"] as const;
export type RibbonTab = (typeof RIBBON_TABS)[number];

export const RIBBON_TOOLS: Record<RibbonTab, readonly string[]> = {
  Home: ["explorer", "script", "library", "assets", "publish", "history", "thumb"],
  Model: ["add", "spawn", "checkpoint", "baseplate", "terrain"],
  Test: ["test", "play"],
  View: ["explorer", "lighting", "ui", "activity"],
  Plugins: ["plugins"],
};

export const inRibbon = (tab: RibbonTab, tool: string) => RIBBON_TOOLS[tab].includes(tool);
