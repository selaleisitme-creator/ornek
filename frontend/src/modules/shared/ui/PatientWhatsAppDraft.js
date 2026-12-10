"use client";

import { useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import { useWhatsAppContact } from "./WhatsAppContact";
import { useWhatsAppLink } from "./useWhatsAppLink";

export default function PatientWhatsAppDraft({ patient, message, purpose = "general", className, children }) {
  const href = useWhatsAppLink(patient.phone, message);
  const queueContact = useWhatsAppContact();
  const [asking, setAsking] = useState(false);

  if (!href) return null;

  function prepareContact(confirmConsent) {
    queueContact({ id: patient.id, kind: "patient", name: patient.name, purpose, confirmConsent });
  }

  if (patient.whatsappConsent) {
    return (
      <a className={className} href={href} target="_blank" rel="noopener noreferrer" onClick={() => prepareContact(false)}>
        {children}
      </a>
    );
  }

  return (
    <>
      <button type="button" className={className} onClick={() => setAsking(true)}>{children}</button>
      {asking && (
        <ConfirmDialog open title="WhatsApp izni"
          message="Bu hastanın WhatsApp üzerinden iletişime izin verdiğini onaylıyor musunuz?"
          confirmLabel="Onayla ve WhatsApp’ı aç"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            window.open(href, "_blank", "noopener,noreferrer");
            setAsking(false);
            prepareContact(true);
          }}
        />
      )}
    </>
  );
}
