import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { clinicDateTimeToIso, formatDateTime, todayInClinic } from "@/lib/dates";
import { appointmentSlots, shiftDate } from "../appointmentSchedule";
import * as repo from "./appointmentsRepository";

const DURATIONS = [15, 30, 45, 60, 90];
const STATUSES = ["waiting", "attended", "no_show", "cancelled"];
const STATUS_LABELS = {
  waiting: "Bekliyor",
  attended: "Geldi",
  no_show: "Gelmedi",
  cancelled: "İptal edildi",
};
const REMINDER_SETTINGS = [
  { key: "1h", minutes: 60, setting: "remind_1h", label: "1 saat kala · hatırlatma" },
  { key: "1d", minutes: 1440, setting: "remind_1d", label: "1 gün kala · hatırlatma" },
  { key: "3d", minutes: 4320, setting: "remind_3d", label: "3 gün kala · hatırlatma" },
];

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

function monthRange(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month ?? ""));
  if (!match) throw new ValidationError("Takvim ayını kontrol edin.");
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) throw new ValidationError("Takvim ayını kontrol edin.");

  const firstDay = `${match[1]}-${match[2]}-01`;
  const next = new Date(Date.UTC(year, monthNumber, 1));
  const nextMonth = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const from = clinicDateTimeToIso(firstDay, "00:00");
  const until = clinicDateTimeToIso(nextMonth, "00:00");
  if (!from || !until) throw new ValidationError("Takvim ayını kontrol edin.");
  return { from, until };
}

function appointmentView(row, overview) {
  const patient = row.patients ?? {};
  const requestSource = row.appointment_requests?.appointment_referral_links?.referral_sources?.name;
  const [day, month, year, time] = formatDateTime(row.starts_at).match(/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2})$/)?.slice(1) ?? [];
  return {
    id: row.id,
    patientId: row.patient_id,
    patientNo: patient.patient_no ?? null,
    patientName: patient.full_name ?? "Hasta kaydı bulunamadı",
    phone: patient.phone ?? "",
    birthDate: patient.birth_date ?? null,
    address: patient.address ?? null,
    patientRecordType: patient.record_type ?? null,
    patientReferralSourceId: patient.referral_source_id ?? null,
    devices: overview?.devices ?? null,
    warrantyEnd: overview?.warranty_end ?? null,
    patientStatus: overview?.status ?? null,
    lastAppointment: overview?.last_appointment ?? null,
    nextAppointment: overview?.next_appointment ?? null,
    whatsAppContactAt: row.whatsapp_contacts?.[0]?.contacted_at ?? null,
    kindId: row.kind_id,
    kindName: row.appointment_kinds?.name ?? "Randevu",
    sourceId: row.referral_source_id,
    sourceName: row.request_id
      ? (requestSource && requestSource.toLocaleLowerCase("tr-TR") !== "uygulama" ? requestSource : "Web sitesi")
      : (row.referral_sources?.name ?? "Uygulama"),
    date: day && month && year ? `${year}-${month}-${day}` : "",
    time: time ?? "",
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    duration: Math.round((new Date(row.ends_at).getTime() - new Date(row.starts_at).getTime()) / 60000),
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    cancelledAt: row.cancelled_at,
    customerCancelled: row.status === "cancelled" && row.cancelled_at === row.appointment_requests?.customer_cancelled_at,
    requestId: row.request_id,
    notes: row.notes ?? "",
  };
}

async function appointmentViews(rows) {
  const patientIds = [...new Set(rows.map((row) => row.patient_id))];
  const overviews = await repo.listPatientOverviews(patientIds);
  const byPatient = new Map(overviews.map((row) => [row.patient_id, row]));
  return rows.map((row) => appointmentView(row, byPatient.get(row.patient_id)));
}

export async function getScreenData(month) {
  const range = monthRange(month);
  const [rows, kinds, sources, requests] = await Promise.all([
    repo.listAppointments(range.from, range.until),
    repo.listAppointmentKinds(),
    repo.listReferralSources(),
    repo.listOpenRequests(),
  ]);
  return {
    appointments: await appointmentViews(rows),
    kinds,
    sources,
    requests,
  };
}

export async function getAppointmentsForMonth(month) {
  const { from, until } = monthRange(month);
  return appointmentViews(await repo.listAppointments(from, until));
}

export async function getBookedDate(date, direction, includeDate = false) {
  const midnight = clinicDateTimeToIso(date, "00:00");
  if (!midnight || !["forward", "backward"].includes(direction)) {
    throw new ValidationError("Takvim tarihini kontrol edin.");
  }
  const boundary = direction === "forward" && !includeDate
    ? clinicDateTimeToIso(shiftDate(date, 1), "00:00")
    : midnight;
  const startsAt = boundary ? await repo.findBookedDate(boundary, direction) : null;
  return startsAt ? todayInClinic(new Date(startsAt)) : null;
}

