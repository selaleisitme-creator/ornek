import "server-only";
import { createClient } from "@/lib/supabase/server";

function check({ data, error, count }) {
  if (error) throw error;
  return count ?? data ?? [];
}

const APPOINTMENT_COLUMNS = `
  id, patient_id, kind_id, starts_at, ends_at, status, cancelled_at,
  referral_source_id, request_id, notes,
  patients(id, patient_no, full_name, phone, birth_date, address, record_type, referral_source_id),
  appointment_kinds(id, key, name),
  referral_sources(id, name),
  appointment_requests(customer_cancelled_at, appointment_referral_links(referral_sources(name))),
  whatsapp_contacts:patient_contacts(contacted_at)
`;
const PATIENT_COLUMNS = "id, patient_no, full_name, phone, birth_date, address, record_type, referral_source_id";

export async function listAppointments(startIso, endIso) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointments")
      .select(APPOINTMENT_COLUMNS)
      .gte("starts_at", startIso)
      .lt("starts_at", endIso)
      .eq("whatsapp_contacts.channel", "whatsapp")
      .order("contacted_at", { referencedTable: "whatsapp_contacts", ascending: false })
      .limit(1, { referencedTable: "whatsapp_contacts" })
      .order("starts_at")
  );
}

export async function findBookedDate(boundary, direction) {
  const supabase = await createClient();
  const query = supabase.from("appointments").select("starts_at").neq("status", "cancelled");
  const fromDay = direction === "forward" ? query.gte("starts_at", boundary) : query.lt("starts_at", boundary);
  const [appointment] = check(await fromDay
    .order("starts_at", { ascending: direction === "forward" })
    .limit(1));
  return appointment?.starts_at ?? null;
}

export async function getPatient(id) {
  const supabase = await createClient();
  const [patient] = check(await supabase.from("patients")
    .select(PATIENT_COLUMNS)
    .eq("id", id)
    .eq("active", true)
    .limit(1));
  return patient ?? null;
}

export async function getPatientFormContext({ patientId, name, phone, appointmentId, requestId, date }) {
  const supabase = await createClient();
  return check(await supabase.rpc("get_appointment_form_context", {
    p_patient_id: patientId,
    p_full_name: name,
    p_phone: phone,
    p_appointment_id: appointmentId,
    p_request_id: requestId,
    p_booking_date: date,
  }));
}

export async function listPatientOverviews(patientIds) {
  if (!patientIds.length) return [];
  const supabase = await createClient();
  return check(
    await supabase
      .from("patient_overview")
      .select("patient_id, devices, warranty_end, status, last_appointment, next_appointment")
      .in("patient_id", patientIds)
  );
}

export async function listAppointmentKinds() {
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointment_kinds")
      .select("id, key, name")
      .eq("active", true)
      .order("sort_order")
      .order("id")
  );
}

export async function listReferralSources() {
  const supabase = await createClient();
  return check(
    await supabase
      .from("referral_sources")
      .select("id, name")
      .eq("active", true)
      .order("sort_order")
      .order("id")
  );
}

export async function listOpenRequests() {
  const supabase = await createClient();
  const fields = "id, full_name, phone, appointment_date, appointment_time, requested_at";
  const [pending, changes] = await Promise.all([
    supabase.from("appointment_request_queue").select(fields)
      .eq("status", "new")
      .is("customer_cancelled_at", null)
      .gt("requested_at", new Date().toISOString())
      .order("requested_at"),
    supabase.rpc("list_website_appointment_changes"),
  ]);
  const proposals = check(changes);
  const byRequest = new Map(proposals.map((proposal) => [proposal.request_id, proposal]));
  return [
    ...check(pending).map((request) => ({ ...request, change: byRequest.get(request.id) ?? null })),
    ...proposals.filter((proposal) => proposal.appointment_id).map((proposal) => ({
      id: proposal.request_id, full_name: proposal.full_name, phone: proposal.phone,
      requested_at: proposal.proposed_starts_at, change: proposal,
    })),
  ];
}

export async function reviewWebsiteAppointment(requestId, changeId, approve, tokenHash, input = null) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("review_website_appointment", {
    p_request_id: requestId, p_change_id: changeId, p_approve: approve, p_token_hash: tokenHash, p_input: input,
  });
  if (error) throw error;
  return data;
}

export async function rejectWebsiteAppointment(requestId, changeId, reason) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reject_website_appointment", {
    p_request_id: requestId, p_change_id: changeId, p_reason: reason,
  });
  if (error) throw error;
  return data;
}

export async function issueWebsiteManagementLink(appointmentId, tokenHash) {
  const supabase = await createClient();
  return check(await supabase.rpc("issue_website_appointment_management_link", {
    p_appointment_id: appointmentId, p_token_hash: tokenHash,
  }));
}

export async function searchPatients(term, digits) {
  const supabase = await createClient();
  const byName = await supabase
    .from("patients")
    .select(PATIENT_COLUMNS)
    .eq("active", true)
    .ilike("full_name", `%${term}%`)
    .order("full_name")
    .limit(20);
  if (byName.error) throw byName.error;

  let byPhone = { data: [] };
  if (digits.length >= 3) {
    byPhone = await supabase
      .from("patients")
      .select(PATIENT_COLUMNS)
      .eq("active", true)
      .ilike("phone", `%${digits}%`)
      .order("full_name")
      .limit(20);
    if (byPhone.error) throw byPhone.error;
  }

  const rows = [...(byName.data ?? []), ...(byPhone.data ?? [])];
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()].slice(0, 20);
  if (!unique.length) return [];

  const overview = await supabase
    .from("patient_overview")
    .select("patient_id, devices, warranty_end, status, last_appointment, next_appointment")
    .in("patient_id", unique.map((row) => row.id));
  if (overview.error) throw overview.error;

  const details = new Map((overview.data ?? []).map((row) => [row.patient_id, row]));
  return unique.map((patient) => ({ ...patient, overview: details.get(patient.id) ?? null }));
}

export async function applyAppointmentAction(action, input) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("apply_appointment_action", { p_action: action, p_input: input });
  if (error) throw error;
  return data;
}

export async function undoAppointmentAction(id) {
  const supabase = await createClient();
  const { error } = await supabase.rpc("undo_appointment_action", { p_undo_id: id });
  if (error) throw error;
}

export async function claimReminder(appointmentId, offset) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("claim_appointment_reminder", {
    p_appointment_id: appointmentId,
    p_reminder_offset: offset,
  });
  if (error) throw error;
  return data;
}

export async function listAppointmentsForReminders(fromIso, untilIso) {
  const supabase = await createClient();
  return check(
    await supabase
      .from("appointments")
      .select("id, patient_id, starts_at, status, patients(full_name, phone), appointment_kinds(name)")
      .eq("status", "waiting")
      .gte("starts_at", fromIso)
      .lt("starts_at", untilIso)
      .order("starts_at")
  );
}

export async function getReminderSettings() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("settings")
    .select("reminders_enabled, remind_3d, remind_1d, remind_1h")
    .eq("id", 1)
    .single();
  if (error) throw error;
  return data;
}
