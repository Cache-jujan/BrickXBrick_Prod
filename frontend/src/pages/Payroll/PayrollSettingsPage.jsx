import { useEffect, useMemo, useState } from "react";
import { getPayrollSettings, updatePayrollSettings } from "../../api/payrollSettingsApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Banner } from "../../components/ui/Banner";
import { useLocale } from "../../i18n/LocaleProvider";
import "./PayrollSettingsPage.css";

const CAN_EDIT = ["General Manager", "HR & Payroll Officer"];

// Shown text for a value: a day or choice gets its translated name, a number stays as it is.
function useShow() {
  const { t } = useLocale();
  return (s, value) => {
    if (s.key === "ca_day") return t(`payrollSettings.day.${value}`);
    if (s.key === "pay_run_requires_pm_ack") return t(`payrollSettings.ack.${value}`);
    if (["ca_deduct_ojt", "ca_deduct_immersion", "office_leave_paid"].includes(s.key)) return t(`payrollSettings.onoff.${value}`);
    return String(value);
  };
}

function SettingRow({ s, value, error, disabled, onChange, show }) {
  const { t } = useLocale();
  const id = `ps-${s.key}`;
  const hintId = `${id}-hint`;
  const unit = s.unit ? t(`payrollSettings.unit.${s.unit}`) : null;
  const range = s.min !== null && s.max !== null ? t("payrollSettings.range", { min: s.min, max: s.max }) : null;
  const hint = s.type === "paydays" ? t("payrollSettings.paydays_hint") : range;
  return (
    <div className="ps-row">
      <label className="ps-label" htmlFor={id}>{t(s.labelKey)}</label>
      <div className="ps-control">
        {s.type === "enum" ? (
          <select id={id} className={`field-control ps-input ps-input-${s.type} ${error ? "field-control-error" : ""}`} value={value} disabled={disabled}
            aria-describedby={hintId} onChange={(e) => onChange(e.target.value)}>
            {s.options.map((o) => <option key={o} value={o}>{show(s, o)}</option>)}
          </select>
        ) : (
          <input id={id} className={`field-control ps-input ps-input-${s.type} ${error ? "field-control-error" : ""}`} value={value} disabled={disabled}
            inputMode={s.type === "int" ? "numeric" : s.type === "decimal" ? "decimal" : "text"}
            aria-describedby={hintId} aria-invalid={error ? "true" : undefined} onChange={(e) => onChange(e.target.value)} />
        )}
        {unit && <span className="ps-unit">{unit}</span>}
      </div>
      <p className="ps-hint" id={hintId}>
        {error ? <span className="ps-error">{s.type === "paydays" ? t("payrollSettings.paydays_hint") : s.type === "enum" ? t("payrollSettings.invalid_choice") : t("payrollSettings.invalid_range", { min: s.min, max: s.max })}</span> : hint}
        {" "}<span className="ps-default">{t("payrollSettings.default", { value: show(s, s.default) })}</span>
      </p>
    </div>
  );
}

export function PayrollSettingsPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const show = useShow();
  const canEdit = CAN_EDIT.includes(user?.role);
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  function take(result) {
    setData(result);
    setDraft(Object.fromEntries(result.settings.map((s) => [s.key, String(s.value)])));
  }

  useEffect(() => {
    let live = true;
    getPayrollSettings()
      .then((r) => { if (live) take(r); })
      .catch((err) => { if (live) setLoadError(extractErrorMessage(err, t("payrollSettings.load_failed"))); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changes = useMemo(() => {
    if (!data) return {};
    const out = {};
    for (const s of data.settings) if (draft[s.key] !== String(s.value)) out[s.key] = draft[s.key];
    return out;
  }, [data, draft]);
  const changed = Object.keys(changes).length;

  async function save(e) {
    e.preventDefault();
    if (!changed || saving) return;
    setSaving(true); setSaveError(""); setFieldErrors({}); setSaved(false);
    try {
      take(await updatePayrollSettings(changes));
      setSaved(true);
    } catch (err) {
      const list = err?.response?.data?.fieldErrors;
      if (Array.isArray(list)) {
        setFieldErrors(Object.fromEntries(list.map((x) => [x.field, true])));
        setSaveError(t("payrollSettings.fix_errors"));
      } else {
        setSaveError(extractErrorMessage(err, t("payrollSettings.save_failed")));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="ps-page">
      <h1>{t("payrollSettings.title")}</h1>
      <p className="ps-intro">{t("payrollSettings.intro")}</p>
      {loadError && <Banner tone="error">{loadError}</Banner>}
      {!canEdit && data && <Banner tone="info">{t("payrollSettings.read_only")}</Banner>}
      {data && (
        <form onSubmit={save} noValidate>
          {data.groups.map((g) => (
            <Card key={g} className="ps-card">
              <h2 className="ps-group">{t(`payrollSettings.group.${g}`)}</h2>
              {data.settings.filter((s) => s.group === g).map((s) => (
                <SettingRow key={s.key} s={s} show={show} value={draft[s.key] ?? ""} error={fieldErrors[s.key]} disabled={!canEdit || saving}
                  onChange={(v) => { setSaved(false); setDraft((d) => ({ ...d, [s.key]: v })); }} />
              ))}
            </Card>
          ))}
          {canEdit && (
            <div className="ps-bar">
              <div className="ps-status" role="status" aria-live="polite">
                {saveError ? <span className="ps-error">{saveError}</span> : saved && !changed ? t("payrollSettings.saved") : !changed ? t("payrollSettings.nothing_changed") : ""}
              </div>
              <Button type="submit" disabled={!changed || saving}>{saving ? t("payrollSettings.saving") : t("payrollSettings.save")}</Button>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