export async function getAppointmentPatientContext(input) {
  const requestId = input.requestId || null;
  if (requestId && (typeof requestId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId))) {
    throw new ValidationError("Randevu talebini kontrol edin.");
  }
  const patientId = positiveId(input.patientId, "Hasta");
  const name = String(input.name ?? "").trim().slice(0, 120) || null;
  const phone = normalizedPhone(input.phone, false) || null;
  if (!requestId && !patientId && (!name || !phone)) return { bookings: [], latestNote: null };
  return repo.getPatientFormContext({
    patientId,
    name,
    phone,
    requestId,
    appointmentId: positiveId(input.appointmentId, "Randevu"),
    date: clinicDateTimeToIso(input.date, "00:00") ? input.date : null,
  });
}

export async function getSuggestedCheckup(patientId, today) {
  if (typeof patientId !== "string" || !/^\d+$/.test(patientId)) return null;
  const id = Number(patientId);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const patient = await repo.getPatient(id);
  if (!patient) return null;

  const [overviews, rows] = await Promise.all([
    repo.listPatientOverviews([id]),
    repo.listAppointments(
      clinicDateTimeToIso(shiftDate(today, 1), "00:00"),
      clinicDateTimeToIso(shiftDate(today, 22), "00:00"),
    ),
  ]);
  const appointments = rows.map((row) => appointmentView(row));
  for (let offset = 1; offset <= 21; offset++) {
    const date = shiftDate(today, offset);
    if (new Date(date).getUTCDay() === 0) continue;
    if (appointments.some((item) => item.patientId === id && item.date === date && item.status !== "cancelled")) continue;
    const slot = appointmentSlots(date, 90, appointments).find((item) => !item.busy);
    if (slot) return { patient: patientOption(patient, overviews[0]), date, time: slot.label };
  }
  return { patient: patientOption(patient, overviews[0]), date: today, time: "" };
}

