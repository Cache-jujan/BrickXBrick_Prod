import { Card } from "../../components/ui/Card";
import { useLocale } from "../../i18n/LocaleProvider";
import "./HRHomePage.css";

// Placeholder for the HR & Payroll area. The workforce, attendance and payroll screens are added here.
export function HRHomePage() {
  const { t } = useLocale();
  return (
    <div className="hr-home">
      <h1>{t("nav.hr_payroll")}</h1>
      <Card className="hr-home-card">
        <h2 className="hr-home-title">{t("hr.coming_soon_title")}</h2>
        <p className="hr-home-body">{t("hr.coming_soon_body")}</p>
      </Card>
    </div>
  );
}
