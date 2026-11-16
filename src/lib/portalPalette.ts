// The student portal's colours, in one place. Forest green and cream carry the pages; sunshine, kiwi, carrot and tomato are
// accents, used sparingly. (The page and card neutrals come from the .student-ui variables in index.css.)

export const FOREST = "#19532B";
export const SUNSHINE = "#FFCA26";
export const CREAM = "#F3E8CC";
export const CARROT = "#F86015";
export const KIWI = "#9ABC04";
export const TOMATO = "#D42518";
/** Text that sits on kiwi, sunshine or cream: a green-black with plenty of contrast on all three. */
export const INK = "#12261A";

/** The soft shadow under cards. One place to make it lighter or stronger. */
export const SHADOW = "0 10px 28px rgba(25, 83, 43, 0.10)";

/** Soft tile colours for icons and small pills: a pale tint of each accent, with a deeper shade of it for the icon or text
 *  so it stays easy to read. */
export const TILE = {
  forest: { bg: "#DCE9DF", fg: "#19532B" },
  sun: { bg: "#FFEFB8", fg: "#8A5D00" },
  kiwi: { bg: "#E8F2BE", fg: "#536800" },
  carrot: { bg: "#FFDFCC", fg: "#C2410C" },
  tomato: { bg: "#F9D6D2", fg: "#B91C14" },
} as const;
export type TileKey = keyof typeof TILE;
