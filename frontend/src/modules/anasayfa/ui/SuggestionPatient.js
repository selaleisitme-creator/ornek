"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatPhone } from "@/lib/phone";
import PatientWhatsAppDraft from "@/modules/shared/ui/PatientWhatsAppDraft";

export default function SuggestionPatient({ patient }) {
  const router = useRouter();
  const bookingHref = `/randevular?yeni=${encodeURIComponent(patient.id)}&tur=checkup`;

  return (
    <div className="home-patient-row">
      <div className="home-patient-info">
        <b>{patient.name}</b>
        <span>
          {patient.note}
          {/* Shown as on the patient list ("+90 555 000 00 21"); the WhatsApp link above keeps the stored form. */}
          {patient.phone ? ` · ${formatPhone(patient.phone)}` : ""}
        </span>
      </div>
      <div className="home-patient-actions">
        <Link className="home-patient-button" href={`/hastalar?ac=${patient.id}`}>
          Hasta kartını aç
        </Link>
        {patient.whatsappText && (
          <PatientWhatsAppDraft patient={patient} message={patient.whatsappText} purpose="maintenance" className="home-patient-button">
            WhatsApp taslağı hazırla
          </PatientWhatsAppDraft>
        )}
        {patient.bookAppointment && (
          <Link className="home-patient-button" href={bookingHref} prefetch={false}
            onNavigate={(event) => {
              event.preventDefault();
              router.push(`${bookingHref}&acilis=${crypto.randomUUID()}`);
            }}
          >
            Randevu oluştur
          </Link>
        )}
      </div>
    </div>
  );
}
