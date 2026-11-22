// What the website, the server and the Oriole Exam Browser (the Windows app in /oriole-browser) all have to agree on.
// Kept free of Node and browser APIs so every one of them can import it.

/** The app adds this to the browser's user-agent text: `… OrioleBrowser/1.2.0`. The website uses it to tell it is inside the app. */
export const ORIOLE_UA_TOKEN = "OrioleBrowser";

/** Headers the app puts on every request to Oriole. The server checks them (server/orioleBrowser.ts). */
export const ORIOLE_VERSION_HEADER = "x-oriole-browser";
export const ORIOLE_PROOF_HEADER = "x-oriole-proof";

/** The link scheme that opens the app: `oriole://open?url=<an Oriole page>`. */
export const ORIOLE_PROTOCOL = "oriole";

/**
 * The text whose SHA-256 is sent as the proof: the full address of the request followed by the secret key, the same idea as
 * Safe Exam Browser's Browser Exam Key. Tying it to the address means a proof copied from one request can't be replayed on
 * another. (The key is baked into the app when the school builds it, and set on the server as ORIOLE_BROWSER_KEY.)
 */
export function orioleProofInput(absoluteUrl: string, key: string): string {
  const hash = absoluteUrl.indexOf("#");
  return (hash === -1 ? absoluteUrl : absoluteUrl.slice(0, hash)) + key;
}

/** Compares "1.10.0" with "1.9.3": negative if a < b, 0 if equal, positive if a > b. Missing or non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The app's version from a user-agent string, or null when the page is not inside the app. */
export function orioleVersionFromUserAgent(ua: string | undefined | null): string | null {
  const m = new RegExp(`\\b${ORIOLE_UA_TOKEN}/(\\d+(?:\\.\\d+){0,3})`).exec(ua ?? "");
  return m ? m[1] : null;
}

/** A link that opens the given Oriole page in the app (when the app is installed). */
export function orioleLaunchUrl(pageUrl: string): string {
  return `${ORIOLE_PROTOCOL}://open?url=${encodeURIComponent(pageUrl)}`;
}
