import { Link } from "react-router-dom";
import { CloudUpload } from "lucide-react";
import { useDeliveryState, runDelivery } from "@/lib/deliveryStatus";

/** A slim strip on the student's pages while answers from an exam are still waiting on this computer to reach the school. */
export function PendingAnswersBanner() {
  const { waiting, offline } = useDeliveryState();
  if (waiting.length === 0) return null;
  const total = waiting.reduce((s, w) => s + w.answers, 0);
  const first = waiting[0];
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
      <CloudUpload className="h-4 w-4 shrink-0 text-amber-500" />
      <p className="min-w-0 flex-1">
        <strong>{total > 0 ? `${total} answer${total === 1 ? "" : "s"} from your exam` : "Your finished exam"}</strong> {total > 0 ? "haven't" : "hasn't"} reached your school yet.
        {" "}{offline ? "Oriole will send them as soon as the internet is back. Keep this computer on." : "Oriole is sending them now."}
      </p>
      <Link to={`/attempts/${first.attemptId}/receipt`} className="font-semibold underline">See details</Link>
      <button type="button" onClick={() => { void runDelivery(); }} className="btn btn-outline h-8 text-xs">Send now</button>
    </div>
  );
}
