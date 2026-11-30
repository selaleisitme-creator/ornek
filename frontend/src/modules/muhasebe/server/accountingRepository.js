import "server-only";

export async function firstEntryDate(db) {
  const { data, error } = await db.from("ledger_entries")
    .select("entry_date").order("entry_date", { nullsFirst: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data?.entry_date;
}

export async function readAccounting(db, { month, filter, search, page }, fields, pageSize) {
  const monthDate = month + "-01";
  const offset = (page - 1) * pageSize;
  let rows = db.from("ledger_entries").select("source,source_id,previous_amounts,correction_fields,correction_history," + fields,
      { count: "exact" }).eq("month", monthDate).order("entry_date", { ascending: false })
      .order("source").order("source_id");
  if (filter !== "all") rows = rows.eq("income_expense", filter === "income" ? "GELİR" : "GİDER");
  if (search) {
    const pattern = `"%${search.replace(/["\\%_*]/g, (char) => "\\\\" + char)}%"`;
    rows = rows.or(`description.ilike.${pattern},payment_label.ilike.${pattern},expense_type.ilike.${pattern},full_name.ilike.${pattern},operation.ilike.${pattern}`);
  }
  return Promise.all([
    rows.range(offset, offset + pageSize - 1),
    db.from("ledger_monthly").select("total_income,total_expense,net_cash").eq("month", monthDate).maybeSingle(),
    db.from("ledger_payment_totals").select("payment_label,total_income,total_expense").eq("month", monthDate),
    db.from("payment_methods").select("code,name").order("sort_order"),
    db.from("expense_categories").select("id,name").eq("active", true).order("name"),
    db.from("expense_templates").select("id,name,amount,payment_method,expense_category_id,note,direction").eq("active", true).order("name"),
  ]);
}

export async function saveAccountingRecord(db, table, input) {
  const { error } = await db.from(table).insert(input);
  if (error) throw error;
}

export async function deactivateTemplate(db, id) {
  const { error } = await db.from("expense_templates").update({ active: false }).eq("id", id);
  if (error) throw error;
}

export async function deactivateCategory(db, id) {
  const { error } = await db.from("expense_categories").update({ active: false }).eq("id", id);
  if (error) throw error;
}
