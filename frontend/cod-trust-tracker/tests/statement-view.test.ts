import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { StatementView } from "../app/components/statement-view";

const statement = {
  merchant: "Demo Store", partyName: "Demo Buyer", from: "2026-11-01", to: "2026-11-30", expiresAt: "2026-12-10",
  opening: { side: "SETTLED" as const, amount: "0" }, closing: { side: "GET" as const, amount: "12,500" },
  rows: [{ date: "2026-11-05", details: "Sample entry", gave: "12,500", got: "", balance: "12,500" }],
};

test("shared statement keeps dates and Rs amounts on one line", () => {
  const html = renderToStaticMarkup(createElement(StatementView, { locale: "ur", statement, search: "" }));
  assert.match(html, /<span dir="ltr" style="[^"]*white-space:nowrap[^"]*">Rs 12,500<\/span>/, "closing amount is nowrap");
  assert.match(html, /<td><span dir="ltr" style="[^"]*white-space:nowrap[^"]*">2026-11-05<\/span><\/td>/, "date cell is nowrap");
  for (const cell of ["12,500"]) {
    assert.match(html, new RegExp(`<td class="num"><span dir="ltr" style="[^"]*white-space:nowrap[^"]*">${cell}</span></td>`));
  }
  assert.ok(html.includes("table-wrap"), "table scrolls inside its own container");
});
