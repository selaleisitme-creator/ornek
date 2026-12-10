"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatPhone, splitPhone } from "@/lib/phone";
import { whatsappLink } from "@/lib/whatsapp";
import { useWhatsAppLink } from "@/modules/shared/ui/useWhatsAppLink";
import { useWhatsAppContact, WHATSAPP_CONTACT_RECORDED } from "@/modules/shared/ui/WhatsAppContact";
import ConfirmDialog from "@/modules/shared/ui/ConfirmDialog";
import PhoneInput from "@/modules/shared/ui/PhoneInput";
import { useToast } from "@/modules/shared/ui/Toast";
import { statusLabel } from "@/modules/hastalar/patientRules";
import {
  cancelAppointment,
  convertAppointmentRequest,
  findAppointmentDay,
  loadAppointmentPatientContext,
  listOpenAppointmentRequests,
  listAppointmentsForMonth,
  markAppointmentAttendance,
  rejectAppointmentRequest,
  resolveAppointmentChange,
  saveAppointment,
  searchAppointmentPatients,
  showAppointmentManagementLink,
} from "../server/actions";
import { appointmentSlots } from "../appointmentSchedule";
import { APPOINTMENT_REQUESTS_CHANGED } from "./appointmentRequestEvents";
import { APPOINTMENT_ACTION_UNDONE, useAppointmentToast } from "./useAppointmentToast";
import "./appointments.css";

const FILTERS = ["Tümü", "Bekliyor", "Geldi", "Gelmedi"];
const STATUS_LABELS = {
  waiting: "Bekliyor",
  attended: "Geldi",
  no_show: "Gelmedi",
  cancelled: "İptal edildi",
};
const STATUS_FILTERS = {
  "Tümü": null,
  "Bekliyor": "waiting",
  "Geldi": "attended",
  "Gelmedi": "no_show",
};
const DURATION_OPTIONS = [15, 30, 45, 60, 90];
const REQUEST_REFRESH_MS = 5_000;
const EMPTY_FORM = {
  patientId: "",
  patientName: "",
  phone: "",
  kindId: "",
  date: "",
  time: "09:00",
  duration: "90",
  status: "waiting",
  referralSourceId: "",
  notes: "",
};

function monthOf(date) {
  return String(date).slice(0, 7);
}

function clinicSlot(startsAt) {
  const [day, time] = formatDateTime(startsAt).split(" ");
  return { date: day.split(".").reverse().join("-"), time };
}

function openWhatsAppDraft(href, onOpen) {
  let tab;
  try {
    tab = window.open(href, "_blank");
    if (!tab || tab.closed) return false;
    tab.opener = null;
    onOpen();
    return true;
  } catch {
    tab?.close();
    return false;
  }
}

