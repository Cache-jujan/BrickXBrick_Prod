import { Link } from "react-router-dom";
import { Card } from "../ui/Card";
import { AlertCircleIcon } from "../ui/icons";
import { AccountIcon, ArrowRightIcon } from "../legal/LegalIcons";
import { UsersIcon } from "../layout/icons";
import { useLocale } from "../../i18n/LocaleProvider";
import "./AdminOverview.css";

const ROLE_ORDER = ["General Manager", "Project Manager", "Site Manager", "Purchaser", "System Administrator", "HR & Payroll Officer"];

// One summary tile. With `to`, the whole tile is a link and shows a chevron.
function Tile({ to, tone, icon, label, value, sub }) {
  const body = (
    <>
      <span className="ao-icon" aria-hidden="true">{icon}</span>
      <span className="ao-tile-text">
        <span className="ao-label">{label}</span>
        <strong className="ao-value">{value}</strong>
        <span className="ao-sub">{sub}</span>
      </span>
      {to && <span className="ao-chevron" aria-hidden="true"><ArrowRightIcon size={14} /></span>}
    </>
  );
  const cls = `ao-card ${tone ? `ao-${tone}` : ""}`;
  return to ? (
    <Link to={to} className={`${cls} ao-tile-link`}>{body}</Link>
  ) : (
    <Card className={cls}>{body}</Card>
  );
}

// What the System Administrator should see first: who can sign in and who is
// locked out. Below the numbers, what needs attention and the accounts by role.
export function AdminOverview({ overview }) {
  const { t } = useLocale();
  const o = overview;
  const nothingToDo = o.locked === 0;
  const roles = ROLE_ORDER.filter((r) => o.byRole?.[r]);

  return (
    <section className="ao" aria-label={t("admin_overview.title")}>
      <div className="ao-grid">
        <Tile
          to="/admin/users"
          icon={<UsersIcon />}
          label={t("admin_overview.active")}
          value={o.active}
          sub={t("admin_overview.inactive_sub", { count: o.inactive })}
        />
        <Tile
          to="/admin/users"
          tone={o.locked > 0 ? "warn" : ""}
          icon={<AccountIcon size={19} />}
          label={t("admin_overview.locked")}
          value={o.locked}
          sub={o.locked > 0 ? t("admin_overview.locked_sub") : t("admin_overview.none_locked")}
        />
      </div>

      <div className="ao-split">
        <Card className="ao-panel">
          <div className="ao-panel-head">
            <span className="ao-icon ao-icon-sm" aria-hidden="true"><AlertCircleIcon size={18} /></span>
            <h2 className="ao-panel-title">{t("admin_overview.attention_title")}</h2>
          </div>
          {nothingToDo ? (
            <p className="ao-clear">{t("admin_overview.attention_none")}</p>
          ) : (
            <Link className="ao-line" to="/admin/users">
              {t("admin_overview.locked_line", { count: o.locked })}
            </Link>
          )}
        </Card>

        <Card className="ao-panel">
          <div className="ao-panel-head">
            <h2 className="ao-panel-title">{t("admin_overview.by_role")}</h2>
          </div>
          <ul className="ao-list">
            {roles.map((r) => (
              <li key={r} className="ao-role">
                <span>{r}</span>
                <strong className="ao-count">{o.byRole[r]}</strong>
              </li>
            ))}
          </ul>
          <Link className="ao-foot-link" to="/admin/users">
            {t("admin_overview.manage_accounts")} <ArrowRightIcon size={14} />
          </Link>
        </Card>
      </div>
    </section>
  );
}
