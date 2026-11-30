import { parseMoney } from "@/lib/money";

export const pageSize = 50;
export const filters = [["all", "Tümü"], ["income", "Gelir"], ["expense", "Gider"]];
export function accountingPeriod(query, today, firstEntryDate) {
  const currentMonth = today.slice(0, 7);
  const currentYear = Number(today.slice(0, 4));
  const firstYear = Number(firstEntryDate?.slice(0, 4) ?? currentYear);
  const minYear = Math.min(firstYear, currentYear);
  const period = typeof query?.year === "string" && typeof query?.periodMonth === "string"
    ? query.year + "-" + query.periodMonth
    : query?.month;
  const month = typeof period === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period) && Number(period.slice(0, 4)) >= minYear
    ? period : currentMonth;
  const rawPage = Number(query?.page);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage <= 100000 ? rawPage : 1;


  const filter = filters.some(([key]) => key === query?.filter) ? query.filter : "all";
  const search = typeof query?.q === "string" ? query.q.trim().slice(0, 100) : "";
  return { currentMonth, currentYear, minYear, month, page, filter, search };
}

export function accountingAmount(value) {
  const amount = parseMoney(value);
  return amount > 0 && amount < 1e10 ? amount : null;
}
