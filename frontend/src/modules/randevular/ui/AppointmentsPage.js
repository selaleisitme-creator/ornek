import { Suspense } from "react";
import { io } from "next/cache";
import { todayInClinic } from "@/lib/dates";
import { getScreenData, getSuggestedCheckup } from "../server/appointmentsService";
import AppointmentsClient from "./AppointmentsClient";

export default function AppointmentsPage({ searchParams }) {
  return (
    <Suspense fallback={<div className="ui-skeleton" aria-label="Randevular yükleniyor"><div className="ui-skeleton-row" /><div className="ui-skeleton-row" /></div>}>
      <AppointmentsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function AppointmentsContent({ searchParams }) {
  await io();
  const now = new Date();
  const today = todayInClinic(now);
  const query = await searchParams;
  const [data, suggestion] = await Promise.all([
    getScreenData(today.slice(0, 7)),
    query?.tur === "checkup" ? getSuggestedCheckup(query.yeni, today) : null,
  ]);
  const opening = typeof query?.acilis === "string" ? query.acilis : "";
  return (
    <AppointmentsClient key={suggestion ? `${suggestion.patient.id}:${opening}` : "appointments"} initialData={data}
      suggestion={suggestion} today={today} initialNow={now.getTime()} />
  );
}
