import { useEffect, useRef, useState } from "react";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { extractErrorMessage } from "../../api/client";
import {
  deleteTaskDocument,
  getTaskDocumentUrl,
  listTaskDocuments,
  uploadTaskDocument,
} from "../../api/taskDocumentsApi";
import { updateTaskInstruction } from "../../api/tasksApi";
import { useLocale } from "../../i18n/LocaleProvider";
import "./TaskDocumentsDialog.css";

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_INSTRUCTION = 500;
const DATETIME_OPTIONS = { dateStyle: "medium", timeStyle: "short" };

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Documents for one Planning task. canEdit is false when the task is already
// completed or the project is closed: the list is then read-only. With onComplete
// the dialog also marks the task done, once at least one file is attached.
export function TaskDocumentsDialog({ task, canEdit, onClose, onComplete, canEditInstruction, onInstructionSaved }) {
  const { t, formatDate } = useLocale();
  const [documents, setDocuments] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const [instruction, setInstruction] = useState(task.attachmentinstruction || "");
  const [editingInstruction, setEditingInstruction] = useState(false);
  const [instructionDraft, setInstructionDraft] = useState("");
  // The document waiting on the "Remove?" confirmation modal.
  const [removing, setRemoving] = useState(null);

  async function load() {
    try {
      setDocuments(await listTaskDocuments(task.taskid));
    } catch (err) {
      setError(extractErrorMessage(err, t("docs.err_load")));
      setDocuments((current) => current || []);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.taskid]);

  async function handleFile(event) {
    const file = event.target.files?.[0];
    event.target.value = ""; // allow picking the same file again
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type)) {
      setError(t("docs.err_type"));
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(t("docs.err_size"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await uploadTaskDocument(task.taskid, file);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, t("docs.err_attach")));
    } finally {
      setBusy(false);
    }
  }

  function startEditInstruction() {
    setInstructionDraft(instruction);
    setEditingInstruction(true);
    setError("");
  }

  async function handleSaveInstruction() {
    if (instructionDraft.trim().length > MAX_INSTRUCTION) {
      setError(t("docs.instruction_too_long"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await updateTaskInstruction(task.taskid, instructionDraft.trim() || null);
      setInstruction(updated.attachmentinstruction || "");
      setEditingInstruction(false);
      onInstructionSaved?.(updated);
    } catch (err) {
      setError(extractErrorMessage(err, t("errors.save_changes")));
    } finally {
      setBusy(false);
    }
  }

  async function handleComplete() {
    setBusy(true);
    setError("");
    try {
      await onComplete(task);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, t("errors.complete_task")));
      setBusy(false);
    }
  }

  async function handleOpen(doc) {
    // Open the tab now, from the click, so popup blockers allow it; point it
    // at the file once the server has given us the link.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setError("");
    try {
      const { url } = await getTaskDocumentUrl(task.taskid, doc.documentID);
      if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (err) {
      if (tab) tab.close();
      setError(extractErrorMessage(err, t("docs.err_open")));
    }
  }

  async function handleRemove(doc) {
    setRemoving(null);
    setBusy(true);
    setError("");
    try {
      await deleteTaskDocument(task.taskid, doc.documentID);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, t("docs.err_remove")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <div className="modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal task-docs" role="dialog" aria-modal="true" aria-labelledby="task-docs-title" onClick={(ev) => ev.stopPropagation()}>
        <h2 id="task-docs-title" className="modal-title">{t("docs.title", { name: task.taskname })}</h2>

        {editingInstruction ? (
          <div className="task-docs-instruction-edit">
            <textarea
              className="task-docs-instruction-input"
              value={instructionDraft}
              maxLength={MAX_INSTRUCTION}
              placeholder={t("docs.instruction_placeholder")}
              aria-label={t("docs.instruction_edit")}
              onChange={(ev) => setInstructionDraft(ev.target.value)}
              disabled={busy}
              rows={3}
            />
            <div className="task-docs-instruction-actions">
              <Button variant="secondary" onClick={() => setEditingInstruction(false)} disabled={busy}>{t("common.cancel")}</Button>
              <Button onClick={handleSaveInstruction} disabled={busy}>{t("docs.instruction_save")}</Button>
            </div>
          </div>
        ) : (
          <>
            {instruction && <Banner tone="info" title={instruction} />}
            {canEditInstruction && (
              <button type="button" className="task-docs-instruction-link" onClick={startEditInstruction} disabled={busy}>
                {t("docs.instruction_edit")}
              </button>
            )}
          </>
        )}

        {error && <Banner tone="error" title={error} />}

        {documents === null ? (
          <p className="modal-body">{t("common.loading")}</p>
        ) : documents.length === 0 ? (
          <p className="modal-body">{t("docs.none")}</p>
        ) : (
          <ul className="task-docs-list">
            {documents.map((doc) => (
              <li key={doc.documentID} className="task-docs-item">
                <div className="task-docs-info">
                  <button type="button" className="task-docs-name" onClick={() => handleOpen(doc)}>
                    {doc.fileName}
                  </button>
                  <span className="task-docs-meta">
                    {formatSize(doc.sizeBytes)} · {doc.uploadedByName || t("common.unknown_user")} · {formatDate(doc.uploadedAt, DATETIME_OPTIONS)}
                  </span>
                </div>
                {canEdit && (
                  <button type="button" className="task-docs-remove" onClick={() => setRemoving(doc)} disabled={busy}>
                    {t("common.remove")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {!canEdit && documents !== null && (
          <p className="task-docs-locked">{t("docs.locked")}</p>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
          onChange={handleFile}
          hidden
        />
        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{t("pd.close")}</Button>
          {canEdit && (
            <Button onClick={() => inputRef.current?.click()} disabled={busy}>
              {busy ? t("common.working") : t("docs.attach")}
            </Button>
          )}
          {canEdit && onComplete && (
            <Button onClick={handleComplete} disabled={busy || documents === null || documents.length === 0}>
              {t("pd.mark_done")}
            </Button>
          )}
        </div>
        {canEdit && onComplete && documents !== null && documents.length === 0 && (
          <p className="task-docs-hint">{t("pd.mark_done_blocked")}</p>
        )}
        {canEdit && !instruction && <p className="task-docs-hint">{t("docs.hint")}</p>}
      </div>
    </div>
    {removing && (
      <div className="modal-overlay" role="presentation" onClick={() => setRemoving(null)}>
        <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="task-docs-remove-title" onClick={(ev) => ev.stopPropagation()}>
          <h2 id="task-docs-remove-title" className="modal-title">{t("common.remove")}</h2>
          <p className="modal-body">{t("docs.confirm_remove", { name: removing.fileName })}</p>
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setRemoving(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" onClick={() => handleRemove(removing)}>{t("common.remove")}</Button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
