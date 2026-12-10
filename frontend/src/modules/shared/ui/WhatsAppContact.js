"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { logWhatsAppContact } from "@/modules/hastalar/server/actions";
import { markAppointmentReminderSent, recordAppointmentContact } from "@/modules/randevular/server/actions";
import { APPOINTMENT_ACTION_UNDONE, useAppointmentToast } from "@/modules/randevular/ui/useAppointmentToast";
import ConfirmDialog from "./ConfirmDialog";
import { useToast } from "./Toast";

const ContactContext = createContext(null);
export const WHATSAPP_CONTACT_RECORDED = "whatsapp-contact-recorded";

export function useWhatsAppContact() {
  return useContext(ContactContext);
}

export function WhatsAppContactProvider({ sessionId, children }) {
  const storageKey = `panel.whatsAppDrafts.${sessionId}`;
  const queue = useRef(null);
  const [pending, setPending] = useState(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState(null);
  const savingRef = useRef(false);
  const toast = useToast();
  const appointmentToast = useAppointmentToast();

  const readQueue = useCallback(() => {
    if (queue.current) return queue.current;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storageKey));
      if (Array.isArray(saved)) return saved;
    } catch {
      // The current tab can still confirm drafts without storage.
    }
    return [];
  }, [storageKey]);

  const updateQueue = useCallback((next) => {
    queue.current = next;
    setPending(next[0] ?? null);
    try {
      if (next.length) window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      else window.sessionStorage.removeItem(storageKey);
    } catch {
      // The in-memory queue remains available.
    }
  }, [storageKey]);

  useEffect(() => {
    const restore = window.setTimeout(() => updateQueue(readQueue()), 0);
    function clearUndoneDraft({ detail }) {
      if (!detail.clearDraft) return;
      const before = readQueue();
      const after = before.filter((item) => item.kind === "patient" || item.id !== Number(detail.appointmentId));
      if (after.length !== before.length) updateQueue(after);
    }
    window.addEventListener(APPOINTMENT_ACTION_UNDONE, clearUndoneDraft);
    return () => {
      window.clearTimeout(restore);
      window.removeEventListener(APPOINTMENT_ACTION_UNDONE, clearUndoneDraft);
    };
  }, [readQueue, updateQueue]);

  const queueContact = useCallback((contact) => {
    const id = Number(contact.id);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const current = readQueue();
    if (current.some((item) => item.id === id && item.kind === contact.kind && item.offset === contact.offset && item.eventKey === contact.eventKey)) return;
    updateQueue([...current, { ...contact, id, draftId: crypto.randomUUID() }]);
  }, [readQueue, updateQueue]);

  function dismiss(draftId) {
    updateQueue(readQueue().filter((item) => item.draftId !== draftId));
  }

  async function confirm() {
    if (!pending || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setFailure(null);
    try {
      let result;
      if (pending.kind === "patient") {
        result = await logWhatsAppContact(pending.id, {
          confirmConsent: pending.confirmConsent,
          purpose: pending.purpose,
        });
      } else if (pending.kind === "reminder") {
        result = await markAppointmentReminderSent(pending.id, pending.offset);
      } else {
        result = await recordAppointmentContact(pending.id, pending.draftId);
      }
      if (!result?.ok) {
        setFailure({ draftId: pending.draftId, message: result?.error ?? "İletişim kaydedilemedi." });
        return;
      }

      dismiss(pending.draftId);
      const message = pending.kind === "reminder" ? "Hatırlatma hasta kartına kaydedildi." : "İletişim hasta kartına kaydedildi.";
      if (pending.kind === "patient") {
        toast(message);
      } else {
        appointmentToast(message, result.data, {
          detail: `${pending.name ? `${pending.name}. ` : ""}WhatsApp iletişim kaydı hasta kartından kaldırılacak.`,
          dates: pending.date ? [pending.date] : [],
        });
        window.dispatchEvent(new CustomEvent(WHATSAPP_CONTACT_RECORDED, {
          detail: { date: pending.date, id: pending.id, contactedAt: result.data?.contactedAt },
        }));
      }
    } catch {
      setFailure({ draftId: pending.draftId, message: "İletişim kaydedilemedi." });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <ContactContext.Provider value={queueContact}>
      {children}
      {pending && (
        <ConfirmDialog key={pending.draftId} open title="WhatsApp iletişimini onayla"
          message={`${pending.name ? `${pending.name} için iletişime geçtiysen ` : "İletişime geçtiysen "}onayla. Tarih ve saat hasta kartına kaydedilir.`}
          error={failure?.draftId === pending.draftId ? failure.message : null}
          confirmLabel="İletişime geçildi" busy={saving}
          onConfirm={confirm}
          onCancel={() => { if (!savingRef.current) dismiss(pending.draftId); }}
        />
      )}
    </ContactContext.Provider>
  );
}
