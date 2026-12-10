"use client";
/* eslint-disable @next/next/no-img-element -- 22 px logos from public/ or a local preview blob; next/image adds nothing here */

import { useEffect, useRef, useState } from "react";
import Modal from "@/modules/shared/ui/Modal";
import ConfirmDialog from "@/modules/shared/ui/ConfirmDialog";
import { useToast } from "@/modules/shared/ui/Toast";
import { SOURCE_PRESETS } from "../homeRules";
import { addReferralSource, editReferralSource, removeReferralSource, saveReferralVisibility } from "../server/actions";
import { IconError, resizeIcon } from "./resizeIcon";
import SourceIcon from "./SourceIcon";

function ReferralLink({ source, onCopy }) {
  return (
    <div className="home-source-link">
      <input className="ui-input" readOnly value={source.link}
        aria-label={`${source.name} randevu linki`} onFocus={(event) => event.target.select()} />
      <button type="button" className="home-source-tool" onClick={() => onCopy(source.link)}>Kopyala</button>
    </div>
  );
}

// "Gösterilecek kaynaklar" (son.html): tick which sources the table shows (shared by everyone), delete one, or add a
// new one with a logo: one of the drawn marks in public/source-icons, or a picture uploaded from the computer.
// Deleting only hides the source (active = false); old appointments keep it.
export default function ReferralSourcePicker({ sources, canManageSources }) {
  const toast = useToast();
  const fileInput = useRef(null);
  const errorMessage = useRef(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState({});
  const [name, setName] = useState("");
  const [logo, setLogo] = useState(null); // { preset, label } or { file, url }
  const [gallery, setGallery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [showLinks, setShowLinks] = useState(false);
  const selected = sources.find((source) => source.id === selectedId);
  const linkedSources = sources.filter((source) => source.link);
  const linksAreLocal = linkedSources.some((source) => ["127.0.0.1", "localhost", "[::1]"].includes(new URL(source.link).hostname));

  // The preview of an uploaded picture is a blob: URL; it is released when the choice changes.
  useEffect(() => () => logo?.url && URL.revokeObjectURL(logo.url), [logo]);
  useEffect(() => {
    if (error) errorMessage.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  function resetNew() {
    setSelectedId(null);
    setName("");
    setLogo(null);
    setGallery(false);
  }

  function start() {
    setPicked(Object.fromEntries(sources.map((source) => [source.id, source.visible])));
    resetNew();
    setError(null);
    setShowLinks(false);
    setOpen(true);
  }

  function closeSourceEditor() {
    resetNew();
    setError(null);
  }

  async function save() {
    const changes = sources
      .filter((source) => Object.hasOwn(picked, source.id) && picked[source.id] !== source.visible)
      .map((source) => ({ id: source.id, visible: picked[source.id] }));
    if (!changes.length) return setOpen(false);
    setBusy(true);
    const result = await saveReferralVisibility(changes);
    setBusy(false);
    if (!result?.ok) return setError(result?.error ?? "Kaydedilemedi.");
    toast("Kaynak seçimi kaydedildi.");
    setOpen(false);
  }

  function selectSource(source) {
    setSelectedId(source.id);
    setName(source.name);
    setLogo(null);
    setGallery(false);
    setError(null);
  }

  async function copyLink(link) {
    try {
      const anchor = document.createElement("a");
      anchor.href = link;
      anchor.textContent = link;
      try {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": new Blob([link], { type: "text/plain" }),
          "text/html": new Blob([anchor.outerHTML], { type: "text/html" }),
        })]);
      } catch {
        await navigator.clipboard.writeText(link);
      }
      toast("Link kopyalandı.");
    } catch {
      setError("Link kopyalanamadı. Adresi seçip kopyalayabilirsiniz.");
    }
  }

  function choosePreset(preset) {
    setLogo({ preset: preset.key, label: preset.label });
    if (!name.trim()) setName(preset.label);
    setGallery(false);
    setError(null);
  }

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const small = await resizeIcon(file);
      setLogo({ file: small, url: URL.createObjectURL(small) });
      setGallery(false);
      setError(null);
    } catch (problem) {
      setError(problem instanceof IconError ? problem.message : "Logo hazırlanamadı.");
    }
  }

  async function saveSource(event) {
    event.preventDefault();
    if (!selected && !logo) return setError("Kaynağı eklemeden önce bir simge seçin ya da logo yükleyin.");
    const form = new FormData();
    form.set("name", name);
    if (logo?.preset) form.set("preset", logo.preset);
    if (logo?.file) form.set("icon", logo.file);
    setBusy(true);
    setError(null);
    const result = selected ? await editReferralSource(selected.id, form) : await addReferralSource(form);
    setBusy(false);
    if (!result?.ok) return setError(result?.error ?? "Kaynak kaydedilemedi.");
    if (!selected) setPicked((current) => ({ ...current, [result.data.id]: true }));
    resetNew();
    toast(selected ? "Kaynak güncellendi." : `"${result.data.name}" eklendi.`);
  }

  async function confirmRemove() {
    setBusy(true);
    const result = await removeReferralSource(removing.id);
    setBusy(false);
    if (!result?.ok) setError(result?.error ?? "Kaynak silinemedi.");
    else {
      if (removing.id === selectedId) resetNew();
      toast(`"${removing.name}" silindi.`);
    }
    setRemoving(null);
  }

  const logoText = logo?.preset ? `${logo.label} simgesi seçildi` : logo?.file ? "Bilgisayardan logo seçildi"
    : selected ? "Mevcut simge" : "Henüz logo seçilmedi";

  const sourceFields = (
    <>
      {canManageSources && <form id="home-source-form" className="home-source-add" onSubmit={saveSource}>
        <label className={selected ? "ui-label" : "ui-visually-hidden"} htmlFor="home-source-name">{selected ? "Kaynak adı" : "Yeni kaynak adı"}</label>
        <input
          id="home-source-name"
          className="ui-input"
          placeholder={selected ? undefined : "Yeni kaynak adı (ör. TikTok, Tavsiye)"}
          maxLength={40}
          value={name}
          onChange={(event) => { setName(event.target.value); setError(null); }}
        />
        <button type="button" className="ui-button ui-button-ghost" aria-expanded={gallery} onClick={() => setGallery((value) => !value)}>
          {selected ? "Simgeyi değiştir" : "＋ Simge ekle"}
        </button>
        <span className="home-source-chosen" aria-live="polite">
          {logo?.preset && <img src={`/source-icons/${logo.preset}.svg`} alt="" width={22} height={22} />}
          {logo?.url && <img src={logo.url} alt="" width={22} height={22} />}
          {!logo && selected && <SourceIcon icon={selected.icon} />}
          {logoText}
        </span>
        {!selected && (
          <button type="submit" className="ui-button ui-button-primary" disabled={busy || !name.trim() || !logo}>
            Kaynağı ekle
          </button>
        )}
      </form>}

      {error && <p className="ui-error" ref={errorMessage} role="alert">{error}</p>}

      {gallery && (
        <div className="home-source-gallery" role="group" aria-label="Platform simgeleri">
          {SOURCE_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              className={`home-source-preset${logo?.preset === preset.key ? " on" : ""}`}
              aria-pressed={logo?.preset === preset.key}
              onClick={() => choosePreset(preset)}
            >
              <img src={`/source-icons/${preset.key}.svg`} alt="" width={22} height={22} />
              {preset.label}
            </button>
          ))}
          <button type="button" className="home-source-preset home-source-upload" onClick={() => fileInput.current?.click()}>
            <span aria-hidden="true">＋</span>
            Bilgisayardan logo yükle
          </button>
          <input ref={fileInput} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={chooseFile} />
        </div>
      )}
    </>
  );

  return (
    <>
      <button type="button" className="home-source-tool" onClick={start}>
        Kaynakları seç
      </button>

      {showLinks ? (
        <Modal
          key="links"
          open={open}
          onClose={() => { setError(null); setShowLinks(false); }}
          title="Randevu linkleri"
          footer={<button type="button" className="ui-button ui-button-ghost" onClick={() => { setError(null); setShowLinks(false); }}>Kaynaklara dön</button>}
        >
          {linkedSources.length ? (
            <div className="home-source-links">
              <table>
                <thead><tr><th scope="col">Kaynak</th><th scope="col">Randevu linki</th></tr></thead>
                <tbody>
                  {linkedSources.map((source) => (
                    <tr key={source.id}>
                      <th scope="row"><span className="home-source-name"><SourceIcon icon={source.icon} /><b>{source.name}</b></span></th>
                      <td><ReferralLink source={source} onCopy={copyLink} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="home-referrals-empty">Henüz randevu linki yok.</p>}
          {linksAreLocal && <p className="home-referrals-empty">127.0.0.1 ve localhost adresleri yalnızca bu bilgisayarda açılır.</p>}
          {error && <p className="ui-error" role="alert">{error}</p>}
        </Modal>
      ) : selected ? (
        <Modal
          key="source-editor"
          open={open}
          onClose={closeSourceEditor}
          title={canManageSources ? "Kaynağı düzenle" : selected.name}
          footer={
            <>
              <button type="button" className="ui-button ui-button-ghost" onClick={closeSourceEditor} disabled={busy}>
                Kaynaklara dön
              </button>
              {canManageSources && (
                <button type="submit" form="home-source-form" className="ui-button ui-button-primary" disabled={busy || !name.trim()}>
                  {busy ? "Kaydediliyor…" : "Değişiklikleri kaydet"}
                </button>
              )}
            </>
          }
        >
          <div className="home-source-manager home-source-editor">
            {selected.link && (
              <div className="home-source-details">
                <span className="ui-label">Randevu linki</span>
                <ReferralLink source={selected} onCopy={copyLink} />
              </div>
            )}
            {sourceFields}
          </div>
        </Modal>
      ) : <Modal
        key="sources"
        open={open}
        onClose={() => setOpen(false)}
        eyebrow="Randevu kaynakları"
        title="Gösterilecek kaynaklar"
        size="lg"
        footer={
          <>
            <button type="button" className="ui-button ui-button-ghost" onClick={() => setOpen(false)}>
              Vazgeç
            </button>
            <button type="button" className="ui-button ui-button-primary" onClick={save} disabled={busy}>
              {busy ? "Bekleyin…" : "Seçimi kaydet"}
            </button>
          </>
        }
      >
        <div className="home-source-manager">
          <div className="home-source-toolbar">
            <p className="home-history-hint">Tabloda görünmesini istediğiniz kaynakları işaretleyin.</p>
            <button type="button" className="home-source-tool" aria-haspopup="dialog" onClick={() => { setError(null); setShowLinks(true); }}>
              Linkleri listele
            </button>
          </div>
          <ul className="home-source-grid">
            {sources.map((source) => (
              <li key={source.id} className="home-source-item">
                <input
                  type="checkbox"
                  aria-label={`${source.name} tabloda görünsün`}
                  checked={picked[source.id] ?? source.visible}
                  onChange={(event) => setPicked((current) => ({ ...current, [source.id]: event.target.checked }))}
                />
                <button type="button" className="home-source-edit" aria-haspopup="dialog"
                  onClick={() => selectSource(source)} disabled={busy}>
                  <SourceIcon icon={source.icon} />
                  <b>{source.name}</b>
                </button>
                <button type="button" className="home-source-remove" onClick={() => setRemoving(source)} disabled={busy}>
                  Sil
                </button>
              </li>
            ))}
          </ul>

          {sourceFields}
          {canManageSources && <p className="home-history-hint">Kaynağı eklemeden önce platform simgesi seçin veya bilgisayarınızdan logo yükleyin.</p>}
        </div>
      </Modal>}

      <ConfirmDialog
        open={Boolean(removing)}
        title="Kaynağı sil"
        message={removing ? `"${removing.name}" listeden ve seçim kutularından kalkar. Eski randevular kaynağını korur.` : ""}
        confirmLabel="Sil"
        danger
        busy={busy}
        onConfirm={confirmRemove}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
}