function cleanQuery(value) {
  return String(value ?? "").replace(/[%_,()\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

export async function searchAppointmentPatients(query) {
  const term = cleanQuery(query);
  if (term.length < 2) return [];
  const digits = term.replace(/\D/g, "");
  const patients = await repo.searchPatients(term, digits);
  return patients.map((patient) => patientOption(patient, patient.overview));
}

function patientOption(patient, overview) {
  return {
    id: patient.id,
    patientNo: patient.patient_no,
    name: patient.full_name,
    phone: patient.phone,
    birthDate: patient.birth_date,
    address: patient.address,
    recordType: patient.record_type,
    referralSourceId: patient.referral_source_id,
    devices: overview?.devices ?? null,
    warrantyEnd: overview?.warranty_end ?? null,
    status: overview?.status ?? null,
    lastAppointment: overview?.last_appointment ?? null,
    nextAppointment: overview?.next_appointment ?? null,
  };
}

function positiveId(value, label) {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ValidationError(`${label} kaydını kontrol edin.`);
  return id;
}

function normalizedPhone(value, required) {
  const text = String(value ?? "").trim();
  if (!text) {
    if (required) throw new ValidationError("Yeni randevu adayı için telefon numarası girin.");
    return "";
  }
  const digits = text.replace(/\D/g, "");
  let number = text.startsWith("+") ? digits : digits.startsWith("00") ? digits.slice(2) : digits;
  if (!text.startsWith("+") && !digits.startsWith("00")) {
    if (number.length === 11 && number.startsWith("0")) number = `90${number.slice(1)}`;
    else if (number.length === 10) number = `90${number}`;
  }
  if (!/^[1-9]\d{7,14}$/.test(number)) {
    throw new ValidationError("Ülke koduyla birlikte geçerli bir telefon numarası girin.");
  }
  return `+${number}`;
}

function saveInput(input, appointmentId = null) {
  const patientId = positiveId(input.patientId, "Hasta");
  const patientName = String(input.patientName ?? "").trim().replace(/\s+/g, " ");
  if (!patientId && !patientName) throw new ValidationError("Hasta adını yazın veya kayıtlı hastayı seçin.");
  if (patientName.length > 120) throw new ValidationError("Hasta adı en fazla 120 karakter olabilir.");

  const patientPhone = normalizedPhone(input.phone, true);
  const kindId = positiveId(input.kindId, "Randevu türü");
  const durationMinutes = Number(input.duration);
  if (!DURATIONS.includes(durationMinutes)) throw new ValidationError("Süre 15, 30, 45, 60 veya 90 dakika olmalı.");
  const status = String(input.status ?? "waiting");
  if (!STATUSES.includes(status)) throw new ValidationError("Randevu durumunu kontrol edin.");
  const startsAt = clinicDateTimeToIso(input.date, input.time);
  if (!startsAt) throw new ValidationError("Tarih ve saati kontrol edin.");

  return {
    appointmentId: positiveId(appointmentId, "Randevu"),
    patientId,
    patientName,
    patientPhone,
    kindId,
    startsAt,
    durationMinutes,
    status,
    referralSourceId: positiveId(input.referralSourceId, "Kaynak"),
    notes: String(input.notes ?? "").trim().slice(0, 500) || null,
  };
}

export async function saveAppointment(input, appointmentId = null) {
  return repo.applyAppointmentAction("save", saveInput(input, appointmentId));
}

export async function setAttendance(id, status) {
  const appointmentId = positiveId(id, "Randevu");
  if (!["attended", "no_show"].includes(status)) throw new ValidationError("Katılım durumunu kontrol edin.");
  return repo.applyAppointmentAction("status", { appointmentId, status });
}

export async function cancelAppointment(id) {
  const appointmentId = positiveId(id, "Randevu");
  return repo.applyAppointmentAction("status", { appointmentId, status: "cancelled" });
}

function websiteRequestId(value) {
  if (typeof value !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new ValidationError("Randevu talebini kontrol edin.");
  }
  return value;
}

function newWebsiteManagementLink() {
  const token = randomBytes(32).toString("base64url");
  const site = new URL("/randevu-yonet", process.env.APPOINTMENT_SITE_URL || "https://www.selaleisitme.com");
  site.hash = `anahtar=${token}`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { managementUrl: site.href, tokenHash };
}

async function approveWebsiteAppointment(requestId, changeId, input) {
  const { managementUrl, tokenHash } = newWebsiteManagementLink();
  const result = await repo.reviewWebsiteAppointment(requestId, changeId, true, tokenHash, input);
  return { ...result, managementUrl };
}

export async function issueWebsiteManagementLink(id) {
  const appointmentId = positiveId(id, "Randevu");
  const { managementUrl, tokenHash } = newWebsiteManagementLink();
  if (!await repo.issueWebsiteManagementLink(appointmentId, tokenHash)) {
    throw new ValidationError("Bu randevu için bağlantı artık kullanılamıyor.");
  }
  return managementUrl;
}

export async function convertAppointmentRequest(requestId, input) {
  const id = websiteRequestId(requestId);
  const changeId = input.changeId == null ? null : websiteRequestId(input.changeId);
  const kindId = positiveId(input.kindId, "Randevu türü");
  const durationMinutes = Number(input.duration);
  if (!DURATIONS.includes(durationMinutes)) throw new ValidationError("Süre 15, 30, 45, 60 veya 90 dakika olmalı.");
  const startsAt = clinicDateTimeToIso(input.date, input.time);
  if (!startsAt) throw new ValidationError("Tarih ve saati kontrol edin.");
  return approveWebsiteAppointment(id, changeId, {
    kindId,
    startsAt,
    durationMinutes,
    notes: String(input.notes ?? "").trim().slice(0, 500) || null,
  });
}

function websiteRejectionReason(value) {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason || reason.length > 500) throw new ValidationError("Müşteriye gösterilecek açıklamayı girin (en fazla 500 karakter).");
  return reason;
}

export async function resolveAppointmentChange(requestId, changeId, approve, reason) {
  const request = websiteRequestId(requestId);
  const change = websiteRequestId(changeId);
  if (approve !== true) return repo.rejectWebsiteAppointment(request, change, websiteRejectionReason(reason));

  try {
    return await approveWebsiteAppointment(request, change);
  } catch (error) {
    if (error.code === "23P01" || (error.code === "23505" && error.message.includes("appointment_requests_slot_unique"))) {
      return { slotTaken: true };
    }
    throw error;
  }
}

export async function rejectAppointmentRequest(id, reason) {
  const requestId = websiteRequestId(id);
  return repo.rejectWebsiteAppointment(requestId, null, websiteRejectionReason(reason));
}

export async function getDueReminder(now = new Date()) {
  const settings = await repo.getReminderSettings();
  if (!settings.reminders_enabled) return null;

  const upcoming = await repo.listAppointmentsForReminders(
    now.toISOString(),
    new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString()
  );
  for (const appointment of upcoming) {
    const remaining = new Date(appointment.starts_at).getTime() - now.getTime();
    const due = REMINDER_SETTINGS.find(
      (reminder) => settings[reminder.setting] && remaining > 0 && remaining <= reminder.minutes * 60 * 1000
    );
    if (!due) continue;

    const claimed = await repo.claimReminder(appointment.id, due.key);
    if (!claimed) continue;
    return {
      appointmentId: appointment.id,
      patientId: appointment.patient_id,
      patientName: appointment.patients?.full_name ?? "Hasta",
      phone: appointment.patients?.phone ?? "",
      startsAt: appointment.starts_at,
      kindName: appointment.appointment_kinds?.name ?? "Randevu",
      offset: due.key,
      label: due.label,
    };
  }
  return null;
}

export async function recordReminderSent(appointmentId, offset) {
  const id = positiveId(appointmentId, "Randevu");
  if (!REMINDER_SETTINGS.some((reminder) => reminder.key === offset)) {
    throw new ValidationError("Hatırlatma zamanını kontrol edin.");
  }
  return repo.applyAppointmentAction("reminder", { appointmentId: id, offset });
}

export async function recordAppointmentContact(id, draftId) {
  if (typeof draftId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(draftId)) {
    throw new ValidationError("WhatsApp taslağını yeniden açın.");
  }
  return repo.applyAppointmentAction("contact", { appointmentId: positiveId(id, "Randevu"), draftId });
}

export async function undoAppointmentAction(id) {
  if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    throw new ValidationError("Geri alınacak işlemi kontrol edin.");
  }
  return repo.undoAppointmentAction(id);
}
