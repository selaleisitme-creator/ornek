import "server-only";
import { createClient } from "@/lib/supabase/server";

// Requests sent from the website's booking form. Read as the signed-in user: since 004 active staff may
// read them (RLS); the website itself writes with the secret key.

async function countPendingRequests(supabase) {
  const { count, error } = await supabase.from("appointment_request_queue").select("id", { count: "exact", head: true })
    .eq("status", "new").gt("requested_at", new Date().toISOString());
  if (error) throw error;
  return count ?? 0;
}

// How many requests still wait for an answer, and when the last one (of any status) arrived.
// Two small queries instead of loading the rows: only the count and one date are needed.
export async function getRequestSummary() {
  const supabase = await createClient();
  const [pendingCount, latest] = await Promise.all([
    countPendingRequests(supabase),
    supabase.from("appointment_requests").select("created_at").order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (latest.error) throw latest.error;
  return { pendingCount, lastRequestAt: latest.data?.created_at ?? null };
}

export async function getPendingRequestCount() {
  return countPendingRequests(await createClient());
}
