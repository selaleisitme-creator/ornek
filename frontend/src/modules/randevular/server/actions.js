"use server";

import { io, refresh } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { toActionResult } from "@/modules/shared/server/actionResult";
import * as appointmentsService from "./appointmentsService";
import * as requestsRepo from "./appointmentsRepository";
import { getPendingRequestCount } from "./appointmentRequestsRepository";

export async function listAppointmentsForMonth(month) {
  return toActionResult(async () => {
    await requireStaff();
    return appointmentsService.getAppointmentsForMonth(month);
  });
}

export async function findAppointmentDay(date, direction, includeDate) {
  return toActionResult(async () => {
    await requireStaff();
    return appointmentsService.getBookedDate(date, direction, includeDate);
  });
}

export async function loadAppointmentPatientContext(input) {
  return toActionResult(async () => {
    await requireStaff();
    return appointmentsService.getAppointmentPatientContext(input);
  });
}

export async function searchAppointmentPatients(query) {
  return toActionResult(async () => {
    await requireStaff();
    return appointmentsService.searchAppointmentPatients(query);
  });
}

export async function listOpenAppointmentRequests() {
  return toActionResult(async () => {
    await requireStaff();
    return requestsRepo.listOpenRequests();
  });
}

export async function showAppointmentManagementLink(id) {
  return toActionResult(async () => {
    await requireStaff();
    return appointmentsService.issueWebsiteManagementLink(id);
  });
}

export async function checkPendingAppointmentRequests() {
  return toActionResult(async () => {
    await requireStaff();
    await io();
    return getPendingRequestCount();
  });
}

export async function saveAppointment(input, appointmentId) {
  return toActionResult(async () => {
    await requireStaff();
    const id = await appointmentsService.saveAppointment(input, appointmentId);
    refresh();
    return id;
  });
}

export async function markAppointmentAttendance(id, status) {
  return toActionResult(async () => {
    await requireStaff();
    const appointment = await appointmentsService.setAttendance(id, status);
    refresh();
    return appointment;
  });
}

export async function cancelAppointment(id) {
  return toActionResult(async () => {
    await requireStaff();
    await io();
    const result = await appointmentsService.cancelAppointment(id);
    refresh();
    return result;
  });
}

export async function convertAppointmentRequest(id, input) {
  return toActionResult(async () => {
    await requireStaff();
    const appointmentId = await appointmentsService.convertAppointmentRequest(id, input);
    refresh();
    return appointmentId;
  });
}

export async function resolveAppointmentChange(requestId, changeId, approve, reason) {
  return toActionResult(async () => {
    await requireStaff();
    const result = await appointmentsService.resolveAppointmentChange(requestId, changeId, approve, reason);
    if (!result?.slotTaken) refresh();
    return result;
  });
}

export async function rejectAppointmentRequest(id, reason) {
  return toActionResult(async () => {
    await requireStaff();
    const result = await appointmentsService.rejectAppointmentRequest(id, reason);
    refresh();
    return result;
  });
}

export async function checkAppointmentReminders() {
  return toActionResult(async () => {
    await requireStaff();
    await io();
    return appointmentsService.getDueReminder(new Date());
  });
}

export async function markAppointmentReminderSent(appointmentId, offset) {
  return toActionResult(async () => {
    await requireStaff();
    const result = await appointmentsService.recordReminderSent(appointmentId, offset);
    refresh();
    return result;
  });
}

export async function undoAppointmentAction(id) {
  return toActionResult(async () => {
    await requireStaff();
    await appointmentsService.undoAppointmentAction(id);
    refresh();
  });
}

export async function recordAppointmentContact(id, draftId) {
  return toActionResult(async () => {
    await requireStaff();
    const contactedAt = await appointmentsService.recordAppointmentContact(id, draftId);
    refresh();
    return contactedAt;
  });
}
