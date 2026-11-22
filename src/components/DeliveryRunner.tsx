import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { runDelivery, refreshWaiting } from "@/lib/deliveryStatus";
import { requestPersistentStorage } from "@/lib/backgroundDelivery";

/**
 * Invisible. Whenever Oriole is open on a computer that still holds answers which never reached the school, it hands them in:
 * when the page opens, when the internet comes back, and every minute. It does not run while an exam is on screen (the exam
 * page does its own sending then), and it works without anyone being signed in (the answers carry their own delivery token).
 */
export function DeliveryRunner() {
  const { pathname } = useLocation();
  const inExam = /\/session(\/|$)/.test(pathname);

  useEffect(() => { void requestPersistentStorage(); }, []);

  useEffect(() => {
    if (inExam) return;
    void refreshWaiting();
    void runDelivery();
    const onOnline = () => { void runDelivery(); };
    window.addEventListener("online", onOnline);
    const id = window.setInterval(() => { void runDelivery(); }, 60_000);
    return () => { window.removeEventListener("online", onOnline); window.clearInterval(id); };
  }, [inExam]);

  return null;
}
