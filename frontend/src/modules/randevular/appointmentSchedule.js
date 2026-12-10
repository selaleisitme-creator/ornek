export function shiftDate(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function appointmentSlots(date, duration, appointments, editingId = null) {
  const occupied = appointments
    .filter((appointment) => (
      appointment.date === date &&
      String(appointment.id) !== String(editingId) &&
      ["waiting", "attended"].includes(appointment.status)
    ))
    .map((appointment) => {
      const [hour, minute] = appointment.time.split(":").map(Number);
      const start = hour * 60 + minute;
      return [start, start + appointment.duration];
    });

  const slots = [];
  for (let start = 9 * 60; start <= 17 * 60 + 30; start += 30) {
    const label = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
    const busy = occupied.some(([from, until]) => start < until && start + duration > from);
    slots.push({ label, busy });
  }
  return slots;
}
