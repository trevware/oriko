/**
 * An icon for a grid from its name, out of the palette a grid can wear.
 *
 * A word list rather than a call to Claude: it answers as the name is
 * typed, costs nothing, and works offline and on Power-Up without touching
 * the allowance. A name it has no word for gets no icon, and the caller
 * keeps whatever it had.
 */

/** Words for each icon, singular and lower case. Every icon here is one GRID_ICONS offers. */
const WORDS: Record<string, readonly string[]> = {
  "book-open": ["book", "reading", "read", "novel", "literature", "comic", "manga", "manhwa", "story", "poetry", "poem"],
  library: ["library", "collection"],
  music: ["music", "song", "album", "playlist", "audio", "sound", "band", "concert", "vinyl"],
  headphones: ["podcast", "listening", "listen"],
  mic: ["interview", "talk", "speech", "singing"],
  film: ["movie", "film", "cinema", "animation", "anime", "trailer", "documentary", "cartoon", "motion"],
  tv: ["tv", "show", "series", "television", "episode", "streaming"],
  video: ["video", "youtube", "vlog", "clip"],
  camera: ["photo", "photography", "camera", "photographer", "lens"],
  image: ["image", "picture", "wallpaper", "background", "screenshot", "poster", "moodboard"],
  palette: ["art", "artwork", "painting", "illustration", "drawing", "colour", "color", "artist", "sketch"],
  paintbrush: ["paint", "brush", "mural"],
  "pen-tool": ["font", "typography", "type", "typeface", "lettering", "logo", "branding", "brand", "vector", "design", "graphic"],
  ruler: ["architecture", "interior", "furniture", "measure"],
  code: ["code", "coding", "dev", "development", "programming", "software", "engineering", "developer", "github", "swift", "swiftui"],
  terminal: ["terminal", "cli", "shell", "command"],
  monitor: ["interface", "ui", "ux", "desktop", "screen", "website", "site", "web"],
  phone: ["app", "mobile", "iphone", "ios", "android", "phone"],
  cpu: ["hardware", "tech", "technology", "computer", "chip", "electronic", "gadget", "device"],
  "flask-conical": ["science", "research", "experiment", "lab", "chemistry"],
  wrench: ["tool", "utility", "fix", "repair"],
  hammer: ["build", "woodworking", "maker", "workshop", "diy"],
  scissors: ["craft", "sewing", "knitting"],
  lightbulb: ["idea", "inspiration", "tip", "learning", "learn", "lesson", "tutorial"],
  sparkles: ["ai", "magic", "aesthetic"],
  zap: ["productivity", "shortcut", "automation", "energy"],
  flame: ["trending", "hot", "popular", "viral"],
  compass: ["explore", "discover", "adventure", "guide"],
  brain: ["psychology", "mind", "thinking", "philosophy", "mental", "knowledge"],
  rocket: ["startup", "launch", "space", "product"],
  target: ["goal", "marketing", "strategy", "focus", "growth"],
  trophy: ["win", "achievement", "competition", "esport"],
  award: ["award", "best"],
  key: ["security", "privacy", "password"],
  home: ["home", "house", "real estate"],
  map: ["map", "places"],
  "map-pin": ["place", "location", "spot", "local"],
  globe: ["world", "language", "international", "news", "culture"],
  building: ["city", "urban", "office", "company", "business"],
  landmark: ["history", "museum", "government", "landmark"],
  mountain: ["hiking", "outdoors", "mountain", "climbing"],
  tent: ["camping", "festival"],
  plane: ["travel", "trip", "flight", "vacation", "holiday"],
  car: ["car", "auto", "driving", "vehicle"],
  train: ["train", "transit", "commute"],
  ship: ["boat", "sailing", "cruise", "ocean"],
  user: ["profile", "person", "personal", "portfolio"],
  users: ["people", "friend", "family", "team", "community", "social"],
  coffee: ["coffee", "cafe", "tea"],
  utensils: ["food", "recipe", "cooking", "cook", "dinner", "restaurant", "eat", "eating", "meal", "kitchen"],
  shirt: ["fashion", "clothes", "clothing", "style", "outfit", "wear"],
  watch: ["watch", "accessory", "jewelry"],
  gift: ["gift", "wishlist", "present"],
  cake: ["dessert", "baking", "bake", "sweet", "cake", "birthday"],
  dumbbell: ["fitness", "gym", "workout", "exercise", "training", "health", "strength"],
  bike: ["cycling", "bike", "bicycle"],
  bed: ["sleep", "bedroom"],
  baby: ["baby", "kid", "parenting", "child", "children"],
  sun: ["summer", "sun"],
  moon: ["night", "dream"],
  leaf: ["plant", "garden", "gardening", "nature", "green", "eco"],
  flower: ["flower", "floral", "bloom"],
  "tree-pine": ["forest", "tree", "christmas"],
  bird: ["bird"],
  cat: ["cat"],
  dog: ["dog", "pet"],
  fish: ["fish", "fishing", "aquarium"],
  snowflake: ["winter", "snow", "ski", "skiing"],
  "shopping-cart": ["shopping", "shop", "buy", "grocery"],
  "shopping-bag": ["purchase", "store", "deal"],
  "credit-card": ["finance", "payment", "banking"],
  wallet: ["money", "budget"],
  banknote: ["investing", "investment", "cash"],
  receipt: ["receipt", "expense", "bill", "invoice"],
  calendar: ["event", "calendar", "schedule", "plan"],
  clock: ["later", "time", "someday"],
  mail: ["email", "newsletter", "mail"],
  calculator: ["math", "calculator", "accounting"],
  percent: ["sale", "discount", "offer"],
  "gamepad-2": ["game", "gaming", "console", "videogame"],
  "dice-5": ["boardgame", "tabletop", "dice"],
  puzzle: ["puzzle"],
  ghost: ["horror", "halloween", "spooky"],
  smile: ["meme", "funny", "humor", "humour", "joke", "comedy"],
  "party-popper": ["party", "celebration"],
  medal: ["sport", "olympic", "athlete"],
  swords: ["fantasy", "rpg", "battle"],
  drum: ["drum"],
  guitar: ["guitar", "instrument"],
  piano: ["piano"],
  joystick: ["retro", "arcade"],
  star: ["favorite", "favourite", "starred", "star"],
  heart: ["love", "liked", "like", "fave", "wedding"],
  bookmark: ["saved", "bookmark"],
  "sticky-note": ["note", "quote"],
  briefcase: ["work", "job", "career"],
  clipboard: ["task", "todo", "checklist"],
  database: ["data", "dataset", "database"],
  disc: ["cd", "record"],
  layers: ["component", "layer"],
  archive: ["archive", "archived"],
};

