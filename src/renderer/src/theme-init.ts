export {};

const root = document.documentElement;
const preference = "muxi:theme-mode";
let theme = "dark";

try {
  const savedTheme = localStorage.getItem(preference);
  if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "anime") {
    theme = savedTheme;
  } else {
    // useMuxiWorkflow reads the same preference again when React mounts.
    localStorage.setItem(preference, theme);
  }
} catch {
  // Storage can be blocked. Keep the first paint usable in Studio Charcoal.
}

root.dataset.muxiTheme = theme;
root.dataset.resolvedTheme = theme;
