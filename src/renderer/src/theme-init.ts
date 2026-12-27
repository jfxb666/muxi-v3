const root = document.documentElement;
let theme = "light";

try {
  const savedTheme = localStorage.getItem("muxi:theme-mode");
  theme = savedTheme === "dark" ? "dark" : "light";
} catch {
  // The renderer can still boot with the light theme when storage is unavailable.
}

root.dataset.muxiTheme = theme;
root.dataset.resolvedTheme = theme;
