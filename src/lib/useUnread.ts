import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { countUnread } from "@/lib/nav";

const SEEN_KEY = "orcalis-inbox-seen";
/** Fired by the Inbox page when everything is marked as seen, so the sidebar's count drops straight away. */
export const INBOX_SEEN_EVENT = "orcalis-inbox-seen";
const REFRESH_MS = 120_000;

const readSeen = () => { try { return localStorage.getItem(SEEN_KEY) ?? ""; } catch { return ""; } };

/** How many notifications in the signed-in person's feed are newer than the last time they marked everything seen.
 *  Same feed and same "seen" marker the Inbox page uses. 0 when `enabled` is false. */
export function useUnreadNotifications(enabled: boolean, pathname: string): number {
  const [items, setItems] = useState<{ at: string }[]>([]);
  const [seen, setSeen] = useState(readSeen);

  useEffect(() => {
    if (!enabled) return;
    let off = false;
    const load = () => {
      if (document.hidden) return;
      api.get<{ notifications: { at: string }[] }>("/notifications").then((d) => { if (!off) setItems(d.notifications); }).catch(() => {});
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => { off = true; clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, [enabled]);

  useEffect(() => {
    const sync = () => setSeen(readSeen());
    window.addEventListener(INBOX_SEEN_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(INBOX_SEEN_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  useEffect(() => { setSeen(readSeen()); }, [pathname]);

  return enabled ? countUnread(items, seen) : 0;
}
