import LedgerTable from "./LedgerTable";
import LedgerSearchInput from "./LedgerSearchInput";
import { Suspense } from "react";
import Link from "next/link";
import Form from "next/form";
import { redirect, unstable_rethrow } from "next/navigation";
import { getStaffProfile } from "@/lib/auth";
import { getAccountingView } from "../server/accountingService";
import { filters, pageSize } from "../accountingRules";
import { formatMoney } from "@/lib/money";
import AccountingForms from "./AccountingForms";
import "./accounting.css";

const columns = [
  ["income_expense", "Gelir / Gider"], ["full_name", "Adı soyadı"], ["phone", "Telefon"],
  ["device", "Cihaz marka model"], ["serial_no", "Seri no"], ["mold_type", "Kalıp cinsi"],
  ["operation", "İşlem"], ["expense_type", "Gider türü"], ["amount", "Tutar"],
  ["payment_label", "Ödeme"], ["entry_date", "Tarih"], ["running_total", "Kasa toplamı"],
  ["description", "Açıklama"],
];

export default function AccountingPage({ searchParams }) {
  return <Suspense fallback={<p role="status">Muhasebe yükleniyor…</p>}><AccountingContent searchParams={searchParams} /></Suspense>;
}

async function AccountingContent({ searchParams }) {
  if (!(await getStaffProfile())?.canViewAccounting) redirect("/anasayfa");

  let view;
  try {
    view = await getAccountingView(await searchParams, columns.map(([field]) => field).join(","));
  } catch (error) {
    unstable_rethrow(error);
    console.error(error);
    return <section className="accounting"><h1>Muhasebe</h1><p role="alert">Muhasebe verileri yüklenemedi. Sayfayı yenileyin.</p></section>;
  }
  const { month, currentMonth, currentYear, minYear, page, filter, search, today,
    ledger, summary, payments, methods, categories, templates } = view;
  const offset = (page - 1) * pageSize;
  const [year, monthNumber] = month.split("-").map(Number);
  const periodLabel = new Intl.DateTimeFormat("tr-TR", {
    month: "long", year: "numeric", timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
  function adjacentMonth(step) {
    const date = new Date(Date.UTC(year, monthNumber - 1 + step, 1));
    const nextMonth = date.toISOString().slice(0, 7);
    return "/muhasebe?" + new URLSearchParams({ month: nextMonth, filter, q: search });
  }
  function href(nextFilter, nextPage = 1) {
    return "/muhasebe?" + new URLSearchParams({ month, filter: nextFilter, q: search, page: String(nextPage) });
  }

  return <section className="accounting wrap">
    <header className="top"><div><span className="eyebrow">ŞELALE İŞİTME · KASA TAKİBİ</span><h1>Muhasebe</h1><p className="sub">Satış gelirlerini izleyin, dış gelir ve gider kayıtlarını ekleyin.</p></div>
      <Form action="/muhasebe" scroll={false} className="accounting-period">
        <input type="hidden" name="filter" value={filter} />
        <input type="hidden" name="q" value={search} />
        <div>
          <div>Dönem</div>
          <div style={{ display: "flex", gap: 6 }}>
            <select className="search" key={"month-" + month} name="periodMonth" aria-label="Ay" defaultValue={month.slice(5)} style={{ width: "auto" }}>
              {["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"].map((label, index) => (
                <option key={label} value={String(index + 1).padStart(2, "0")}>{label}</option>
              ))}
            </select>
            <select className="search" key={"year-" + month} name="year" aria-label="Yıl" defaultValue={month.slice(0, 4)} style={{ width: "auto" }}>
              {Array.from({ length: Math.max(currentYear, Number(month.slice(0, 4))) - minYear + 1 }, (_, index) => minYear + index)
                .reverse().map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </div>
        </div>
        <button type="submit" className="btn primary">Göster</button>
        {month !== currentMonth && <Link className="btn" href={"/muhasebe?" + new URLSearchParams({ month: currentMonth, filter, q: search })} scroll={false}>Bu aya dön</Link>}
      </Form>
    </header>
    <div className="cards">
      {[["Toplam gelir", summary?.total_income, "income"], ["Toplam gider", summary?.total_expense, "expense"], ["Kâr (gelir – gider)", summary?.net_cash, "balance"]]
        .map(([label, amount, tone]) => <article className={`card ${tone}`} key={label}><small>{label}</small><strong>{formatMoney(amount ?? 0)}</strong></article>)}
      <article className="card balance payment-preview">
      <small>Ödeme yöntemleri</small>
      {payments.length ? <table><thead><tr><th scope="col">Yöntem</th><th scope="col">Gelir</th><th scope="col">Gider</th></tr></thead>
        <tbody>{payments.map((row) => <tr key={row.payment_label}>
          <th className="payment-method" scope="row">{row.payment_label}</th><td>{formatMoney(row.total_income)}</td>
          <td>{formatMoney(row.total_expense)}</td>
        </tr>)}</tbody></table> : <p>Bu dönemde ödeme hareketi yok.</p>}
    </article>
    </div>
    <section className="tools">
      <AccountingForms key={month} {...{ month, today, methods, categories, templates }} />
      <div className="filters" aria-label="Kasa defteri filtresi">{filters.map(([key, label]) => <Link key={key} className={`filter${filter === key ? " active" : ""}`} aria-current={filter === key ? "true" : undefined} href={href(key)} scroll={false}>{label}</Link>)}</div>
    </section>
    <article className="ledger">
      <div className="ledger-head"><div><h2>Kasa defteri</h2><p>Satışlar otomatik gelir olarak eklenir. Kayıt tarihi otomatik tutulur.</p></div><Form action="/muhasebe" scroll={false}>
        <input type="hidden" name="month" value={month} /><input type="hidden" name="filter" value={filter} />
        <LedgerSearchInput key={search} search={search} />
        <button type="submit" className="btn">Ara</button>
      </Form></div>
      <nav aria-label="Kasa defteri dönemi" style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 12 }}>
        {(year > minYear || monthNumber > 1)
          ? <Link className="btn" href={adjacentMonth(-1)} scroll={false} aria-label="Önceki ay">‹</Link>
          : <button className="btn" type="button" disabled aria-label="Önceki ay">‹</button>}
        <strong>{periodLabel}</strong>
        {month < `${Math.max(year, currentYear)}-12`
          ? <Link className="btn" href={adjacentMonth(1)} scroll={false} aria-label="Sonraki ay">›</Link>
          : <button className="btn" type="button" disabled aria-label="Sonraki ay">›</button>}
      </nav>
      {ledger.data.length ? <LedgerTable key={month} columns={columns} rows={ledger.data} search={search}
        methods={methods} categories={categories} /> : <p>Bu sayfada gösterilecek kayıt yok.</p>}
      <nav aria-label="Kasa defteri sayfaları">
        {page > 1 && <Link href={href(filter, page - 1)} scroll={false}>Önceki</Link>}
        <span>{ledger.count ?? 0} kayıt</span>
        {offset + pageSize < ledger.count && <Link href={href(filter, page + 1)} scroll={false}>Sonraki</Link>}
      </nav>
    </article>
  </section>;
}
