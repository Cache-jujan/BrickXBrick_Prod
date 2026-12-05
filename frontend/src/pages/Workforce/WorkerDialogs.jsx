import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { Banner } from "../../components/ui/Banner";
import { extractErrorMessage } from "../../api/client";
import { useLocale } from "../../i18n/LocaleProvider";
import {
  hireWorker, rehireWorker, transferWorker, separateWorker, changeWorkerRate, findSimilarWorkers,
} from "../../api/workforceApi";
import { PAY_GROUPS, SEPARATION_REASONS, todayString, looksLikePesos } from "./workforceUi";
import "./WorkerDialogs.css";

function Dialog({ titleKey, titleId, onClose, children }) {
  const { t } = useLocale();
  // Escape closes the dialog, like clicking outside it.
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal wf-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <h2 id={titleId} className="modal-title">{t(titleKey)}</h2>
        {children}
      </div>
    </div>
  );
}

/** One form's busy state and server error. `run` throws nothing: it shows the error in the dialog. */
function useSubmit(t, onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await action();
      onDone(result);
    } catch (err) {
      setError(extractErrorMessage(err, t("wf.save_failed")));
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

function Actions({ onClose, busy, submitKey, submitVariant = "primary", disabled }) {
  const { t } = useLocale();
  return (
    <div className="modal-actions">
      <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
      <Button type="submit" variant={submitVariant} disabled={busy || disabled}>{busy ? t("wf.saving") : t(submitKey)}</Button>
    </div>
  );
}

function PayGroupSelect({ value, onChange }) {
  const { t } = useLocale();
  return (
    <Field as="select" label={t("wf.pay_group")} required value={value} onChange={(e) => onChange(e.target.value)}>
      {PAY_GROUPS.map((g) => <option key={g} value={g}>{t(`wf.group.${g}`)}</option>)}
    </Field>
  );
}

function ProjectSelect({ projects, value, onChange, required = false, label }) {
  const { t } = useLocale();
  return (
    <Field as="select" label={label} required={required} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{required ? t("wf.pick_project") : t("wf.no_site_yet")}</option>
      {projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
    </Field>
  );
}

/** How the person is paid: a daily rate (hours, overtime, lateness) or a flat amount every week. Not shown for immersion. */
function RateKindSelect({ payGroup, value, onChange }) {
  const { t } = useLocale();
  if (payGroup === "immersion") return null;
  return (
    <Field as="select" label={t("wf.rate_kind")} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="daily">{t("wf.kind.daily")}</option>
      <option value="flat_weekly">{t("wf.kind.flat_weekly")}</option>
    </Field>
  );
}

const rateLabelKey = (kind, payGroup) => (kind === "flat_weekly" ? "wf.weekly_amount" : payGroup === "immersion" ? "wf.weekly_allowance" : "wf.daily_rate");

/** Rate box: pesos typed as text, a peso sign in front, never turned into a float. */
function RateField({ label, value, onChange, error }) {
  return (
    <Field label={label} required prefix="₱" inputMode="decimal" autoComplete="off" value={value} error={error}
      onChange={(e) => onChange(e.target.value)} />
  );
}

export function HireDialog({ projects, onClose, onDone, onRehire }) {
  const { t } = useLocale();
  const [f, setF] = useState({ fullName: "", nickname: "", contactNumber: "", payGroup: "site", rateKind: "daily", position: "", startDate: todayString(), rate: "", projectId: "" });
  const [similar, setSimilar] = useState([]);
  const [rateError, setRateError] = useState("");
  const { busy, error, run } = useSubmit(t, onDone);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));

  async function checkName() {
    const name = f.fullName.trim();
    if (name.length < 3) { setSimilar([]); return; }
    try { setSimilar(await findSimilarWorkers(name)); } catch { setSimilar([]); }
  }

  function submit(e) {
    e.preventDefault();
    if (!looksLikePesos(f.rate)) { setRateError(t("wf.rate_invalid")); return; }
    setRateError("");
    run(() => hireWorker({
      fullName: f.fullName, nickname: f.nickname || undefined, contactNumber: f.contactNumber || undefined,
      payGroup: f.payGroup, ...(f.payGroup !== "immersion" ? { rateKind: f.rateKind } : {}), position: f.position || undefined,
      startDate: f.startDate, rate: f.rate.trim(), projectId: f.projectId || undefined,
    }));
  }

  return (
    <Dialog titleKey="wf.hire_title" titleId="wf-hire-title" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        {error && <Banner tone="error">{error}</Banner>}
        <Field label={t("wf.full_name")} required autoFocus value={f.fullName} onChange={(e) => set("fullName")(e.target.value)} onBlur={checkName} />
        {similar.length > 0 && (
          <div className="wf-similar" role="region" aria-label={t("wf.similar_title")}>
            <p className="wf-similar-title">{t("wf.similar_title")}</p>
            <ul>
              {similar.map((s) => (
                <li key={s.workerId}>
                  <span><strong>{s.fullName}</strong>{s.nickname ? ` “${s.nickname}”` : ""} · {s.workerCode} · {t(`wf.status.${s.status}`)}</span>
                  {s.status === "separated"
                    ? <button type="button" className="wf-link" onClick={() => onRehire(s)}>{t("wf.same_person_rehire")}</button>
                    : <span className="wf-similar-note">{t("wf.still_employed")}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="wf-two">
          <Field label={t("wf.nickname")} value={f.nickname} onChange={(e) => set("nickname")(e.target.value)} />
          <Field label={t("wf.contact")} inputMode="tel" value={f.contactNumber} onChange={(e) => set("contactNumber")(e.target.value)} />
        </div>
        <div className="wf-two">
          <PayGroupSelect value={f.payGroup} onChange={set("payGroup")} />
          <Field label={t("wf.position")} value={f.position} onChange={(e) => set("position")(e.target.value)} />
        </div>
        <div className="wf-two">
          <Field label={t("wf.start_date")} required type="date" value={f.startDate} onChange={(e) => set("startDate")(e.target.value)} />
          <RateKindSelect payGroup={f.payGroup} value={f.rateKind} onChange={set("rateKind")} />
        </div>
        <RateField label={t(rateLabelKey(f.rateKind, f.payGroup))} value={f.rate} onChange={set("rate")} error={rateError} />
        <ProjectSelect projects={projects} value={f.projectId} onChange={set("projectId")} label={t("wf.site")} />
        <Actions onClose={onClose} busy={busy} submitKey="wf.hire_submit" disabled={!f.fullName.trim() || !f.rate || !f.startDate} />
      </form>
    </Dialog>
  );
}

export function RehireDialog({ worker, caBalance, projects, onClose, onDone }) {
  const { t } = useLocale();
  const [f, setF] = useState({ payGroup: "site", rateKind: "daily", position: "", startDate: todayString(), rate: "", projectId: "" });
  const [rateError, setRateError] = useState("");
  const { busy, error, run } = useSubmit(t, onDone);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));

  function submit(e) {
    e.preventDefault();
    if (!looksLikePesos(f.rate)) { setRateError(t("wf.rate_invalid")); return; }
    setRateError("");
    run(() => rehireWorker(worker.workerId, {
      payGroup: f.payGroup, ...(f.payGroup !== "immersion" ? { rateKind: f.rateKind } : {}), position: f.position || undefined,
      startDate: f.startDate, rate: f.rate.trim(), projectId: f.projectId || undefined,
    }));
  }

  return (
    <Dialog titleKey="wf.rehire_title" titleId="wf-rehire-title" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        <p className="modal-body">{t("wf.rehire_intro", { name: worker.fullName, code: worker.workerCode })}</p>
        {Number(caBalance) > 0 && <Banner tone="info">{t("wf.rehire_ca", { amount: `₱${caBalance}` })}</Banner>}
        {error && <Banner tone="error">{error}</Banner>}
        <div className="wf-two">
          <PayGroupSelect value={f.payGroup} onChange={set("payGroup")} />
          <Field label={t("wf.position")} value={f.position} onChange={(e) => set("position")(e.target.value)} />
        </div>
        <div className="wf-two">
          <Field label={t("wf.start_date")} required type="date" value={f.startDate} onChange={(e) => set("startDate")(e.target.value)} />
          <RateKindSelect payGroup={f.payGroup} value={f.rateKind} onChange={set("rateKind")} />
        </div>
        <RateField label={t(f.rateKind === "flat_weekly" ? "wf.new_weekly_amount" : "wf.new_rate")} value={f.rate} onChange={set("rate")} error={rateError} />
        <ProjectSelect projects={projects} value={f.projectId} onChange={set("projectId")} label={t("wf.site")} />
        <Actions onClose={onClose} busy={busy} submitKey="wf.rehire_submit" disabled={!f.rate || !f.startDate} />
      </form>
    </Dialog>
  );
}

export function TransferDialog({ worker, projects, currentProjectId, onClose, onDone }) {
  const { t } = useLocale();
  const [projectId, setProjectId] = useState("");
  const [fromDate, setFromDate] = useState(todayString());
  const { busy, error, run } = useSubmit(t, onDone);
  const choices = projects.filter((p) => p.projectId !== currentProjectId);

  function submit(e) {
    e.preventDefault();
    run(() => transferWorker(worker.workerId, { projectId, fromDate }));
  }

  return (
    <Dialog titleKey="wf.transfer_title" titleId="wf-transfer-title" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        <p className="modal-body">{t("wf.transfer_intro", { name: worker.fullName })}</p>
        {error && <Banner tone="error">{error}</Banner>}
        <ProjectSelect projects={choices} value={projectId} onChange={setProjectId} required label={t("wf.new_site")} />
        <Field label={t("wf.from_date")} required type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        <Actions onClose={onClose} busy={busy} submitKey="wf.transfer_submit" disabled={!projectId || !fromDate} />
      </form>
    </Dialog>
  );
}

export function SeparateDialog({ worker, onClose, onDone }) {
  const { t, formatDate } = useLocale();
  const [f, setF] = useState({ lastDay: todayString(), reason: "", note: "" });
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useSubmit(t, onDone);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const reasonLabel = SEPARATION_REASONS.find(([v]) => v === f.reason)?.[1];

  function submit(e) {
    e.preventDefault();
    if (!confirming) { setConfirming(true); return; }
    run(() => separateWorker(worker.workerId, { lastDay: f.lastDay, reason: f.reason, note: f.note || undefined }));
  }

  return (
    <Dialog titleKey={confirming ? "wf.separate_confirm_title" : "wf.separate_title"} titleId="wf-separate-title" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        {error && <Banner tone="error">{error}</Banner>}
        {!confirming ? (
          <>
            <p className="modal-body">{t("wf.separate_intro", { name: worker.fullName })}</p>
            <Field label={t("wf.last_day")} required type="date" value={f.lastDay} onChange={(e) => set("lastDay")(e.target.value)} />
            <Field as="select" label={t("wf.reason")} required value={f.reason} onChange={(e) => set("reason")(e.target.value)}>
              <option value="">{t("wf.pick_reason")}</option>
              {SEPARATION_REASONS.map(([v, key]) => <option key={v} value={v}>{t(key)}</option>)}
            </Field>
            <Field as="textarea" rows={3} label={t("wf.note")} maxLength={500} value={f.note} onChange={(e) => set("note")(e.target.value)} />
          </>
        ) : (
          <Banner tone="warning" title={t("wf.separate_confirm_line", { name: worker.fullName, date: formatDate(f.lastDay), reason: t(reasonLabel) })}>
            {t("wf.separate_confirm_body")}
          </Banner>
        )}
        <div className="modal-actions">
          <Button type="button" variant="secondary" disabled={busy} onClick={confirming ? () => setConfirming(false) : onClose}>
            {confirming ? t("wf.back") : t("common.cancel")}
          </Button>
          <Button type="submit" variant="danger" disabled={busy || !f.reason || !f.lastDay}>
            {busy ? t("wf.saving") : confirming ? t("wf.separate_submit") : t("wf.continue")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function RateDialog({ worker, currentRate, currentKind = "daily", payGroup, onClose, onDone }) {
  const { t } = useLocale();
  const [f, setF] = useState({ amount: "", effectiveDate: todayString(), reason: "", rateKind: currentKind });
  const [amountError, setAmountError] = useState("");
  const { busy, error, run } = useSubmit(t, onDone);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const inPast = f.effectiveDate && f.effectiveDate < todayString();

  function submit(e) {
    e.preventDefault();
    if (!looksLikePesos(f.amount)) { setAmountError(t("wf.rate_invalid")); return; }
    setAmountError("");
    run(() => changeWorkerRate(worker.workerId, { amount: f.amount.trim(), effectiveDate: f.effectiveDate, reason: f.reason.trim(), ...(payGroup !== "immersion" ? { rateKind: f.rateKind } : {}) }));
  }

  return (
    <Dialog titleKey="wf.rate_title" titleId="wf-rate-title" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        <p className="modal-body">{t("wf.rate_intro", { name: worker.fullName, rate: currentRate })}</p>
        {error && <Banner tone="error">{error}</Banner>}
        <RateKindSelect payGroup={payGroup} value={f.rateKind} onChange={set("rateKind")} />
        <RateField label={t(f.rateKind === "flat_weekly" ? "wf.new_weekly_amount" : payGroup === "immersion" ? "wf.new_weekly_allowance" : "wf.new_rate")} value={f.amount} onChange={set("amount")} error={amountError} />
        <Field label={t("wf.effective_date")} required type="date" value={f.effectiveDate} onChange={(e) => set("effectiveDate")(e.target.value)} />
        {inPast && <Banner tone="warning">{t("wf.rate_past_warning")}</Banner>}
        <Field label={t("wf.reason")} required maxLength={200} value={f.reason} onChange={(e) => set("reason")(e.target.value)} />
        <Actions onClose={onClose} busy={busy} submitKey="wf.rate_submit" disabled={!f.amount || !f.effectiveDate || !f.reason.trim()} />
      </form>
    </Dialog>
  );
}
