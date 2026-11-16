// The student portal's illustrations (cut out of the pictures in public/vector, so they sit on any background).

/** The pictures that slide past in the big banner, in order. */
export const BANNER_SLIDES = ["exam", "knowledge", "grades", "investor", "data", "content", "report", "presentation"].map((n) => `/illustrations/${n}.png`);

/** What a course or exam card shows when it has no picture of its own. */
export const DEFAULT_THUMBNAIL = "/illustrations/exam.png";