function todayInIstanbul() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function formatSelectedDate(value, options = {}) {
  if (!value) return "";
  return new Date(`${value}T12:00:00+03:00`).toLocaleDateString("tr-TR", {
    timeZone: "Europe/Istanbul",
    weekday: options.weekday ?? "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function fold(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i");
}

function initials(name) {
  return String(name ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toLocaleUpperCase("tr-TR") || "?";
}

function appointmentPhone(phone) {
  const text = String(phone ?? "").trim();
  const digits = text.replace(/\D/g, "");
  let value = text.startsWith("+") ? digits : digits.startsWith("00") ? digits.slice(2) : digits;
  if (!text.startsWith("+") && !digits.startsWith("00")) {
    if (value.length === 11 && value.startsWith("0")) value = `90${value.slice(1)}`;
    else if (value.length === 10) value = `90${value}`;
  }
  return /^[1-9]\d{7,14}$/.test(value) ? value : "";
}

function messageForAppointment(appointment) {
  const date = formatSelectedDate(appointment.date);
  return `Merhaba ${appointment.patientName}, ${date} saat ${appointment.time} için ${appointment.kindName} randevunuz bulunmaktadır. Değişiklik için lütfen bizimle iletişime geçin.`;
}

function appointmentLabel(appointment) {
  return `${appointment.patientName} · ${formatDate(appointment.date)} · ${appointment.time}`;
}

function AppointmentWhatsApp({ appointment, onOpen }) {
  const href = useWhatsAppLink(appointmentPhone(appointment.phone), appointment.patientName);
  if (!href) {
    return <button type="button" className="wa-btn" disabled title="Telefon numarası yok">WhatsApp’a git</button>;
  }
  return (
    <a
      className="wa-btn"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onOpen}
    >
      WhatsApp’a git
    </a>
  );
}

export default function AppointmentsClient({ initialData, suggestion, today, initialNow }) {
  const toast = useToast();
  const appointmentToast = useAppointmentToast();
  const queueContact = useWhatsAppContact();
  const [appointments, setAppointments] = useState(initialData.appointments ?? []);
  const [requests, setRequests] = useState(initialData.requests ?? []);
  const [kinds] = useState(initialData.kinds ?? []);
  const [sources] = useState(initialData.sources ?? []);
  const [selectedDate, setSelectedDate] = useState(suggestion?.date ?? today);
  const [calendarMonth, setCalendarMonth] = useState(monthOf(suggestion?.date ?? today));
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [filter, setFilter] = useState("Tümü");
  const [search, setSearch] = useState("");
  const [loadingMonth, setLoadingMonth] = useState(false);
  const [findingDay, setFindingDay] = useState(false);
  const [now, setNow] = useState(initialNow);
  const selectedMonth = monthOf(selectedDate);
  const [modalOpen, setModalOpen] = useState(Boolean(suggestion));
  const [formError, setFormError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [requestToConvert, setRequestToConvert] = useState(null);
  const [requestToReject, setRequestToReject] = useState(null);
  const [changeReview, setChangeReview] = useState(null);
  const [reviewingChange, setReviewingChange] = useState(false);
  const [changeError, setChangeError] = useState(null);
  const [changeSlotTaken, setChangeSlotTaken] = useState(false);
  const [rejectingRequest, setRejectingRequest] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [form, setForm] = useState(() => suggestion ? {
    ...EMPTY_FORM,
    patientId: String(suggestion.patient.id),
    patientName: suggestion.patient.name,
    phone: suggestion.patient.phone ?? "",
    kindId: String(kinds.find((kind) => kind.key === "checkup")?.id ?? kinds[0]?.id ?? ""),
    date: suggestion.date,
    time: suggestion.time,
    referralSourceId: String(suggestion.patient.referralSourceId ?? ""),
    notes: "Adaptasyon kontrolü",
  } : EMPTY_FORM);
  const [selectedPatient, setSelectedPatient] = useState(suggestion?.patient ?? null);
  const [patientQuery, setPatientQuery] = useState(suggestion?.patient.name ?? "");
  const [patientOptions, setPatientOptions] = useState([]);
  const [phoneInputKey, setPhoneInputKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [expandedPatientId, setExpandedPatientId] = useState(null);
  const [patientInfo, setPatientInfo] = useState(null);
  const [modalPatientId, setModalPatientId] = useState(0);
  const loadedMonths = useRef(new Set([monthOf(today)]));
  const loadingMonths = useRef(new Set());
  const calendarRef = useRef(null);

  const loadMonth = useCallback(async (month) => {
    if (loadedMonths.current.has(month) || loadingMonths.current.has(month)) return;
    loadingMonths.current.add(month);
    setLoadingMonth(true);
    const result = await listAppointmentsForMonth(month);
    loadingMonths.current.delete(month);
    if (!result?.ok) {
      toast(result?.error ?? "Randevular yüklenemedi.", "error");
      setLoadingMonth(false);
      return;
    }
    loadedMonths.current.add(month);
    setAppointments((current) => [
      ...current.filter((appointment) => monthOf(appointment.date) !== month),
      ...(result.data ?? []),
    ]);
    setLoadingMonth(false);
  }, [toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => loadMonth(calendarMonth), 0);
    return () => window.clearTimeout(timer);
  }, [calendarMonth, loadMonth]);

  useEffect(() => {
    if (!modalOpen || !form.date) return undefined;
    const timer = window.setTimeout(() => loadMonth(monthOf(form.date)), 0);
    return () => window.clearTimeout(timer);
  }, [modalOpen, form.date, loadMonth]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let refreshAgain = false;

    async function refreshRequests(force = false) {
      if (document.hidden && !force) return;
      if (inFlight) {
        refreshAgain ||= force;
        return;
      }
      inFlight = true;
      try {
        const result = await listOpenAppointmentRequests();
        if (active && !refreshAgain && result?.ok) setRequests(result.data);
      } catch {
        // Keep the current cards when the connection drops.
      } finally {
        inFlight = false;
        if (active && refreshAgain) {
          refreshAgain = false;
          void refreshRequests(true);
        }
      }
    }

    const refreshWhenVisible = () => void refreshRequests();
    const refreshAfterAction = () => void refreshRequests(true);
    const timer = window.setInterval(refreshWhenVisible, REQUEST_REFRESH_MS);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener(APPOINTMENT_REQUESTS_CHANGED, refreshAfterAction);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener(APPOINTMENT_REQUESTS_CHANGED, refreshAfterAction);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let loading = false;
    async function refreshSchedule() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const monthResult = await listAppointmentsForMonth(selectedMonth);
        if (active && monthResult?.ok) {
          const latestById = new Map(monthResult.data.map((appointment) => [appointment.id, appointment]));
          setAppointments((current) => current.map((appointment) => {
            const latest = latestById.get(appointment.id);
            if (!latest) return appointment;
            const statusChanged = appointment.status === "waiting" && ["no_show", "cancelled"].includes(latest.status);
            const newerContact = latest.whatsAppContactAt && (!appointment.whatsAppContactAt
              || Date.parse(latest.whatsAppContactAt) > Date.parse(appointment.whatsAppContactAt));
            if (!statusChanged && !newerContact) return appointment;
            return {
              ...appointment,
              ...(statusChanged ? { status: latest.status, statusLabel: latest.statusLabel, cancelledAt: latest.cancelledAt, customerCancelled: latest.customerCancelled } : {}),
              whatsAppContactAt: newerContact ? latest.whatsAppContactAt : appointment.whatsAppContactAt,
            };
          }));
        }
      } catch {
        // Retry on the next scheduled refresh if the connection drops.
      } finally {
        loading = false;
      }
    }
    const timer = window.setInterval(refreshSchedule, 60_000);
    document.addEventListener("visibilitychange", refreshSchedule);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshSchedule);
    };
  }, [selectedMonth]);

  useEffect(() => {
    if (!calendarOpen) return undefined;
    function closeOutside(event) {
      if (!calendarRef.current?.contains(event.target)) setCalendarOpen(false);
    }
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [calendarOpen]);

  useEffect(() => {
    if (!modalOpen || requestToConvert || patientQuery.trim().length < 2) return undefined;
    const timer = window.setTimeout(async () => {
      const result = await searchAppointmentPatients(patientQuery);
      if (!result?.ok) {
        toast(result?.error ?? "Hasta kayıtları aranamadı.", "error");
        return;
      }
      setPatientOptions(result.data ?? []);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [modalOpen, requestToConvert, patientQuery, toast]);

  useEffect(() => {
    if (!modalOpen) return undefined;
    function closeOnEscape(event) {
      if (event.key === "Escape") setModalOpen(false);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [modalOpen]);

  const appointmentsForDay = useMemo(
    () => appointments.filter((appointment) => appointment.date === selectedDate),
    [appointments, selectedDate]
  );

  const stats = useMemo(() => ({
    today: appointmentsForDay.filter((appointment) => appointment.status !== "cancelled").length,
    waiting: appointmentsForDay.filter((appointment) => appointment.status === "waiting").length,
    attended: appointmentsForDay.filter((appointment) => appointment.status === "attended").length,
    noShow: appointmentsForDay.filter((appointment) => appointment.status === "no_show").length,
  }), [appointmentsForDay]);

  const filtered = useMemo(() => {
    const rawQuery = search.trim();
    const query = fold(rawQuery);
    const phoneQuery = rawQuery.replace(/\D/g, "");
    return appointmentsForDay
      .filter((appointment) => {
        const status = STATUS_FILTERS[filter];
        const matchesStatus = status === null || appointment.status === status;
        const haystack = fold([
          appointment.patientName,
          appointment.phone,
          appointment.kindName,
          appointment.notes,
        ].join(" "));
        const matchesSearch = !query ||
          haystack.includes(query) ||
          (phoneQuery && appointment.phone.replace(/\D/g, "").includes(phoneQuery));
        return matchesStatus && matchesSearch;
      })
      .sort((a, b) => a.time.localeCompare(b.time) || Number(a.id) - Number(b.id));
  }, [appointmentsForDay, filter, search]);

  const markedDays = useMemo(
    () => new Set(appointments.filter((appointment) => appointment.status !== "cancelled").map((appointment) => appointment.date)),
    [appointments]
  );

  const freeSlots = useMemo(
    () => appointmentSlots(form.date, Number(form.duration) || 30, appointments, editing?.id),
    [appointments, editing, form.date, form.duration],
  );

  const dayAgenda = filtered.filter((appointment) => appointment.status !== "cancelled");

  function setFormValue(key, value) {
    if (formError) setFormError(null);
    setForm((current) => ({ ...current, [key]: value }));
  }

  function openPatientInfo(appointment) {
    setPatientInfo({
      name: appointment.patientName,
      phone: appointment.phone,
      birthDate: appointment.birthDate,
      address: appointment.address,
      recordType: appointment.patientRecordType,
      devices: appointment.devices,
      warrantyEnd: appointment.warrantyEnd,
      status: appointment.patientStatus,
      lastAppointment: appointment.lastAppointment,
      nextAppointment: appointment.nextAppointment,
    });
  }

  function openAppointmentModal(appointment = null, request = null) {
    setFormError(null);
    setEditing(appointment);
    setRequestToConvert(request);
    setSelectedPatient(appointment ? {
      id: appointment.patientId,
      name: appointment.patientName,
      phone: appointment.phone,
      birthDate: appointment.birthDate,
      address: appointment.address,
      recordType: appointment.patientRecordType,
      referralSourceId: appointment.patientReferralSourceId,
      devices: appointment.devices,
      warrantyEnd: appointment.warrantyEnd,
      status: appointment.patientStatus,
      lastAppointment: appointment.lastAppointment,
      nextAppointment: appointment.nextAppointment,
    } : null);
    setPatientQuery(appointment?.patientName ?? request?.full_name ?? "");
    const proposedSlot = request?.change && clinicSlot(request.change.proposed_starts_at);
    setForm({
      patientId: appointment?.patientId ? String(appointment.patientId) : "",
      patientName: appointment?.patientName ?? request?.full_name ?? "",
      phone: appointment?.phone ?? request?.phone ?? "",
      kindId: String(appointment?.kindId ?? kinds[0]?.id ?? ""),
      date: appointment?.date ?? proposedSlot?.date ?? request?.appointment_date ?? selectedDate,
      time: appointment?.time ?? proposedSlot?.time ?? request?.appointment_time?.slice(0, 5) ?? "09:00",
      duration: String(appointment?.duration ?? (request ? 30 : 90)),
      status: appointment?.status ?? "waiting",
      referralSourceId: String(
        appointment
          ? appointment.patientReferralSourceId ?? appointment.sourceId ?? ""
          : request
            ? sources.find((source) => source.name === "Web sitesi")?.id ??
              sources.find((source) => source.name === "Uygulama")?.id ?? ""
            : sources.find((source) => source.name === "Uygulama")?.id ?? ""
      ),
      notes: appointment?.notes ?? "",
    });
    setPhoneInputKey((key) => key + 1);
    setPatientOptions([]);
    setModalPatientId((key) => key + 1);
    setModalOpen(true);
  }

  function choosePatient(patient) {
    setFormError(null);
    setSelectedPatient(patient);
    setPatientQuery(patient.name);
    setPatientOptions([]);
    setForm((current) => ({
      ...current,
      patientId: String(patient.id),
      patientName: patient.name,
      phone: patient.phone ?? "",
      referralSourceId: patient.referralSourceId ? String(patient.referralSourceId) : "",
    }));
    setPhoneInputKey((key) => key + 1);
  }

  function handlePatientName(value) {
    setFormError(null);
    setPatientQuery(value);
    setPatientOptions([]);
    setForm((current) => ({
      ...current,
      patientName: value,
      patientId: selectedPatient && selectedPatient.name === value ? String(selectedPatient.id) : "",
      referralSourceId: selectedPatient && selectedPatient.name === value
        ? String(selectedPatient.referralSourceId ?? "")
        : selectedPatient
          ? String(sources.find((source) => source.name === "Uygulama")?.id ?? "")
          : current.referralSourceId,
    }));
    if (selectedPatient && selectedPatient.name !== value) setSelectedPatient(null);
  }

  const reloadMonth = useCallback(async (month) => {
    loadedMonths.current.delete(month);
    loadingMonths.current.delete(month);
    const result = await listAppointmentsForMonth(month);
    if (!result?.ok) {
      toast(result?.error ?? "Randevular yenilenemedi.", "error");
      return false;
    }
    loadedMonths.current.add(month);
    setAppointments((current) => [
      ...current.filter((appointment) => monthOf(appointment.date) !== month),
      ...(result.data ?? []),
    ]);
    return true;
  }, [toast]);

  useEffect(() => {
    async function handleUndo({ detail }) {
      const months = new Set([selectedMonth, ...detail.dates.filter(Boolean).map(monthOf)]);
      try {
        await Promise.all([...months].map(reloadMonth));
      } catch {
        toast("Randevular yenilenemedi.", "error");
      }
    }
    window.addEventListener(APPOINTMENT_ACTION_UNDONE, handleUndo);
    function handleContact({ detail }) {
      const { id, date, contactedAt } = detail;
      if (!contactedAt) {
        if (date) void reloadMonth(monthOf(date)).catch(() => toast("Randevular yenilenemedi.", "error"));
        return;
      }
      setAppointments((current) => current.map((appointment) => (
        Number(appointment.id) === id && (!appointment.whatsAppContactAt || Date.parse(contactedAt) > Date.parse(appointment.whatsAppContactAt))
          ? { ...appointment, whatsAppContactAt: contactedAt } : appointment
      )));
    }
    window.addEventListener(WHATSAPP_CONTACT_RECORDED, handleContact);
    return () => {
      window.removeEventListener(APPOINTMENT_ACTION_UNDONE, handleUndo);
      window.removeEventListener(WHATSAPP_CONTACT_RECORDED, handleContact);
    };
  }, [reloadMonth, selectedMonth, toast]);

  async function submitAppointment(event) {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    if (!form.patientId && !form.phone) {
      setFormError("Yeni randevu adayı için telefon numarası girin.");
      return;
    }
    if (["waiting", "attended"].includes(form.status)) {
      const [hour, minute] = form.time.split(":").map(Number);
      const start = hour * 60 + minute;
      const end = start + Number(form.duration);
      const clashes = appointments.some((appointment) => {
        if (
          appointment.date !== form.date ||
          String(appointment.id) === String(editing?.id ?? "") ||
          !["waiting", "attended"].includes(appointment.status)
        ) return false;
        const [busyHour, busyMinute] = appointment.time.split(":").map(Number);
        const busyStart = busyHour * 60 + busyMinute;
        const busyEnd = busyStart + appointment.duration;
        return start < busyEnd && end > busyStart;
      });
      if (clashes) {
        setFormError("Bu saatte başka bir randevu var.");
        return;
      }
    }
    const input = {
      patientId: form.patientId || null,
      patientName: form.patientName,
      phone: form.phone,
      kindId: form.kindId,
      date: form.date,
      time: form.time,
      duration: form.duration,
      status: form.status,
      referralSourceId: form.referralSourceId || null,
      notes: form.notes,
    };
    const appointment = {
      patientName: input.patientName,
      phone: requestToConvert?.phone ?? (input.phone || selectedPatient?.phone),
      date: input.date,
      time: input.time,
      kindName: kinds.find((kind) => String(kind.id) === String(input.kindId))?.name ?? "Randevu",
    };
    setSaving(true);
    let result;
    try {
      result = requestToConvert
        ? await convertAppointmentRequest(requestToConvert.id, { ...input, changeId: requestToConvert.change?.change_id })
        : await saveAppointment(input, editing?.id ?? null);
    } catch {
      result = null;
    } finally {
      setSaving(false);
    }

    if (!result?.ok) {
      setFormError(result?.error ?? "Randevu kaydedilemedi.");
      return;
    }

    const changedTime = editing && (editing.date !== form.date || editing.time !== form.time);
    setSelectedDate(form.date);
    setCalendarMonth(monthOf(form.date));
    setModalOpen(false);
    const appointmentId = result.data.appointmentId;
    const confirmationLink = requestToConvert ? websiteWhatsAppDraft(result.data, Boolean(requestToConvert.change))
      : (!editing && input.status === "waiting") ? whatsappLink(appointmentPhone(appointment.phone), messageForAppointment(appointment), {
        web: !window.matchMedia("(pointer: coarse)").matches,
      }) : null;
    const confirmDraft = () => queueContact({
      id: appointmentId, kind: "appointment", date: input.date, name: input.patientName,
    });
    const opened = confirmationLink && openWhatsAppDraft(confirmationLink, confirmDraft);
    if (requestToConvert) {
      setRequests((current) => current.filter((request) => request.id !== requestToConvert.id));
      window.dispatchEvent(new Event(APPOINTMENT_REQUESTS_CHANGED));
    }
    if (!editing || changedTime) {
      setFilter("Tümü");
      setSearch("");
    }
    const title = requestToConvert ? "Randevu onaylandı" : editing ? "Randevu güncellendi" : "Randevu oluşturuldu";
    const updateLink = changedTime && input.status !== "cancelled" ? whatsappLink(
      appointmentPhone(appointment.phone), messageForAppointment(appointment),
      { web: !window.matchMedia("(pointer: coarse)").matches },
    ) : null;
    const href = !opened ? confirmationLink || updateLink : null;
    const label = appointmentLabel(appointment);
    const detail = requestToConvert ? `${label}. Randevu kaldırılacak ve web talebi tekrar onay bekleyecek.`
      : editing ? `${label}. Randevu önceki bilgilerine dönecek.`
        : `${label}. Oluşturulan randevu kaldırılacak.`;
    appointmentToast(`${title} · ${label}`, result.data, {
      detail, dates: [input.date, editing?.date], clearDraft: !editing,
      link: href && { href, onOpen: confirmDraft },
    });
    const monthsToReload = new Set([monthOf(form.date)]);
    if (editing) monthsToReload.add(monthOf(editing.date));
    await Promise.all([...monthsToReload].map(reloadMonth));
  }

  function websiteWhatsAppDraft(booking, changed) {
    const slot = clinicSlot(booking.startsAt);
    const title = changed ? "Randevu değişikliğiniz onaylandı." : "Randevunuz onaylandı.";
    return whatsappLink(appointmentPhone(booking.phone),
      `Merhaba, ${title}\n${formatSelectedDate(slot.date)} · ${slot.time}\nRandevunuzu görüntülemek, değiştirmek veya iptal etmek için:\n${booking.managementUrl}\nŞelale İşitme`,
      { web: !window.matchMedia("(pointer: coarse)").matches });
  }

  function openChangeReview(request, approve) {
    setChangeError(null);
    setChangeSlotTaken(false);
    setRejectionReason("");
    setChangeReview({ request, approve });
  }

  async function confirmChangeReview() {
    if (!changeReview || reviewingChange) return;
    const { request, approve } = changeReview;
    const change = request.change;
    setReviewingChange(true);
    setChangeError(null);
    try {
      const result = await resolveAppointmentChange(request.id, change.change_id, approve, rejectionReason);
      if (!result?.ok) {
        setChangeError(result?.error ?? "Değişiklik talebi işlenemedi.");
        return;
      }
      if (result.data?.slotTaken) {
        setChangeSlotTaken(true);
        setChangeError("İstenen saat dolu. Mevcut tarih ve saat geçerli. Talebi reddedip müşteriden başka bir saat seçmesini isteyebilirsiniz.");
        return;
      }
      setChangeReview(null);
      setRequests((current) => current.flatMap((item) => item.id !== request.id ? [item]
        : item.change?.appointment_id ? [] : [{ ...item, change: null }]));
      window.dispatchEvent(new Event(APPOINTMENT_REQUESTS_CHANGED));
      if (!approve) {
        const slot = clinicSlot(change.original_starts_at);
        const bookingStatus = change.appointment_id
          ? "Mevcut randevunuz aynı tarih ve saatte geçerlidir."
          : "İlk randevu talebiniz aynı tarih ve saat için onay bekliyor.";
        const href = whatsappLink(appointmentPhone(request.phone),
          `Merhaba, randevu değişikliği talebiniz onaylanmadı. ${bookingStatus}\n${formatSelectedDate(slot.date)} · ${slot.time}\nAçıklama: ${rejectionReason.trim()}\nŞelale İşitme`,
          { web: !window.matchMedia("(pointer: coarse)").matches });
        const onOpen = () => {
          if (change.appointment_id) queueContact({
            id: change.appointment_id, kind: "appointment", date: slot.date, name: request.full_name, eventKey: change.change_id,
          });
        };
        const opened = href && openWhatsAppDraft(href, onOpen);
        appointmentToast("Değişiklik talebi reddedildi. Mevcut tarih ve saat korundu.", null, {
          link: !opened && href ? { href, onOpen } : null,
        });
        return;
      }
      const booking = result.data;
      const slot = clinicSlot(booking.startsAt);
      const confirmDraft = () => queueContact({
        id: booking.appointmentId, kind: "appointment", date: slot.date, name: booking.patientName, eventKey: change.change_id,
      });
      const href = websiteWhatsAppDraft(booking, true);
      const opened = href && openWhatsAppDraft(href, confirmDraft);
      appointmentToast("Randevu değişikliği onaylandı.", booking, { link: !opened && href ? { href, onOpen: confirmDraft } : null });
      setSelectedDate(slot.date);
      setCalendarMonth(monthOf(slot.date));
      await Promise.all([...new Set([monthOf(slot.date), monthOf(clinicSlot(change.original_starts_at).date)])].map(reloadMonth));
    } catch {
      setChangeError("Değişiklik talebi işlenemedi.");
    } finally {
      setReviewingChange(false);
    }
  }

  async function updateAttendance(appointment, status) {
    const result = await markAppointmentAttendance(appointment.id, status);
    if (!result?.ok) {
      toast(result?.error ?? "Katılım durumu güncellenemedi.", "error");
      return;
    }
    setAppointments((current) => current.map((item) => (
      String(item.id) === String(appointment.id) ? { ...item, status, statusLabel: STATUS_LABELS[status] } : item
    )));
    const message = status === "attended" ? "Hasta geldi olarak kaydedildi." : "Gelmedi olarak kaydedildi.";
    appointmentToast(message, result.data, {
      detail: `${appointmentLabel(appointment)}. “${STATUS_LABELS[status]}” kaydı geri alınacak ve önceki durum geri yüklenecek.`,
      dates: [appointment.date],
    });
  }

  async function cancel(appointment) {
    if (!window.confirm(`${appointment.patientName} adlı hastanın randevusu silinmez; iptal edilecek. Devam edilsin mi?`)) return;
    const result = await cancelAppointment(appointment.id);
    if (!result?.ok) {
      toast(result?.error ?? "Randevu iptal edilemedi.", "error");
      return;
    }
    setAppointments((current) => current.map((item) => (
      String(item.id) === String(appointment.id)
        ? { ...item, status: "cancelled", statusLabel: STATUS_LABELS.cancelled }
        : item
    )));
    setModalOpen(false);
    appointmentToast("Randevu iptal edildi.", result.data, {
      detail: `${appointmentLabel(appointment)}. İptal geri alınacak ve randevunun önceki durumu geri yüklenecek.`,
      dates: [appointment.date],
    });
  }

  async function confirmRejectRequest() {
    if (!requestToReject || rejectingRequest) return;
    const { id } = requestToReject;
    setRejectingRequest(true);
    try {
      const result = await rejectAppointmentRequest(id, rejectionReason);
      if (!result?.ok) {
        toast(result?.error ?? "Talep reddedilemedi.", "error");
        return;
      }
      setRequests((current) => current.filter((item) => item.id !== id));
      window.dispatchEvent(new Event(APPOINTMENT_REQUESTS_CHANGED));
      setRequestToReject(null);
      appointmentToast("Web talebi reddedildi.", result.data, {
        detail: `${requestToReject.full_name} · ${formatDate(requestToReject.appointment_date)} · ${requestToReject.appointment_time.slice(0, 5)}. Talep tekrar onay bekleyecek.`,
      });
    } catch {
      toast("Talep reddedilemedi.", "error");
    } finally {
      setRejectingRequest(false);
    }
  }

  async function jumpToBookedDay(date, direction, includeDate = false) {
    setFindingDay(true);
    try {
      const result = await findAppointmentDay(date, direction, includeDate);
      if (!result?.ok) {
        toast(result?.error ?? "Randevulu gün bulunamadı.", "error");
      } else if (result.data || includeDate) {
        selectCalendarDate(result.data ?? date);
      } else {
        toast("Bu yönde başka randevulu gün yok.");
      }
    } catch {
      toast("Takvim güncellenemedi.", "error");
    } finally {
      setFindingDay(false);
    }
  }

  function moveMonth(amount) {
    const [year, month] = calendarMonth.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1 + amount, 1));
    const next = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    setCalendarMonth(next);
  }

  function selectCalendarDate(date) {
    setSelectedDate(date);
    setCalendarMonth(monthOf(date));
    setCalendarOpen(false);
  }

  function renderCalendar() {
    const [year, month] = calendarMonth.split("-").map(Number);
    const first = new Date(Date.UTC(year, month - 1, 1));
    const offset = (first.getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthLabel = first.toLocaleDateString("tr-TR", { month: "long", year: "numeric", timeZone: "UTC" });
    return (
      <div className="calendar-popover" hidden={!calendarOpen}>
        <div className="calendar-head">
          <button type="button" aria-label="Önceki ay" onClick={() => moveMonth(-1)}>‹</button>
          <strong>{monthLabel}</strong>
          <button type="button" aria-label="Sonraki ay" onClick={() => moveMonth(1)}>›</button>
        </div>
        <div className="calendar-weekdays">
          {["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"].map((day) => <span key={day}>{day}</span>)}
        </div>
        <div className="calendar-days">
          {Array.from({ length: offset }, (_, index) => <span className="cal-day blank" aria-hidden="true" key={`blank-${index}`} />)}
          {Array.from({ length: days }, (_, index) => {
            const date = `${calendarMonth}-${String(index + 1).padStart(2, "0")}`;
            const marked = markedDays.has(date);
            const classes = ["cal-day"];
            if (marked) classes.push("has-appointments");
            if (date === selectedDate) classes.push("selected");
            if (date === today) classes.push("today");
            return (
              <button
                type="button"
                key={date}
                className={classes.join(" ")}
                aria-label={`${formatSelectedDate(date)}${marked ? " · Randevu var" : ""}`}
                onClick={() => selectCalendarDate(date)}
              >
                {index + 1}{marked && <i aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        <div className="calendar-legend"><i /> Randevu bulunan gün</div>
      </div>
    );
  }

  const visibleRequests = requests.filter((request) => Date.parse(request.requested_at) > now);

  return (
    <main className="appointments-page app">
      <header className="top">
        <div>
          <div className="eyebrow">SELALE İŞİTME · HASTA YÖNETİMİ</div>
          <h1>Randevular</h1>
          <p>Günlük planı düzenleyin, randevuları takip edin ve durumlarını güncelleyin.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => openAppointmentModal()}>
            ＋ Randevu oluştur
          </button>
        </div>
      </header>

      {visibleRequests.length > 0 && (
        <section className="request-ribbon" aria-label="Web sitesi randevu talepleri">
          <div className="request-ribbon-head">
            <div><strong>Web sitesi talepleri</strong><span>{visibleRequests.length} onay bekliyor</span></div>
          </div>
          <div className="request-ribbon-items">
            {visibleRequests.map((request) => (
              <article className="request-ribbon-item" key={request.id}>
                <div>
                  <strong>{request.full_name}</strong>
                  {request.change ? (
                    <>
                      <span>{formatPhone(request.phone)} · Değişiklik talebi</span>
                      <span>Mevcut saat: {formatDateTime(request.change.original_starts_at)}</span>
                      <span>İstenen saat: {formatDateTime(request.change.proposed_starts_at)}</span>
                      {request.change.note && <span>Müşteri notu: {request.change.note}</span>}
                    </>
                  ) : <span>{formatPhone(request.phone)} · {request.appointment_date} {request.appointment_time?.slice(0, 5)}</span>}
                </div>
                {request.change ? (
                  <div className="request-ribbon-actions">
                    {request.change.appointment_id ? (
                      <button type="button" className="btn primary" onClick={() => openChangeReview(request, true)}>Değişikliği onayla</button>
                    ) : (
                      <button type="button" className="btn primary" onClick={() => openAppointmentModal(null, request)}>Değişikliği incele</button>
                    )}
                    <button type="button" className="btn" onClick={() => openChangeReview(request, false)}>Değişikliği reddet</button>
                  </div>
                ) : (
                  <div className="request-ribbon-actions">
                    <button type="button" className="btn primary" onClick={() => openAppointmentModal(null, request)}>Randevuya çevir</button>
                    <button type="button" className="btn" onClick={() => { setRejectionReason(""); setRequestToReject(request); }} disabled={rejectingRequest}>Reddet</button>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}
      <ConfirmDialog
        open={Boolean(changeReview)}
        title={changeReview?.approve ? "Randevu değişikliğini onayla" : "Randevu değişikliğini reddet"}
        message={changeReview?.approve
          ? `Yeni randevu saati ${formatDateTime(changeReview.request.change.proposed_starts_at)} olarak kaydedilecek.`
          : "Mevcut randevu tarihi ve saati geçerli kalacak."}
        confirmLabel={changeSlotTaken ? "Reddetmeye geç" : changeReview?.approve ? "Onayla" : "Reddet"}
        danger={changeSlotTaken || !changeReview?.approve}
        error={changeError}
        busy={reviewingChange}
        confirmDisabled={!changeReview?.approve && !rejectionReason.trim()}
        onConfirm={changeSlotTaken ? () => openChangeReview(changeReview.request, false) : confirmChangeReview}
        onCancel={() => setChangeReview(null)}
      >
        {changeReview && !changeReview.approve && (
          <RejectionReason value={rejectionReason} onChange={setRejectionReason} disabled={reviewingChange} />
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(requestToReject)}
        title="Randevu talebini reddet"
        message={requestToReject ? `${requestToReject.full_name} adlı kişinin randevu talebi reddedilecek.` : ""}
        confirmLabel="Talebi reddet"
        danger
        busy={rejectingRequest}
        confirmDisabled={!rejectionReason.trim()}
        onConfirm={confirmRejectRequest}
        onCancel={() => setRequestToReject(null)}
      >
        {requestToReject && <RejectionReason value={rejectionReason} onChange={setRejectionReason} disabled={rejectingRequest} />}
      </ConfirmDialog>
      {patientInfo && (
        <div className="overlay show" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPatientInfo(null);
        }}>
          <section className="modal patient-info-modal" role="dialog" aria-modal="true" aria-labelledby="patient-info-title">
            <div className="modal-head">
              <div><h2 id="patient-info-title">Hasta bilgileri</h2><p>{patientInfo.name}</p></div>
              <button type="button" className="close" aria-label="Kapat" onClick={() => setPatientInfo(null)}>×</button>
            </div>
            <PatientContext patient={patientInfo} />
            <div className="appointment-inline-grid">
              <div><small>Telefon</small><b>{formatPhone(patientInfo.phone)}</b></div>
              <div><small>Doğum tarihi</small><b>{patientInfo.birthDate ?? "Kayıtlı değil"}</b></div>
              <div><small>Adres</small><b>{patientInfo.address ?? "Kayıtlı değil"}</b></div>
              <div><small>Kayıt türü</small><b>{patientInfo.recordType === "candidate" ? "Randevu adayı" : "Kayıtlı hasta"}</b></div>
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setPatientInfo(null)}>Kapat</button></div>
          </section>
        </div>
      )}

      <section className="stats">
        <StatCard icon="◷" label="Bugünkü randevular" number={stats.today} hint="Seçili gün için" />
        <StatCard icon="◌" label="Bekliyor" number={stats.waiting} hint="Katılım durumu bekleniyor" />
        <StatCard icon="✓" label="Geldi" number={stats.attended} hint="Katılım kaydedildi" />
        <StatCard icon="×" label="Gelmedi" number={stats.noShow} hint="Katılım kaydedildi" />
      </section>

      <section className="panel">
        <div className="toolbar appointment-toolbar">
          <div className="filters" role="group" aria-label="Randevu durumuna göre filtrele">
            {FILTERS.map((label) => (
              <button
                type="button"
                className={`chip${filter === label ? " active" : ""}`}
                aria-pressed={filter === label}
                key={label}
                onClick={() => setFilter(label)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="search">
            <span className="ui-visually-hidden">Randevularda ara</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Hasta, telefon veya randevu türü ara..."
              aria-label="Randevularda ara"
            />
          </label>
        </div>

        <div className="datebar" ref={calendarRef}>
          <button className="btn" type="button" disabled={findingDay} aria-label="Önceki randevulu gün" onClick={() => jumpToBookedDay(selectedDate, "backward")}>‹</button>
          <button className="btn" type="button" disabled={findingDay} onClick={() => jumpToBookedDay(todayInIstanbul(), "forward", true)}>Bugün</button>
          <button className="btn" type="button" disabled={findingDay} aria-label="Sonraki randevulu gün" onClick={() => jumpToBookedDay(selectedDate, "forward")}>›</button>
          <button
            className="btn calendar-toggle"
            type="button"
            aria-label="Takvimi aç"
            aria-expanded={calendarOpen}
            onClick={() => {
              setCalendarMonth(monthOf(selectedDate));
              setCalendarOpen((open) => !open);
            }}
          >
            <CalendarIcon />
          </button>
          <strong>{formatSelectedDate(selectedDate)}</strong>
          <span className="spacer" />
          <span className="small">{filtered.length} randevu gösteriliyor</span>
          {renderCalendar()}
        </div>

        <div className="calendar-grid">
          <div>
            <div className="section-head"><h2>Randevu listesi</h2><span className="small">Saat sırasına göre</span></div>
            {loadingMonth ? (
              <div className="empty">Randevular yükleniyor…</div>
            ) : (
              <div className="table-wrap">
                {filtered.length === 0 ? (
                  <div className="empty">
                    Bu tarih ve filtre için randevu bulunamadı.
                    <br />
                    <button className="btn soft" type="button" onClick={() => openAppointmentModal()}>＋ Randevu ekle</button>
                  </div>
                ) : (
                  <table role="table">
                    <thead role="rowgroup">
                      <tr role="row">
                        <th scope="col" role="columnheader">Saat</th>
                        <th scope="col" role="columnheader">Hasta</th>
                        <th scope="col" role="columnheader">Tür</th>
                        <th scope="col" role="columnheader">Durum</th>
                        <th scope="col" role="columnheader">Katılım / işlem</th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {filtered.map((appointment) => (
                        <AppointmentRow
                          key={appointment.id}
                          appointment={appointment}
                          expanded={String(expandedPatientId) === String(appointment.id)}
                          onToggleDetails={() => setExpandedPatientId((id) => (
                            String(id) === String(appointment.id) ? null : appointment.id
                          ))}
                          onOpen={() => openAppointmentModal(appointment)}
                          onAttendance={(status) => updateAttendance(appointment, status)}
                        />
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>

          <div>
            <div className="section-head"><h2>Günün akışı</h2><span className="small">Ajanda</span></div>
            <div className="agenda">
              {dayAgenda.length === 0 ? <div className="empty">Bu gün için randevu yok.</div> : dayAgenda.map((appointment) => (
                <div className="agenda-item" key={appointment.id}>
                  <div className="agenda-time">{appointment.time}</div>
                  <div className={`rail${appointment.status === "waiting" ? " amber" : ""}`} />
                  <div className="agenda-content">
                    <b><button type="button" className="patient patient-link" onClick={() => openPatientInfo(appointment)}>{appointment.patientName}</button></b>
                    <div className="small">{appointment.kindName} · {STATUS_LABELS[appointment.status]}</div>
                    <WhatsAppContactStatus value={appointment.whatsAppContactAt} />
                    <AppointmentWhatsApp
                      appointment={appointment}
                      onOpen={() => queueContact({
                        id: appointment.id, kind: "appointment", date: appointment.date, name: appointment.patientName,
                      })}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {modalOpen && (
        <div className="overlay show" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setModalOpen(false);
        }}>
          <section className="modal appointment-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <div className="modal-head">
              <div>
                <h2 id="modal-title">{editing ? "Randevuyu düzenle" : requestToConvert ? "Talebi randevuya çevir" : "Yeni randevu"}</h2>
                <p>{requestToConvert ? "Talep bilgilerini kontrol edip randevuyu onaylayın." : "Gerekli alanları doldurup kaydedin."}</p>
              </div>
              <button type="button" className="close" aria-label="Kapat" onClick={() => setModalOpen(false)}>×</button>
            </div>
            {selectedPatient && !requestToConvert && <PatientContext patient={selectedPatient} />}
            <form key={modalPatientId} id="appointment-form" onSubmit={submitAppointment}>
              <div className="form-grid">
                {editing?.requestId && editing.status === "waiting" && Date.parse(editing.endsAt) > now && (
                  <AppointmentManagementLink key={editing.id} appointmentId={editing.id} />
                )}
                <div className="field full patient-picker">
                  <label htmlFor="appointment-patient">Hasta adı soyadı *</label>
                  <input
                    id="appointment-patient"
                    value={patientQuery}
                    maxLength={120}
                    required
                    readOnly={Boolean(requestToConvert)}
                    autoComplete="off"
                    placeholder="Ad Soyad"
                    onChange={(event) => handlePatientName(event.target.value)}
                  />
                  {!requestToConvert && patientOptions.length > 0 && patientQuery !== selectedPatient?.name && (
                    <div className="patient-options" role="listbox" aria-label="Kayıtlı hastalar">
                      {patientOptions.map((patient) => (
                        <button type="button" key={patient.id} onClick={() => choosePatient(patient)}>
                          <span><b>{patient.name}</b><small>{formatPhone(patient.phone)} · {patient.recordType === "candidate" ? "Randevu adayı" : "Kayıtlı hasta"}</small></span>
                        </button>
                      ))}
                    </div>
                  )}
                  {!requestToConvert && !selectedPatient && patientQuery.trim() && patientOptions.length === 0 && (
                    <small className="field-hint">Kayıtlı eşleşme bulunamadı; kaydedildiğinde randevu adayı oluşturulur.</small>
                  )}
                </div>

                <div className="field">
                  {requestToConvert ? (
                    <>
                      <label htmlFor="appointment-phone">Telefon *</label>
                      <input id="appointment-phone" type="tel" value={formatPhone(form.phone)} readOnly />
                    </>
                  ) : (
                    <PhoneInput
                      key={phoneInputKey}
                      id="appointment-phone"
                      label="Telefon *"
                      {...splitPhone(form.phone)}
                      required
                      onChange={(phone) => setFormValue("phone", phone ?? "")}
                    />
                  )}
                </div>
                <div className="field">
                  <label htmlFor="appointment-kind">Randevu türü *</label>
                  <select id="appointment-kind" required value={form.kindId} onChange={(event) => setFormValue("kindId", event.target.value)}>
                    {kinds.map((kind) => <option key={kind.id} value={kind.id}>{kind.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="appointment-date">Tarih *</label>
                  <input id="appointment-date" type="date" required readOnly={Boolean(requestToConvert?.change)} value={form.date} onChange={(event) => setFormValue("date", event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="appointment-time">Saat *</label>
                  <input id="appointment-time" type="time" required readOnly={Boolean(requestToConvert?.change)} value={form.time} onChange={(event) => setFormValue("time", event.target.value)} />
                </div>
                <AppointmentPatientHistory
                  key={JSON.stringify([requestToConvert?.id, editing?.id, form.patientId, form.patientName, form.phone, form.date])}
                  requestId={requestToConvert?.id}
                  appointmentId={editing?.id}
                  patientId={form.patientId}
                  name={form.patientName}
                  phone={appointmentPhone(form.phone) ? form.phone : ""}
                  date={form.date}
                />
                <div className="field full">
                  <label>Boş saatler <span className="small">(seçili tarih ve süre için)</span></label>
                  <div className="slots">
                    {freeSlots.map((slot) => (
                      <button
                        type="button"
                        className={`slot${form.time === slot.label ? " on" : ""}${slot.busy ? " busy" : ""}`}
                        key={slot.label}
                        disabled={slot.busy || Boolean(requestToConvert?.change)}
                        title={slot.busy ? "Dolu" : undefined}
                        onClick={() => setFormValue("time", slot.label)}
                      >
                        {slot.label}
                      </button>
                    ))}
                    <span className="small slot-summary">
                      Bu gün {appointments.filter((appointment) => appointment.date === form.date && appointment.status !== "cancelled").length} randevu var · {freeSlots.filter((slot) => !slot.busy).length} boş saat
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="appointment-duration">Süre</label>
                  <select id="appointment-duration" value={form.duration} onChange={(event) => setFormValue("duration", event.target.value)}>
                    {DURATION_OPTIONS.map((duration) => <option key={duration} value={duration}>{duration} dakika</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="appointment-status">Durum</label>
                  <select id="appointment-status" disabled={Boolean(requestToConvert)} value={form.status} onChange={(event) => setFormValue("status", event.target.value)}>
                    {Object.entries(STATUS_LABELS).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                  </select>
                </div>
                {requestToConvert ? (
                  <dl className="field appointment-source-info">
                    <dt>Randevu kaynağı</dt>
                    <dd>Web sitesi</dd>
                  </dl>
                ) : (
                  <div className="field">
                    <label htmlFor="appointment-source">Randevu kaynağı</label>
                    <select
                      id="appointment-source"
                      value={form.referralSourceId}
                      disabled={Boolean(form.patientId)}
                      onChange={(event) => setFormValue("referralSourceId", event.target.value)}
                    >
                      <option value="">Seçilmedi</option>
                      {sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
                    </select>
                    {form.patientId && <small className="field-hint">Kayıtlı hastanın kaynak bilgisi kullanılır.</small>}
                  </div>
                )}
                <div className="field full">
                  <label htmlFor="appointment-notes">Not (isteğe bağlı)</label>
                  <textarea id="appointment-notes" rows="3" maxLength="500" placeholder="Randevuya dair kısa not…" value={form.notes} onChange={(event) => setFormValue("notes", event.target.value)} />
                </div>
              </div>
              {formError && (
                <p className="appointment-form-alert" role="alert">
                  <span aria-hidden="true">!</span>
                  {formError}
                </p>
              )}
              <div className="modal-foot">
                {editing && editing.status !== "cancelled" && (
                  <button type="button" className="btn danger cancel-appointment" onClick={() => cancel(editing)}>Randevuyu iptal et</button>
                )}
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>Vazgeç</button>
                <button className="btn primary" type="submit" disabled={saving}>
                  {saving ? "Kaydediliyor…" : requestToConvert ? "Randevuyu onayla" : "Randevuyu kaydet"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}

function RejectionReason({ value, onChange, disabled }) {
  return (
    <label className="field appointment-rejection-reason">
      <span>Müşteriye gösterilecek açıklama</span>
      <textarea value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}
        required maxLength={500} rows={3} placeholder="Örneğin bu saatte müsait değiliz." />
    </label>
  );
}

function AppointmentManagementLink({ appointmentId }) {
  const input = useRef(null);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  async function showLink() {
    setLoading(true);
    setMessage("");
    try {
      const result = await showAppointmentManagementLink(appointmentId);
      if (result.ok) setUrl(result.data);
      else setMessage(result.error ?? "Bağlantı açılamadı.");
    } catch {
      setMessage("Bağlantı açılamadı.");
    } finally {
      setLoading(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Bağlantı kopyalandı.");
    } catch {
      input.current?.focus();
      input.current?.select();
      setMessage("Bağlantıyı elle kopyalayabilirsiniz.");
    }
  }

  return (
    <div className="field full">
      {url ? (
        <>
          <label htmlFor="appointment-management-link">Kişiye özel randevu bağlantısı</label>
          <div className="appointment-management-link">
            <input ref={input} id="appointment-management-link" value={url} readOnly />
            <button type="button" className="btn" onClick={copyLink}>Kopyala</button>
          </div>
        </>
      ) : (
        <button type="button" className="btn" disabled={loading} onClick={showLink}>
          {loading ? "Bağlantı hazırlanıyor…" : "Kişiye özel randevu bağlantısını göster"}
        </button>
      )}
      {message && <small className="field-hint" role="status">{message}</small>}
    </div>
  );
}

function StatCard({ icon, label, number, hint }) {
  return (
    <article className="stat">
      <span className="icon" aria-hidden="true">{icon}</span>
      <div className="label">{label}</div>
      <div className="num">{number}</div>
      <div className="hint">{hint}</div>
    </article>
  );
}

function AppointmentRow({ appointment, expanded, onToggleDetails, onOpen, onAttendance }) {
  const arrived = appointment.status === "attended";
  const missed = appointment.status === "no_show";
  const cancelled = appointment.status === "cancelled";
  return (
    <>
      <tr role="row" className="appointment-list-row" data-appointment-id={appointment.id}
        onDoubleClick={(event) => { if (!event.target.closest(".row-actions")) onToggleDetails(); }}>
        <td role="cell"><span className="time">{appointment.time}</span><span className="sub">{appointment.duration} dk</span></td>
        <td role="cell" className="appt-patient-cell">
          <div className="patient-identity">
            <span className="patient-avatar" aria-hidden="true">{initials(appointment.patientName)}</span>
            <div className="patient-copy">
              <button type="button" className="patient patient-link" aria-expanded={expanded}
                onClick={(event) => { if (event.detail === 0) onToggleDetails(); }}
                title="Hasta bilgileri için satıra çift tıklayın">{appointment.patientName}</button>
              <span className="sub patient-phone">{formatPhone(appointment.phone)}</span>
            </div>
          </div>
        </td>
        <td role="cell">
          {appointment.kindName}
          {appointment.notes && <span className="sub">{appointment.notes}</span>}
          <span className="sub appointment-source">Kaynak: {appointment.sourceName}</span>
          <WhatsAppContactStatus value={appointment.whatsAppContactAt} />
        </td>
        <td role="cell"><StatusBadge status={appointment.status} customerCancelled={appointment.customerCancelled} /></td>
        <td role="cell">
          <div className="row-actions">
            <button type="button" className="icon-btn open-appt" title="Randevuyu aç / düzenle" onClick={onOpen}>Aç</button>
            <button type="button" className={`attendance-btn arrived${arrived ? " is-active" : ""}`} aria-pressed={arrived} disabled={cancelled} onClick={() => onAttendance("attended")}>Geldi</button>
            <button type="button" className={`attendance-btn absent${missed ? " is-active" : ""}`} aria-pressed={missed} disabled={cancelled} onClick={() => onAttendance("no_show")}>Gelmedi</button>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr role="row" className="appointment-inline-detail" onDoubleClick={onToggleDetails}>
          <td role="cell" colSpan="5">
            <div className="appointment-inline-grid">
              <div><small>Telefon</small><b>{formatPhone(appointment.phone) || "Telefon eklenmedi"}</b></div>
              <div><small>Doğum tarihi</small><b>{appointment.birthDate ?? "Kayıtlı değil"}</b></div>
              <div><small>Cihaz / model</small><b>{appointment.devices ?? "Kayıtlı değil"}</b></div>
              <div><small>Adres</small><b>{appointment.address ?? "Kayıtlı değil"}</b></div>
              <div><small>Hasta durumu</small><b>{appointment.patientStatus ? statusLabel(appointment.patientStatus).label : appointment.patientRecordType === "candidate" ? "Randevu adayı" : "Kayıtlı değil"}</b></div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function WhatsAppContactStatus({ value }) {
  if (!value) return null;
  return <small className="wa-contact-recorded">Son WhatsApp iletişimi · <time dateTime={value}>{formatDateTime(value)}</time></small>;
}

function StatusBadge({ status, customerCancelled }) {
  const tone = status === "waiting" ? "waiting" : status === "attended" ? "attended" : status === "no_show" ? "missed" : "cancelled";
  return <span className={`badge ${tone}`}>{customerCancelled ? "Müşteri iptal etti" : STATUS_LABELS[status] ?? status}</span>;
}

function PatientContext({ patient }) {
  const patientStatus = patient.status
    ? statusLabel(patient.status).label
    : patient.recordType === "candidate" ? "Randevu adayı" : "—";
  return (
    <div className="ctx">
      <div className="ctx-grid">
        <div><span>Hasta</span><b>{patient.name}</b><small>{formatPhone(patient.phone)}</small></div>
        <div><span>Cihaz</span><b>{patient.devices || "Atanmadı"}</b></div>
        <div><span>Garanti bitişi</span><b>{patient.warrantyEnd ?? "—"}</b></div>
        <div><span>Hasta durumu</span><b>{patientStatus}</b></div>
        <div><span>Son randevu</span><b>{patient.lastAppointment ? new Date(patient.lastAppointment).toLocaleDateString("tr-TR", { timeZone: "Europe/Istanbul" }) : "Kayıt yok"}</b></div>
        <div><span>Sıradaki randevu</span><b>{patient.nextAppointment ? new Date(patient.nextAppointment).toLocaleDateString("tr-TR", { timeZone: "Europe/Istanbul" }) : "Yok"}</b></div>
      </div>
    </div>
  );
}

function AppointmentPatientHistory({ patientId, appointmentId, requestId, name, phone, date }) {
  const [history, setHistory] = useState(null);
  const [failed, setFailed] = useState(false);
  const ready = Boolean(patientId || requestId || (name.trim() && phone));

  useEffect(() => {
    if (!ready) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await loadAppointmentPatientContext({ patientId, appointmentId, requestId, name, phone, date });
        if (!active) return;
        if (result?.ok) setHistory(result.data);
        else setFailed(true);
      } catch {
        if (active) setFailed(true);
      }
    }, requestId || patientId ? 0 : 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ready, patientId, appointmentId, requestId, name, phone, date]);

  if (!ready) return null;
  const sameDay = history?.bookings.some((booking) => booking.sameDay);
  return (
    <section className="field full appointment-form-history" aria-label="Mevcut randevular">
      <strong>Mevcut randevular</strong>
      {failed && <p role="status">Mevcut randevular yüklenemedi.</p>}
      {!history && !failed && <p role="status">Randevular kontrol ediliyor…</p>}
      {history?.bookings.length === 0 && <p role="status">Mevcut randevu yok.</p>}
      {sameDay && <p className="appointment-existing-warning" role="status">Bu hasta için seçili günde zaten randevu var.</p>}
      {history?.bookings.length > 0 && (
        <ul>
          {history.bookings.map((booking) => (
            <li key={booking.id}>
              <strong>{formatDateTime(booking.startsAt)}</strong> · {booking.kindName}
              {booking.sameDay && <span className="appointment-same-day">Seçili gün</span>}
            </li>
          ))}
        </ul>
      )}
      {history?.latestNote && (
        <p><strong>Son hasta notu</strong> · {[history.latestNote.title, history.latestNote.body].filter(Boolean).join(" · ")}</p>
      )}
    </section>
  );
}

function CalendarIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
    </svg>
  );
}
