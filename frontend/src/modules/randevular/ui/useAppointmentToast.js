"use client";

import { useToast } from "@/modules/shared/ui/Toast";
import { undoAppointmentAction } from "../server/actions";
import { APPOINTMENT_REQUESTS_CHANGED } from "./appointmentRequestEvents";

export const APPOINTMENT_ACTION_UNDONE = "appointment-action-undone";

export function useAppointmentToast() {
  const toast = useToast();

  return (message, receipt, { detail, dates = [], clearDraft = false, link } = {}) => {
    toast(message, "success", {
      group: "appointment",
      link,
      undo: receipt?.undoId && {
        message: detail,
        run: async () => {
          const result = await undoAppointmentAction(receipt.undoId);
          if (result?.ok) {
            window.dispatchEvent(new CustomEvent(APPOINTMENT_ACTION_UNDONE, {
              detail: { dates, clearDraft, appointmentId: receipt.appointmentId },
            }));
            window.dispatchEvent(new Event(APPOINTMENT_REQUESTS_CHANGED));
          }
          return result;
        },
      },
    });
  };
}
