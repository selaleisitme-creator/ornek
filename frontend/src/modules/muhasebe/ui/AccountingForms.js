"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { formatMoneyInput } from "@/lib/money";
import { archiveCategory, saveAccounting, removeTemplate } from "../server/actions";

function SaveError({ message }) {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const timeout = setTimeout(() => setVisible(false), 10000);
    return () => clearTimeout(timeout);
  }, []);

  return visible ? <p className="accounting-save-error" role="alert">{message}</p> : null;
}

function EntryForm({ kind, label, today, methods, categories, templates }) {
  const dialog = useRef(null);
  const templateDialog = useRef(null);
  const deleteDialog = useRef(null);
  const dialogSession = useRef(0);
  const [failure, setFailure] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const availableTemplates = templates.filter((item) => item.direction === kind);

  function openDialog() {
    dialogSession.current += 1;
    setFailure(null);
    dialog.current.showModal();
  }
  const [template, selectTemplate] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  async function deleteTemplate(item) {
    if (!item || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const result = await removeTemplate(String(item.id));
      if (!result.ok) setDeleteError(result.error);
      else if (template === String(item.id)) selectTemplate("");
    } catch {
      setDeleteError("Şablon silinemedi.");
    } finally {
      deleteDialog.current?.close();
      setDeleting(false);
    }
  }
  const [templateResult, saveTemplate, savingTemplate] = useActionState(async (_, form) => {
    const result = await saveAccounting(form);
    const failure = result.ok ? null : result.error;
    if (!failure) templateDialog.current?.close();
    return { failure };
  }, null);
  const selected = availableTemplates.find((item) => String(item.id) === template);
  const [, submit, pending] = useActionState(async (_, form) => {
    const session = dialogSession.current;
    setFailure(null);
    const [day, month, year] = String(form.get("date")).split(".");
    form.set("date", `${year}-${month}-${day}`);
    const result = await saveAccounting(form);
    if (session !== dialogSession.current || !dialog.current?.open) return;
    if (result.ok) {
      selectTemplate("");
      dialog.current.close();
    } else {
      setFailure({ message: result.error });
    }
  }, null);

  return <><button type="button" className={`btn${kind === "income" ? " primary" : kind === "expense" ? " danger" : ""}`} onClick={openDialog}>{label}</button><dialog ref={dialog} className="accounting-dialog" aria-label={label}><h2>{kind === "income" ? "Dış gelir ekle" : "Gider ekle"}</h2><p>{kind === "income" ? "Satış dışında elde edilen geliri kaydedin." : "İşletme giderini kaydedin."}</p>
    {<section className="template-box">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong>{kind === "income" ? "Gelir şablonları" : "Sabit gider şablonları"}</strong>
        <button className="btn" type="button" style={{ padding: "6px 9px", fontSize: 12 }}
          onClick={() => templateDialog.current.showModal()}>+ Şablon ekle</button>
      </div>
      {availableTemplates.length > 0 && <div tabIndex={availableTemplates.length > 5 ? 0 : undefined}
        role="region" aria-label="Kayıtlı şablonlar"
        style={availableTemplates.length > 5 ? { maxHeight: 210, overflowY: "auto" } : undefined}>
        {availableTemplates.map((item) => <div className="accounting-template" key={item.id}>
          <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{item.name}</span>
          <div style={{ display: "flex", gap: 6, flexShrink: 0, marginLeft: "auto" }}>
            <button className="btn" type="button" style={{ padding: "6px 9px", fontSize: 12 }}
              onClick={() => selectTemplate(String(item.id))}>Forma aktar</button>
            <button className="btn danger" type="button" style={{ padding: "6px 9px", fontSize: 12 }}
              disabled={deleting} onClick={() => { setToDelete(item); deleteDialog.current.showModal(); }}>Sil</button>
          </div>
        </div>)}
      </div>}
      {deleteError && <p role="alert">{deleteError}</p>}
    </section>}
    {kind === "expense" && <CategoryForm categories={categories} />}
    <form action={submit} key={template}>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="template" value={template} />
      <label>İşlem tarihi (GG.AA.YYYY)
        <input name="date" defaultValue={today.split("-").reverse().join(".")}
          placeholder="GG.AA.YYYY" pattern="[0-9]{2}[.][0-9]{2}[.][0-9]{4}" maxLength={10} required />
      </label>
      <label>{kind === "income" ? "Gelir kaynağı / işlem" : "Gider türü"}
        <input name="name" maxLength={100} required defaultValue={selected?.name ?? ""} placeholder={kind === "income" ? "Örn. Diğer gelir" : "Örn. Kargo gideri"} />
      </label>
      {kind !== "category" && <>
        <label>Tutar (TL)<input name="amount" placeholder="0,00" inputMode="decimal" required defaultValue={formatMoneyInput(selected?.amount)} /></label>
        <label>Nakit / KK<select name="payment" required defaultValue={selected?.payment_method || ""}>
          <option value="">Seçin</option>
          {methods.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select></label>
        {kind !== "income" && <label>Gider kategorisi<select key={categories.some((item) => item.id === selected?.expense_category_id)}
          name="category" defaultValue={categories.find((item) => item.id === selected?.expense_category_id)?.id ?? ""}>
          <option value="">Kategori seçin</option>
          {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
        <label>Açıklamalar<textarea name="note" maxLength={500} placeholder="İsteğe bağlı" defaultValue={selected?.note ?? ""} /></label>
      </>}
      <div className="dialog-actions">
        {!pending && failure && <SaveError message={failure.message} />}
        <button className="btn" type="button" onClick={() => dialog.current.close()}>Vazgeç</button>
        <button className="btn primary" disabled={pending}>{pending ? "Kaydediliyor…" : "Kaydet"}</button>
      </div>
    </form>
  </dialog><dialog ref={templateDialog} className="accounting-dialog" style={{ width: "min(380px, calc(100% - 32px))" }} aria-label="Yeni şablon"><h2>Yeni şablon</h2>      <form action={saveTemplate}>
        <input type="hidden" name="kind" value="template" />
        <input type="hidden" name="direction" value={kind} />
        <label>{kind === "income" ? "Gelir adı" : "Gider adı"}<input name="name" maxLength={100} required placeholder={kind === "income" ? "Örn. Diğer gelir" : "Örn. Kira"} /></label>
        <label>Tutar (TL)<input name="amount" inputMode="decimal" required placeholder="0,00" /></label>
        <label>Ödeme şekli<select name="payment" required defaultValue="">
          <option value="" disabled>Seçin</option>
          {methods.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select></label>
        {kind === "expense" && <label>Gider kategorisi
          <select name="category" defaultValue="">
            <option value="">Kategori seçin</option>
            {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <label>Açıklama<input name="note" maxLength={250} placeholder="İsteğe bağlı" /></label>
        <div className="dialog-actions">
          <button className="btn" type="button" onClick={() => templateDialog.current.close()}>Vazgeç</button>
          <button className="btn primary" disabled={savingTemplate}>{savingTemplate ? "Kaydediliyor…" : "Şablonu kaydet"}</button>
        </div>
        {templateResult?.failure && <p role="alert">{templateResult.failure}</p>}
      </form>
</dialog>
  <dialog ref={deleteDialog} className="accounting-dialog" aria-label="Şablonu sil"
      style={{ width: "min(360px, calc(100% - 32px))" }}
      onCancel={(event) => { if (deleting) event.preventDefault(); }}>
    <h2>Şablonu sil</h2>
    <p>“{toDelete?.name}” şablonu silinsin mi?</p>
    <div className="dialog-actions">
      <button className="btn" type="button" autoFocus disabled={deleting} onClick={() => deleteDialog.current.close()}>Vazgeç</button>
      <button className="btn danger" type="button" disabled={deleting} onClick={() => deleteTemplate(toDelete)}>{deleting ? "Siliniyor…" : "Sil"}</button>
    </div>
  </dialog></>;
}

function CategoryForm({ categories }) {
  const [result, submit, pending] = useActionState(async (_, form) => saveAccounting(form), null);
  const [archiveResult, archive, archiving] = useActionState(async (_, form) => archiveCategory(form), null);
  return <details className="template-box" open={result?.ok === false ? true : undefined}>
    <summary>Gider kategorilerini yönet</summary>
    <form action={submit}>
      <input type="hidden" name="kind" value="category" />
      <label>Kategori adı<input name="name" required maxLength={100} /></label>
      <button className="btn" disabled={pending}>Kategori kaydet</button>
      {result && <p role={result.ok ? "status" : "alert"}>{result.ok ? "Kategori eklendi." : result.error}</p>}
    </form>
    {categories.length > 0 && <form action={archive}>
      <label>Arşivlenecek kategori<select name="category" defaultValue="" required>
        <option value="" disabled>Kategori seçin</option>
        {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <p>Arşivlenen kategori yeni giderlerde seçilemez. Eski kayıtlarda görünmeye devam eder.</p>
      <button className="btn danger" disabled={archiving}>Arşivle</button>
    </form>}
    {archiveResult && <p role={archiveResult.ok ? "status" : "alert"}>
      {archiveResult.ok ? "Kategori arşivlendi." : archiveResult.error}
    </p>}
  </details>;
}

export default function AccountingForms(props) {
  return <div className="accounting-forms">
    <EntryForm {...props} kind="income" label="+ Gelir ekle" />
    <EntryForm {...props} kind="expense" label="− Gider ekle" />
  </div>;
}
