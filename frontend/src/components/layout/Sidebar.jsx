import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import {
  GridIcon, FolderIcon, UsersIcon, ChevronIcon, InboxIcon, WalletIcon, ReceiptPlusIcon,
  BarChartIcon, HistoryIcon, TicketIcon, PlusSquareIcon, ClipboardCheckIcon, GearIcon,
} from "./icons";
import { useLocale } from "../../i18n/LocaleProvider";
import { Avatar } from "../ui/Avatar";

import "./Sidebar.css";

// Split receipt is the exception, so it is not in the sidebar: it is a link on the Submit expense page.

const NAV_BY_ROLE = {
  "General Manager": [
    { to: "/dashboard/gm", label: "nav.dashboard", icon: GridIcon },
    { to: "/projects", label: "nav.projects", icon: FolderIcon },
    { to: "/requests", label: "nav.open_requests", icon: InboxIcon },
    { to: "/expenses", label: "nav.expenses", icon: WalletIcon, end: true },
    { to: "/expenses/new", label: "nav.submit_expense", icon: ReceiptPlusIcon, end: true },
    { to: "/reports", label: "nav.reports", icon: BarChartIcon },
    { to: "/payroll/labor-cost", label: "nav.labor_cost", icon: BarChartIcon },
    { to: "/audit", label: "nav.activity_log", icon: HistoryIcon },
    { to: "/hr", label: "nav.hr_payroll", icon: UsersIcon, end: true },
    { to: "/attendance", label: "nav.attendance", icon: ClipboardCheckIcon },
    { to: "/payroll/runs", label: "nav.pay_runs", icon: WalletIcon },
    { to: "/payroll/cash-advances", label: "nav.cash_advances", icon: WalletIcon },
    { to: "/payroll/disputes", label: "nav.disputes", icon: InboxIcon },
    { to: "/payroll/office-attendance", label: "nav.office_attendance", icon: ClipboardCheckIcon },
    { to: "/hr/workers", label: "nav.workforce", icon: UsersIcon },
    { to: "/hr/payroll-settings", label: "nav.payroll_settings", icon: GearIcon },
  ],
  "Project Manager": [
    { to: "/dashboard/pm", label: "nav.dashboard", icon: GridIcon },
    { to: "/tickets/queue", label: "nav.tickets", icon: TicketIcon },
    { to: "/tasks/progress-review", label: "nav.progress_review", icon: ClipboardCheckIcon },
    { to: "/projects", label: "nav.projects", icon: FolderIcon },
    { to: "/attendance", label: "nav.attendance", icon: ClipboardCheckIcon },
    { to: "/payroll/runs", label: "nav.pay_runs", icon: WalletIcon },
    { to: "/payroll/cash-advances", label: "nav.cash_advances", icon: WalletIcon },
    { to: "/payroll/disputes", label: "nav.disputes", icon: InboxIcon },
    { to: "/payroll/labor-cost", label: "nav.labor_cost", icon: BarChartIcon },
    { to: "/requests", label: "nav.open_requests", icon: InboxIcon },
    { to: "/expenses", label: "nav.expenses", icon: WalletIcon, end: true },
    { to: "/expenses/new", label: "nav.submit_expense", icon: ReceiptPlusIcon, end: true },
  ],
  "Site Manager": [
    { to: "/dashboard/sm", label: "nav.dashboard", icon: GridIcon },
    { to: "/tickets/new", label: "nav.create_ticket", icon: PlusSquareIcon },
  ],
  Purchaser: [
  {
    to: "/dashboard/purchaser",
    label: "nav.dashboard",
    icon: GridIcon,
  },
  {
    to: "/expenses",
    label: "nav.my_expenses",
    icon: WalletIcon,
  },
],

  "HR & Payroll Officer": [
    { to: "/hr", label: "nav.hr_payroll", icon: UsersIcon, end: true },
    { to: "/attendance", label: "nav.attendance", icon: ClipboardCheckIcon },
    { to: "/payroll/runs", label: "nav.pay_runs", icon: WalletIcon },
    { to: "/payroll/cash-advances", label: "nav.cash_advances", icon: WalletIcon },
    { to: "/payroll/disputes", label: "nav.disputes", icon: InboxIcon },
    { to: "/payroll/office-attendance", label: "nav.office_attendance", icon: ClipboardCheckIcon },
    { to: "/hr/workers", label: "nav.workforce", icon: UsersIcon },
    { to: "/hr/payroll-settings", label: "nav.payroll_settings", icon: GearIcon },
    { to: "/audit", label: "nav.activity_log", icon: HistoryIcon },
  ],

  "System Administrator": [
    { to: "/dashboard/admin", label: "nav.dashboard", icon: GridIcon },
    { to: "/admin/users", label: "nav.user_accounts", icon: UsersIcon },
    { to: "/admin/vendors", label: "nav.vendor_list", icon: ClipboardCheckIcon },
  ],
};

