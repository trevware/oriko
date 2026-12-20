/**
 * The icons a grid or folder can wear. Pure, so Sort can offer the same list
 * to Claude when it suggests a new grid; the picker is src/grid-sheets.ts.
 */

/**
 * Icons offered when naming a grid. A fixed palette rather than a free-text
 * lucide id: a mistyped id renders nothing at all, and the user would have no
 * way to tell that from an icon that simply looks blank. Sheet's swatch
 * painter now refuses to draw an empty one, so a bad name here shows up as a
 * missing swatch during review rather than shipping as a hole in the grid.
 *
 * Six a row, grouped by what they suggest: marks, containers, media, making,
 * ideas. Order is presentation only, since a grid stores the icon's name.
 * Nothing may be removed, though: a grid already carrying an icon that left
 * the list would find no match, and be silently resaved as the first one.
 */
/**
 * The icons on offer, in captioned groups of twelve: two rows of six each,
 * so the keyboard's row arithmetic stays true across a caption. Order is
 * presentation only, since a grid stores the icon's name, but nothing may
 * be removed: a grid carrying an icon that left the list would find no
 * match and be silently resaved as the first one.
 */
export const ICON_GROUPS: ReadonlyArray<{ title: string; icons: readonly string[] }> = [
  {
    title: "Marks",
    icons: ["layout-grid", "star", "heart", "bookmark", "pin", "tag",
      "flag", "check-circle", "circle", "square", "triangle", "hexagon"],
  },
  {
    title: "Containers",
    icons: ["folder", "archive", "package-open", "layers", "library", "sticky-note",
      "box", "briefcase", "inbox", "clipboard", "database", "hard-drive"],
  },
  {
    title: "Media",
    icons: ["image", "camera", "film", "music", "palette", "paintbrush",
      "video", "mic", "headphones", "tv", "radio", "disc"],
  },
  {
    title: "Making",
    icons: ["code", "terminal", "monitor", "flask-conical", "wrench", "scissors",
      "hammer", "pen-tool", "ruler", "cpu", "git-branch", "bug"],
  },
  {
    title: "Ideas",
    icons: ["lightbulb", "sparkles", "zap", "flame", "compass", "book-open",
      "brain", "rocket", "target", "trophy", "award", "key"],
  },
  {
    title: "Places",
    icons: ["home", "map", "map-pin", "globe", "building", "landmark",
      "mountain", "tent", "plane", "car", "train", "ship"],
  },
  {
    title: "Life",
    icons: ["user", "users", "coffee", "utensils", "shirt", "watch",
      "gift", "cake", "dumbbell", "bike", "bed", "baby"],
  },
  {
    title: "Nature",
    icons: ["sun", "moon", "cloud", "umbrella", "leaf", "flower",
      "tree-pine", "bird", "cat", "dog", "fish", "snowflake"],
  },
  {
    title: "Work",
    icons: ["shopping-cart", "shopping-bag", "credit-card", "wallet", "banknote", "receipt",
      "calendar", "clock", "mail", "phone", "calculator", "percent"],
  },
  {
    title: "Play",
    icons: ["gamepad-2", "dice-5", "puzzle", "ghost", "smile", "party-popper",
      "medal", "swords", "drum", "guitar", "piano", "joystick"],
  },
];

export const GRID_ICONS: readonly string[] = ICON_GROUPS.flatMap((group) => [...group.icons]);
