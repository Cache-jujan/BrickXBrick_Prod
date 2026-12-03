import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getAcceptanceStatus, getLegalDocuments } from "../../api/legalApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { Banner } from "../../components/ui/Banner";
import {
  LegalHighlights,
  LegalReader,
  LegalSkeleton,
  formatEffectiveDate,
} from "../../components/legal/LegalReader";
import { PrintIcon } from "../../components/legal/LegalIcons";
import { LegalBrand, ReadingProgress, readingMinutes } from "./LegalChrome";
import { useLocale } from "../../i18n/LocaleProvider";
import "./LegalPages.css";

// /legal: Terms of Use and Privacy Notice, readable by anyone (linked from
// the login page and from the user menu). ?doc=privacy opens the Privacy tab.
export function LegalPage() {
  const { status } = useAuth();
  const { t, formatDate } = useLocale();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const docId = params.get("doc") === "privacy" ? "privacy" : "terms";
  const signedIn = status === "authenticated";
  // The signed-in user's own record: which version they accepted and when.
  const [acceptance, setAcceptance] = useState(null);

  useEffect(() => {
    if (!signedIn) return;
    getAcceptanceStatus().then(setAcceptance).catch(() => setAcceptance(null));
  }, [signedIn]);

  useEffect(() => {
    getLegalDocuments()
      .then(setData)
      .catch((err) => setError(extractErrorMessage(err, t("legal.load_error"))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once; a language change must not refetch
  }, []);

  return (
    <div className="legal-page">
      <header className="legal-header">
        <div className="legal-header-inner">
          <Link to={signedIn ? "/" : "/login"} className="legal-brand-link" aria-label={t("legal.home_aria")}>
            <LegalBrand />
          </Link>
          <div className="legal-header-actions">
            {data && (
              <button type="button" className="legal-text-btn legal-print" onClick={() => window.print()}>
                <PrintIcon /> {t("legal.print")}
              </button>
            )}
            <Link to={signedIn ? "/" : "/login"} className="legal-back">
              {signedIn ? t("legal.back_app") : t("auth.back_to_sign_in")}
            </Link>
          </div>
        </div>
        <ReadingProgress />
      </header>

      <main className="legal-main">
        <div className="legal-hero">
          <p className="legal-eyebrow">{t("legal.eyebrow_label")}</p>
          <h1>{t("account.terms_privacy")}</h1>
          <p className="legal-lede">
            How JJC-R may be used, and how your personal data is handled under the Data Privacy Act of
            2012 (RA 10173).
          </p>
          {data && (
            <p className="legal-meta">
              <span className="legal-chip">{t("legal.version", { version: data.version })}</span>
              <span>{t("legal.effective", { date: formatEffectiveDate(data.effectiveDate, formatDate) })}</span>
              <span className="legal-meta-dot" aria-hidden="true">·</span>
              <span>{t("legal.read_minutes", { minutes: readingMinutes(data) })}</span>
            </p>
          )}
        </div>

        {error && <Banner tone="error" title={error} />}
        {!error && !data && <LegalSkeleton />}

        {signedIn && acceptance?.accepted && (
          <p className="legal-accepted-note">
            {t("legal.accepted_on", {
              version: acceptance.version,
              date: formatDate(new Date(acceptance.acceptedAt), { year: "numeric", month: "long", day: "numeric" }),
            })}
          </p>
        )}

        {data && (
          <>
            <LegalHighlights items={data.highlights} />
            <LegalReader
              data={data}
              docId={docId}
              onDocChange={(id) => setParams(id === "privacy" ? { doc: "privacy" } : {}, { replace: true })}
            />
          </>
        )}
      </main>
    </div>
  );
}
