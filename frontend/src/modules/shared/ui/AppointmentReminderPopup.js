"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateTime, todayInClinic } from "@/lib/dates";
import { useWhatsAppLink } from "./useWhatsAppLink";
import { useToast } from "./Toast";
import { checkAppointmentReminders } from "@/modules/randevular/server/actions";
import { APPOINTMENT_ACTION_UNDONE } from "@/modules/randevular/ui/useAppointmentToast";
import { useWhatsAppContact } from "./WhatsAppContact";
import "./appointment-reminder-popup.css";

function reminderMessage(reminder) {
  const dateTime = formatDateTime(reminder.startsAt);
  return `Merhaba ${reminder.patientName}, Şelale İşitme'den hatırlatma: ${dateTime} saatinde ${reminder.kindName} randevunuz bulunmaktadır. İyi günler.`;
}

export default function AppointmentReminderPopup() {
  const toast = useToast();
  const queueContact = useWhatsAppContact();
  const [reminder, setReminder] = useState(null);
  const href = useWhatsAppLink(reminder?.phone ?? null, reminder ? reminderMessage(reminder) : "");

  const check = useCallback(async () => {
    if (reminder) return;
    const result = await checkAppointmentReminders();
    if (!result?.ok) {
      toast(result?.error ?? "Randevu hatırlatmaları kontrol edilemedi.", "error");
      return;
    }
    if (result.data) setReminder(result.data);
  }, [reminder, toast]);

  useEffect(() => {
    const initial = window.setTimeout(check, 0);
    const timer = window.setInterval(check, 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [check]);

  function dismiss() {
    setReminder(null);
  }

  useEffect(() => {
    function handleUndo({ detail }) {
      if (detail.clearDraft && detail.appointmentId === reminder?.appointmentId) dismiss();
    }
    window.addEventListener(APPOINTMENT_ACTION_UNDONE, handleUndo);
    return () => window.removeEventListener(APPOINTMENT_ACTION_UNDONE, handleUndo);
  }, [reminder]);

  function confirmDraft() {
    queueContact({
      id: reminder.appointmentId, kind: "reminder", offset: reminder.offset,
      date: todayInClinic(new Date(reminder.startsAt)), name: reminder.patientName,
    });
    dismiss();
  }

  if (!reminder) return null;
  const [date, time] = formatDateTime(reminder.startsAt).split(" ");

  return (
    <aside id="appReminderPopup" role="dialog" aria-label="Randevu hatırlatması">
      <div className="reminder-popup-head">
        <div>
          <span className="reminder-popup-tag">{reminder.label}</span>
          <h2>{reminder.patientName} için randevu</h2>
        </div>
        <button
          type="button"
          className="close-reminder"
          aria-label="Hatırlatmayı beş dakika ertele"
          title="Beş dakika sonra yeniden göster"
          onClick={dismiss}
        >
          ✕
        </button>
      </div>
      <p>{date} · {time}</p>
      <p>{reminder.kindName}</p>
      <div className="reminder-popup-actions">
        {href ? (
          <a className="primary" href={href} target="_blank" rel="noopener noreferrer" onClick={confirmDraft}>
            WhatsApp taslağını aç
          </a>
        ) : (
          <button type="button" className="primary" disabled>WhatsApp taslağını aç</button>
        )}
      </div>
    </aside>
  );
}
