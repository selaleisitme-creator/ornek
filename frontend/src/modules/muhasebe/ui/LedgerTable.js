"use client";

import { correctCashEntry } from "../server/actions";
import { Fragment, useState } from "react";
import { formatMoney, formatMoneyInput } from "@/lib/money";

function display(row, key) {
  if (key === "entry_date" && row[key]) return row[key].split("-").reverse().join(".");
  return key === "amount" || key === "running_total" ? formatMoney(row[key]) : row[key] || "—";
}

export default function LedgerTable({ columns, rows, search, methods, categories }) {
  const [expanded, setExpanded] = useState(null);

  const [confirming, setConfirming] = useState(null);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState({});
  const match = search ? new RegExp("(" + RegExp.escape(search) + ")", "giu") : null;

  function highlight(value) {
    if (!match || typeof value !== "string") return value;
    return value.split(match).map((part, index) => index % 2
      ? <mark key={index} style={{ backgroundColor: "#ffe08a", color: "#513500", borderRadius: 2 }}>{part}</mark>
      : part);
  }

  async function correct(event, row, id) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("date", String(form.get("date")).split(".").reverse().join("-"));
    setPending(true);
    try {
      const result = await correctCashEntry(String(row.source_id), form);
      if (result.ok) { setConfirming(null); setExpanded(null); }
      setErrors((current) => ({ ...current, [id]: result.ok ? null : result.error }));
    } catch {
      setErrors((current) => ({ ...current, [id]: "Düzeltme kaydı eklenemedi." }));
    } finally {
      setPending(false);
    }
  }

  function toggle(id) {
    setExpanded((current) => current === id ? null : id);
  }

  return <div className="table-wrap ledger-compact">
    <table>
      <thead><tr>{columns.map(([key, label]) => <th key={key} scope="col" title={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => {
        const id = row.source + "-" + row.source_id;
        const open = expanded === id;
        const expense = row.income_expense === "GİDER";
        const tone = expense ? " ledger-expense" : "";

        return <Fragment key={id}>
          <tr className={`ledger-record${tone}${open ? " ledger-open" : ""}`} onDoubleClick={() => toggle(id)}>
            {columns.map(([key]) => <td key={key} title={String(display(row, key))}>
              {key === "income_expense"
                ? <button type="button" onClick={() => toggle(id)}
                    onDoubleClick={(event) => event.stopPropagation()} aria-expanded={open}
                    aria-label={open ? "Kayıt ayrıntılarını kapat" : "Kayıt ayrıntılarını aç"}>
                    {display(row, key)} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
                  </button>
                : highlight(display(row, key))}
              {key === "amount" && row.previous_amounts?.length > 0 && <small className="ledger-edited">Düzenlendi</small>}
            </td>)}
          </tr>
          {open && <tr className={`ledger-detail${tone}`}><td colSpan={columns.length}>
            <div className="ledger-detail-panel">
            <dl>{columns.filter(([key]) => key !== "description").map(([key, label]) => <div key={key}>
              <dt>{label}</dt><dd>{highlight(display(row, key))}</dd>
            </div>)}</dl>
            {row.description && <div style={{ marginBlock: 12 }}>
              <strong>Açıklama</strong>
              <div tabIndex={0} role="region" aria-label="Açıklama"
                style={{ maxHeight: 76, overflowY: "auto", overflowWrap: "anywhere", whiteSpace: "pre-wrap",
                  marginTop: 4, padding: "6px 10px", border: "1px solid #c6d4e5", borderRadius: 6,
                  backgroundColor: "#fff" }}>
                {highlight(row.description)}
              </div>
            </div>}
            {row.correction_history?.length > 0 && <section className="ledger-history">
              <strong>Düzeltme geçmişi</strong>
              {row.correction_history.map((entry, index) => <dl key={index}>
                <div><dt>Tarih</dt><dd>{display({ entry_date: entry.date }, "entry_date")}</dd></div>
                <div><dt>İşlem adı</dt><dd>{entry.name || "—"}</dd></div>
                <div><dt>Tutar</dt><dd>{formatMoney(entry.amount)}</dd></div>
                <div><dt>Ödeme yöntemi</dt><dd>{entry.payment}</dd></div>
                {row.income_expense === "GİDER" && <div><dt>Kategori</dt><dd>{entry.category || "—"}</dd></div>}
                <div className="ledger-history-note">
                  <dt>Açıklama</dt>
                  <dd tabIndex={entry.note ? 0 : undefined}>{entry.note || "—"}</dd>
                </div>
              </dl>)}
            </section>}
            {row.source === "cash_entry" && (confirming === id ?
              <form className="ledger-edit-form" onSubmit={(event) => correct(event, row, id)}>
                <h3>Kaydı düzenle</h3>
                <div className="ledger-edit-fields">
                <label>Tutar (TL) <input name="amount" defaultValue={formatMoneyInput(row.amount)} inputMode="decimal" placeholder="Örn. 125,50" required /></label>
                <label>Tarih (GG.AA.YYYY) <input name="date" defaultValue={display(row, "entry_date")}
                  pattern="[0-9]{2}[.][0-9]{2}[.][0-9]{4}" maxLength={10} required /></label>
                <label>İşlem adı <input name="name" defaultValue={row.full_name ?? ""} maxLength={100} /></label>
                <label>Ödeme yöntemi <select name="payment" defaultValue={row.correction_fields?.payment} required>
                  {methods.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
                </select></label>
                {row.income_expense === "GİDER" && <label>Gider kategorisi
                  <select name="category" defaultValue={row.correction_fields?.category ?? ""}>
                    <option value="">Kategori yok</option>
                    {row.correction_fields?.category && !categories.some((item) => String(item.id) === row.correction_fields.category)
                      && <option value={row.correction_fields.category}>{row.expense_type}</option>}
                    {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>}
                </div>
                <label>Açıklama <textarea name="note" defaultValue={row.description ?? ""} maxLength={500} /></label>
                <div className="ledger-edit-actions">
                  {!pending && errors[id] && <p className="accounting-save-error" role="alert"
                    ref={(notice) => notice?.scrollIntoView({ block: "nearest" })}>{errors[id]}</p>}
                  <button type="button" className="btn" disabled={pending} onClick={() => setConfirming(null)}>Vazgeç</button>
                  <button type="submit" className="btn primary" disabled={pending}>Kaydet</button>
                </div>
              </form> :
              <button type="button" className="btn primary" style={{ display: "block", marginLeft: "auto" }} disabled={pending} onClick={() => setConfirming(id)}>Düzenle</button>)}
            </div>
          </td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
  </div>;
}
