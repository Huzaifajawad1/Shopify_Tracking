import assert from "node:assert/strict";
import { test } from "node:test";
import { storableCourierMessage } from "../../app/services/couriers/stored-message";

const consignee = {
  name: "Ali Raza", phone: "0300-1234567", address1: "House 12, Street 4, Gulberg", address2: "Near Main Market", city: "Lahore",
};

test("consignee name, address lines and phone are masked, the rest stays readable", () => {
  const text = storableCourierMessage(
    "Consignee ali  raza address House 12, Street 4, Gulberg invalid city. Contact +92 300 1234567 or 03001234567.", 240, consignee,
  );
  assert.equal(text, "Consignee [consignee] address [consignee] invalid city. Contact [consignee] or [consignee].");
  assert.ok(!/raza|gulberg|1234567/i.test(text));
});

test("partial address echoes and digit runs are masked", () => {
  assert.equal(storableCourierMessage("Invalid city or service area", 240, consignee), "Invalid city or service area");
  assert.equal(storableCourierMessage("Bad address near main market", 240, consignee), "Bad address [consignee]");
  assert.equal(storableCourierMessage("Order 1001 rejected for CNIC 35202-1234567-1", 240, consignee), "Order 1001 rejected for CNIC ***");
});

test("without consignee details only digits are masked", () => {
  assert.equal(storableCourierMessage("Phone 0300 1234567 invalid"), "Phone *** invalid");
});

test("regex characters in the consignee text are not interpreted", () => {
  assert.equal(storableCourierMessage("rejected (A+B) Traders", 240, { name: "(A+B) Traders" }), "rejected [consignee]");
});
