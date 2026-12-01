import { defineMessages } from "../define";

// Courier accounts page links. Courier names stay in Latin script. Links open the courier's own website in a new tab.
export const couriers = defineMessages(
  {
    openAccount: "Open an account with {name}", signIn: "Sign in to {name}", apiDocs: "{name} API documentation",
    support: "{name} support", linksHeading: "Official links for {name}", noLinks: "No official links are confirmed for this courier yet.",
  },
  {
    openAccount: "{name} اکاؤنٹ کھولیں", signIn: "{name} میں سائن ان کریں", apiDocs: "{name} API کی دستاویز",
    support: "{name} سپورٹ", linksHeading: "{name} کے سرکاری لنکس", noLinks: "اس کورئیر کے سرکاری لنکس ابھی تصدیق شدہ نہیں ہیں۔",
  },
  {
    openAccount: "{name} account kholain", signIn: "{name} mein sign in karain", apiDocs: "{name} API ki documentation",
    support: "{name} support", linksHeading: "{name} ke sarkari links", noLinks: "Is courier ke sarkari links abhi tasdeeq shuda nahin hain.",
  },
);
