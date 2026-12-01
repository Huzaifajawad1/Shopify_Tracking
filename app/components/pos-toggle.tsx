import { Link, useLocation } from "react-router";

export const includePosParam = "includePos";

/** Reads the "Include in-store POS orders" URL toggle. */
export function readIncludePos(params: URLSearchParams) {
  return params.get(includePosParam) === "1";
}

/** Small toggle for courier booking lists. Keeps every other query parameter. */
export function PosToggle({ includePos }: { includePos: boolean }) {
  const { pathname, search } = useLocation();
  const next = new URLSearchParams(search);
  if (includePos) next.delete(includePosParam); else next.set(includePosParam, "1");
  const query = next.toString();
  return (
    <p>
      <Link to={`${pathname}${query ? `?${query}` : ""}`} preventScrollReset>
        {includePos ? "Hide in-store POS orders" : "Include in-store POS orders"}
      </Link>
      {includePos ? "" : " (hidden by default; they are usually picked up at the shop)"}
      {includePos && <input type="hidden" name={includePosParam} value="1" />}
    </p>
  );
}
