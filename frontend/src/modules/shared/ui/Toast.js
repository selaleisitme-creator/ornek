"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import ConfirmDialog from "./ConfirmDialog";

// Mounted once in PanelShell. Short messages expire automatically and action toasts
// stay available while the operator interacts with them.
const ToastContext = createContext(() => {});
function ToastItem({ toast, confirming, onRemove, onUndo }) {
  const [interacting, setInteracting] = useState(false);
  const { id, tone, message, group, undo, link } = toast;

  useEffect(() => {
    if (link) return;
    if (undo && (confirming || interacting)) return;
    const timer = window.setTimeout(() => onRemove(id), undo ? 15_000 : 4000);
    return () => window.clearTimeout(timer);
  }, [confirming, id, interacting, link, onRemove, undo]);

  return (
    <div className={`ui-toast ui-toast-${tone}${group === "appointment" ? " ui-toast-appointment" : ""}`}
      onMouseEnter={() => setInteracting(true)} onMouseLeave={() => setInteracting(false)}
      onFocus={() => setInteracting(true)} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setInteracting(false);
      }}
    >
      <span role={tone === "error" ? "alert" : "status"}>{message}</span>
      {(undo || link) && (
        <div className="ui-toast-actions">
          {link && <a href={link.href} target="_blank" rel="noopener noreferrer" onClick={link.onOpen}>WhatsApp’a git</a>}
          {undo && <button type="button" onClick={() => onUndo(toast)}>Geri al</button>}
          <button type="button" aria-label="Bildirimi kapat" className="ui-toast-close" onClick={() => onRemove(id)}>×</button>
        </div>
      )}
    </div>
  );
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [confirming, setConfirming] = useState(null);
  const [undoing, setUndoing] = useState(false);

  const show = useCallback((message, tone = "success", options = {}) => {
    const id = crypto.randomUUID();
    setToasts((list) => [
      ...list.filter((item) => !options.group || item.group !== options.group),
      { id, message, tone, ...options },
    ]);
  }, []);

  const remove = useCallback((id) => {
    setToasts((list) => list.filter((toast) => toast.id !== id));
  }, []);

  async function confirmUndo() {
    if (!confirming || undoing) return;
    setUndoing(true);
    try {
      const result = await confirming.undo.run();
      if (!result?.ok) {
        show(result?.error ?? "İşlem geri alınamadı.", "error");
      } else {
        remove(confirming.id);
        show("İşlem geri alındı.", "success", { group: confirming.group });
      }
    } catch {
      show("İşlem geri alınamadı.", "error");
    } finally {
      setUndoing(false);
      setConfirming(null);
    }
  }

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="ui-toasts">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} confirming={confirming?.id === toast.id}
            onRemove={remove} onUndo={setConfirming} />
        ))}
      </div>
      {confirming && <ConfirmDialog open title="İşlemi geri al"
        message={confirming.undo.message}
        confirmLabel="Geri almayı onayla" busy={undoing}
        onConfirm={confirmUndo} onCancel={() => { if (!undoing) setConfirming(null); }}
      />}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