// A group (e.g. "Submit expense") is on the current page when the page is the group or one of its children.
const groupIsCurrent = (link, pathname) =>
  Boolean(link.children) && (pathname === link.to || link.children.some((c) => c.to === pathname));

export function Sidebar({ mobileOpen = false, onNavigate }) {
  const { t } = useLocale();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const links = NAV_BY_ROLE[user?.role] || [];
  // Groups the person opened, plus the one the current page is in.
  const [openGroups, setOpenGroups] = useState(() => new Set());

  // Arriving on a page inside a group opens that group; leaving it does not close it again.
  useEffect(() => {
    const current = links.filter((l) => groupIsCurrent(l, pathname)).map((l) => l.to);
    if (current.length === 0) return;
    setOpenGroups((open) => (current.every((to) => open.has(to)) ? open : new Set([...open, ...current])));
  }, [pathname, links]);

  function toggleGroup(to) {
    setOpenGroups((open) => {
      const next = new Set(open);
      if (next.has(to)) next.delete(to);
      else next.add(to);
      return next;
    });
  }
  return (
    <div className="sidebar-slot">
      <aside className={"sidebar" + (mobileOpen ? " sidebar-open" : "")}>
        <div className="sidebar-brand">
          <img src="/images/logo.png" alt="" className="sidebar-logo" />
          <span className="sidebar-brand-name">
            JJC-R
          </span>
        </div>

        <nav className="sidebar-nav">
          {links.map((link) => {
            const Icon = link.icon;
            const hasChildren = Boolean(link.children);
            const groupOpen = hasChildren && openGroups.has(link.to);
            return (
              <div key={link.to} className="sidebar-item">
                <NavLink
                  to={link.to}
                  end={link.to.startsWith("/dashboard") || Boolean(link.end)}
                  className={({ isActive }) =>
                    "sidebar-link" + (isActive ? " sidebar-link-active" : "") + (hasChildren ? " sidebar-link-group" : "")
                  }
                  onClick={onNavigate}
                >
                  <span className="sidebar-link-icon">
                    <Icon />
                  </span>
                  <span className="sidebar-link-label">{t(link.label)}</span>
                </NavLink>
                {hasChildren && (
                  <button
                    type="button"
                    className="sidebar-group-toggle"
                    onClick={() => toggleGroup(link.to)}
                    aria-expanded={groupOpen}
                    aria-label={t(groupOpen ? "nav.hide_group" : "nav.show_group", { name: t(link.label) })}
                  >
                    <ChevronIcon open={groupOpen} />
                  </button>
                )}
                {groupOpen && (
                  <div className="sidebar-sublinks">
                    {link.children.map((child) => (
                      <NavLink
                        key={child.to}
                        to={child.to}
                        className={({ isActive }) => "sidebar-sublink" + (isActive ? " sidebar-sublink-active" : "")}
                        onClick={onNavigate}
                      >
                        {t(child.label)}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          <NavLink
            to="/account"
            className={({ isActive }) => "sidebar-link sidebar-link-settings" + (isActive ? " sidebar-link-active" : "")}
            onClick={onNavigate}
          >
            <span className="sidebar-link-icon"><GearIcon /></span>
            <span className="sidebar-link-label">{t("nav.settings")}</span>
          </NavLink>
        </nav>

        {/* Who is signed in: their picture (or first letter), name and role. */}
        <div className="sidebar-footer">
          <Avatar className="sidebar-footer-avatar" url={user?.avatarUrl} initial={(user?.name || "?").trim().charAt(0).toUpperCase()} />
          <span className="sidebar-footer-text">
            <span className="sidebar-footer-label">{t("nav.signed_in_as")}</span>
            <span className="sidebar-footer-name">{user?.name}</span>
            <span className="sidebar-footer-role">{user?.role}</span>
          </span>
        </div>
      </aside>
    </div>
  );
}
