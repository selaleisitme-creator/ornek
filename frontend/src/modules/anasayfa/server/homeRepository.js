import "server-only";
import { createClient } from "@/lib/supabase/server";

// Home page reads, made as the signed-in user so RLS decides what comes back. One query per function;
// homeService puts them together. The chart and table totals come from the database functions of
// 011_home_summaries.sql, so only their few result rows travel, however many records the clinic has.

function check({ data, error, count }) {
  if (error) throw error;
  return count ?? data ?? [];
}

// Newest sold items first, for the "Satılan ürünler" window.
export async function listSoldItems(limit) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("sale_report")
      .select("sale_item_id, sale_id, sale_no, sale_date, device, serial_no, operation, net_value, refunded")
      .order("sale_date", { ascending: false })
      .order("sale_item_id", { ascending: false })
      .limit(limit)
  );
}

// Newest attended visits with patient name and kind, for the "Gelen hastalar" window.
export async function listArrivedVisits(limit) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointments")
      .select("id, starts_at, patient_id, patients(full_name), appointment_kinds(name)")
      .eq("status", "attended")
      .order("starts_at", { ascending: false })
      .limit(limit)
  );
}

// ---- Chart and table totals (011_home_summaries.sql) ----------------------------------------------------

async function rpc(name, args) {
  const supabase = await createClient();
  return check(await supabase.rpc(name, args));
}

async function visitTotal(name) {
  const supabase = await createClient();
  const result = await supabase.rpc(name);
  // Keep the existing charts available while the new totals migration is being applied.
  return result.error?.code === "PGRST202" ? null : check(result);
}

export const salesByMonth = (fromDate) => rpc("home_sales_monthly", { p_from: fromDate });
export const salesTotal = async () => (await rpc("home_sales_total"))[0] ?? { amount: 0, sale_count: 0 };
export const visitsByMonth = (fromDate) => rpc("home_visits_monthly", { p_from: fromDate });
export const attendedPatientsTotal = () => visitTotal("home_attended_patients_total");
export const paymentMethodCounts = () => rpc("home_payment_methods");
export const referralCounts = () => rpc("home_referral_counts");
export const visibleReferralVisitors = () => visitTotal("home_visible_referral_visitors");

export async function linkedReferralStats() {
  const db = await createClient();
  const [links, counts, activity] = await Promise.all([
    db.from("appointment_referral_links")
      .select("referral_source_id, code"),
    db.rpc("home_appointment_referral_counts"),
    db.rpc("home_appointment_referral_activity"),
  ]);
  return { links: check(links), counts: check(counts), activity: check(activity) };
}

// ---- Suggestions ----------------------------------------------------------------------------------------

export async function listStockAlerts() {
  const supabase = await createClient();
  return check(
    await supabase
      .from("stock_summary")
      .select("product_id, brand_name, name, category, in_stock, min_stock, stock_level")
      .eq("active", true)
      .in("stock_level", ["out", "low"])
      .order("in_stock")
      .order("brand_name")
  );
}

export async function countNewWebRequests() {
  const supabase = await createClient();
  return check(await supabase.from("appointment_request_queue").select("id", { count: "exact", head: true })
    .eq("status", "new").gt("requested_at", new Date().toISOString()));
}

// Today's appointments whose time has passed and that are still waiting.
export async function countUnmarkedAppointments(dayStartIso, nowIso) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("status", "waiting")
      .gte("starts_at", dayStartIso)
      .lt("starts_at", nowIso)
  );
}

const OVERVIEW_COLUMNS = "patient_id, full_name, phone, devices, warranty_end, adaptation_start, next_appointment, status";

export async function listMaintenanceDue() {
  const supabase = await createClient();
  const patients = check(
    await supabase
      .from("patient_overview")
      .select(OVERVIEW_COLUMNS)
      .eq("active", true)
      .eq("status", "maintenance_due")
      .order("adaptation_start")
      .limit(50)
  );
  if (!patients.length) return patients;

  const consent = check(await supabase.from("patients")
    .select("id, whatsapp_consent_at")
    .in("id", patients.map((patient) => patient.patient_id)));
  const approved = new Set(consent.filter((row) => row.whatsapp_consent_at).map((row) => row.id));
  return patients.map((patient) => ({ ...patient, whatsappConsent: approved.has(patient.patient_id) }));
}

// Patients whose device sale falls in a follow-up window, or whose warranty ends or ended recently.
export async function listFollowUpCandidates({ saleFrom, saleTo, warrantyFrom, warrantyTo }) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("patient_overview")
      .select(OVERVIEW_COLUMNS)
      .eq("active", true)
      .eq("has_device", true)
      .or(
        `and(adaptation_start.gte.${saleFrom},adaptation_start.lte.${saleTo}),and(warranty_end.gte.${warrantyFrom},warranty_end.lte.${warrantyTo})`
      )
      .limit(200)
  );
}

// Appointment days (not cancelled) of the given patients from a date on, for the follow-up check.
export async function listAppointmentDays(patientIds, fromIso) {
  if (!patientIds.length) return [];
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointments")
      .select("patient_id, starts_at")
      .in("patient_id", patientIds)
      .neq("status", "cancelled")
      .gte("starts_at", fromIso)
  );
}

export async function getBackupSettings() {
  const supabase = await createClient();
  const { data, error } = await supabase.from("settings").select("backup_enabled").eq("id", 1).maybeSingle();
  if (error) throw error;
  return data;
}

export async function getLastBackupRun(status) {
  const supabase = await createClient();
  let query = supabase.from("backup_runs").select("status, started_at, finished_at");
  if (status) query = query.eq("status", status);
  const { data, error } = await query.order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data;
}

export async function listInvoiceLinks() {
  const supabase = await createClient();
  return check(await supabase.from("links").select("name, url, system_key").eq("active", true));
}

export async function listPendingSgk() {
  const supabase = await createClient();
  return check(await supabase.from("receivables").select("sale_id, sgk_remaining").gt("sgk_remaining", 0));
}

// ---- Referral sources -----------------------------------------------------------------------------------

export async function listReferralSources() {
  const supabase = await createClient();
  return check(
    await supabase.from("referral_sources").select("id, name, visible, icon_path").eq("active", true).order("sort_order").order("id")
  );
}

export async function updateReferralSource(id, fields) {
  const supabase = await createClient();
  const { error } = await supabase.from("referral_sources").update(fields).eq("id", id);
  if (error) throw error;
}

export const insertLinkedReferralSource = (name, code, iconPath) =>
  rpc("add_appointment_referral_source", { source_name: name, requested_code: code, source_icon: iconPath });

export async function editActiveReferralSource(id, fields) {
  const db = await createClient();
  const { data, error } = await db.from("referral_sources").update(fields)
    .eq("id", id).eq("active", true).select("id").maybeSingle();
  if (error) throw error;
  return data;
}

const ICON_BUCKET = "source-icons";

export async function uploadSourceIcon(path, file) {
  const supabase = await createClient();
  const { error } = await supabase.storage.from(ICON_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
}

export async function removeSourceIcon(path) {
  const supabase = await createClient();
  const { error } = await supabase.storage.from(ICON_BUCKET).remove([path]);
  if (error) throw error;
}
