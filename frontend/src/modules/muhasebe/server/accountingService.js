import "server-only";
import { createClient } from "@/lib/supabase/server";
import { accountingAmount, accountingPeriod, pageSize } from "../accountingRules";
import * as repo from "./accountingRepository";

const clinicDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Istanbul" });

export async function getAccountingView(query, fields) {
  const db = await createClient();
  const today = clinicDate.format(new Date());
  const period = accountingPeriod(query, today, await repo.firstEntryDate(db));
  const responses = await repo.readAccounting(db, period, fields, pageSize);
  const failed = responses.find(({ error }) => error);
  if (failed) throw failed.error;
  const [ledger, { data: summary }, { data: payments }, { data: methods },
    { data: categories }, { data: templates }] = responses;
  return { ...period, today, ledger, summary, payments, methods, categories, templates };
}

function invalid(message) {
  const error = new Error(message);
  error.name = "ValidationError";
  throw error;
}

function validateEntryDate(date) {
  const timestamp = Date.parse(date + "T00:00:00Z");
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp)
    || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    invalid("Geçerli bir tarih seçin.");
  }
  if (date > clinicDate.format(new Date())) invalid("İşlem tarihi bugünden ileri olamaz.");
}

export async function saveAccounting(form) {
  const db = await createClient();
  const field = (key) => String(form.get(key) ?? "").trim();
  const kind = field("kind");
  const name = field("name");
  const amount = accountingAmount(field("amount"));
  const payment_method = field("payment");
  const expense_category_id = field("category") || null;
  const note = field("note") || null;


  if (kind === "category") {
    if (!name || name.length > 100) invalid("Geçerli bir kategori adı girin.");
    await repo.saveAccountingRecord(db, "expense_categories", { name });
  } else if (kind === "template" || kind === "expense" || kind === "income") {
    if (amount === null || !payment_method) {
      invalid("Pozitif tutar ve ödeme yöntemi girin.");
    }
    if (kind === "template") {
      if (!name || name.length > 100) invalid("Geçerli bir şablon adı girin.");
      const direction = field("direction");
      if (direction !== "income" && direction !== "expense") invalid("Geçersiz şablon türü.");
      await repo.saveAccountingRecord(db, "expense_templates", {
        direction,
        name, amount, payment_method, expense_category_id: direction === "expense" ? expense_category_id : null, note,
      });
    } else {
      const entry_date = field("date");
      validateEntryDate(entry_date);
      await repo.saveAccountingRecord(db, "cash_entries", {
        direction: kind,
        entry_date,
        amount,
        payment_method,
        expense_category_id: kind === "expense" ? expense_category_id : null,
        template_id: kind === "expense" ? field("template") || null : null,
        counterparty_name: name || null,
        description: note,
      });
    }
  } else {
    invalid("Geçersiz işlem.");
  }
}

export async function archiveCategory(id) {
  if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id)) invalid("Geçersiz kategori.");
  await repo.deactivateCategory(await createClient(), id);
}

export async function removeTemplate(id) {
  if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id)) invalid("Geçersiz şablon.");
  await repo.deactivateTemplate(await createClient(), id);
}

export async function correctCashEntry(id, form) {
  if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id)) invalid("Geçersiz kayıt.");
  const field = (name) => String(form.get(name) ?? "").trim();
  const enteredAmount = field("amount");
  const normalizedAmount = /^\d+\.\d{1,2}$/.test(enteredAmount)
    ? enteredAmount.replace(".", ",")
    : enteredAmount;
  const amount = accountingAmount(normalizedAmount);
  if (amount === null) invalid("Sıfırdan büyük bir tutar girin (ör. 125,50).");
  const date = field("date");
  validateEntryDate(date);
  try {
    const db = await createClient();
    const { error } = await db.rpc("correct_cash_entry", {
      entry_id: id, new_amount: amount, new_date: date, new_name: field("name") || null,
      new_payment: field("payment"), new_category: field("category") || null, new_note: field("note") || null,
    });
    if (error) throw error;
  } catch (error) {
    if (error.code === "23505") invalid("Bu kayıt zaten düzeltilmiş.");
    if (error.code === "22023") invalid("Bu kayıt düzeltilemez.");
    if (error.code === "22008") invalid("Geçerli bir tarih seçin.");
    throw error;
  }
}