/** Every icon the word list can answer with, for checking each is one a grid can wear. */
export const WORDED_ICONS: readonly string[] = Object.keys(WORDS);

const BY_WORD: ReadonlyMap<string, string> = new Map(
  Object.entries(WORDS).flatMap(([icon, words]) => words.map((word) => [word, icon] as const))
);

/** A word as the list holds it: plural endings taken off, so "Recipes" finds "recipe". */
function stems(word: string): string[] {
  const out = [word];
  if (word.length > 4 && word.endsWith("ies")) out.push(`${word.slice(0, -3)}y`);
  if (word.length > 3 && word.endsWith("es")) out.push(word.slice(0, -2));
  if (word.length > 3 && word.endsWith("s")) out.push(word.slice(0, -1));
  return out;
}

/**
 * The icon a grid called `name` should wear, or null when no word in it is
 * known. The whole name is tried first, then its words from the last: the
 * last word usually says what the thing is ("Interface Design" is design,
 * "Mobile Apps" is apps). Only icons in `icons` are ever returned.
 */
export function iconForName(name: string, icons: readonly string[]): string | null {
  const words = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/[\s-]+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  const candidates = [words.join(" "), words.join(""), ...[...words].reverse()];
  for (const candidate of candidates) {
    for (const stem of stems(candidate)) {
      const icon = BY_WORD.get(stem);
      if (icon && icons.includes(icon)) return icon;
    }
  }
  return null;
}
