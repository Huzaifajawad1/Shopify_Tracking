import { Link, useLocation } from "react-router";
import { useI18n } from "../i18n/react";

export const includePosParam = "includePos";

/** Reads the "Include in-store POS orders" URL toggle. */
export function readIncludePos(params: URLSearchParams) {
  return params.get(includePosParam) === "1";
}

/** Small toggle for courier booking lists. Keeps every other query parameter. */
export function PosToggle({ includePos }: { includePos: boolean }) {
  const { pathname, search } = useLocation();
  const { t } = useI18n();
  const next = new URLSearchParams(search);
  if (includePos) next.delete(includePosParam); else next.set(includePosParam, "1");
  const query = next.toString();
  return (
    <p>
      <Link to={`${pathname}${query ? `?${query}` : ""}`} preventScrollReset>
        {includePos ? t("dispatch.posHide") : t("dispatch.posShow")}
      </Link>
      {includePos ? "" : t("dispatch.posHint")}
      {includePos && <input type="hidden" name={includePosParam} value="1" />}
    </p>
  );
}
