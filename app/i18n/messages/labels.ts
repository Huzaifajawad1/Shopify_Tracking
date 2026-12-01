import { defineMessages } from "../define";

// Labels settings page. The printed label itself and its preview stay English (courier staff read English).
export const labels = defineMessages(
  {
    title: "Shipping labels", subtitle: "Print Code 128 labels for booked parcels.", printHeading: "Print labels",
    printHelp: "Choose up to {max} parcels. Customer details are read from Shopify when the page opens and are not stored.", noParcels: "No booked parcels yet.",
    openPrint: "Open print view", settingsHeading: "Label settings", ownerOnly: "Only the store owner can change label settings.", format: "Format",
    showLogo: "Show store logo", logoAddress: "Logo address (https only, used when no logo is uploaded)", showProducts: "Print product list", showNote: "Print order note",
    showCodBig: "Show COD amount in large type", showShipperPhone: "Show shipper phone", footer: "Footer text (up to {max} characters)", saveSettings: "Save settings",
    logoHeading: "Logo", logoHelp: "Upload a PNG or JPEG of 200 KB or less and at most 1000 x 1000 pixels. SVG files are not accepted. Photo details such as location are removed. An uploaded logo replaces the logo address.",
    currentLogo: "Current logo", logoFile: "Logo file", uploadLogo: "Upload logo", removeLogo: "Remove uploaded logo",
    previewHeading: "Preview (sample data)", previewNote: "Saved settings are shown. The preview label is in English, as printed. Names and addresses here are made up.",
    colPrint: "Print", colTracking: "Tracking", colOrder: "Order", colCity: "City", colCourier: "Courier", colPdf: "Courier PDF", downloadPdf: "Download PDF", printLabelFor: "Print label for {tracking}",
    logoTooBig: "The logo must be 200 KB or smaller.", chooseLogo: "Choose a PNG or JPEG logo.",
  },
  {
    title: "شپنگ لیبلز", subtitle: "بک شدہ پارسلز کے لیے Code 128 لیبل پرنٹ کریں۔", printHeading: "لیبل پرنٹ کریں",
    printHelp: "زیادہ سے زیادہ {max} پارسل منتخب کریں۔ خریدار کی تفصیل صفحہ کھلتے وقت Shopify سے پڑھی جاتی ہے اور محفوظ نہیں کی جاتی۔", noParcels: "ابھی کوئی بک شدہ پارسل نہیں۔",
    openPrint: "پرنٹ ویو کھولیں", settingsHeading: "لیبل کی سیٹنگز", ownerOnly: "لیبل کی سیٹنگز صرف اسٹور کا مالک بدل سکتا ہے۔", format: "سائز",
    showLogo: "اسٹور کا لوگو دکھائیں", logoAddress: "لوگو کا ایڈریس (صرف https، جب لوگو اپ لوڈ نہ ہو تب استعمال ہوتا ہے)", showProducts: "پروڈکٹ کی فہرست پرنٹ کریں", showNote: "آرڈر کا نوٹ پرنٹ کریں",
    showCodBig: "COD کی رقم بڑے حروف میں دکھائیں", showShipperPhone: "بھیجنے والے کا فون دکھائیں", footer: "فوٹر کی عبارت (زیادہ سے زیادہ {max} حروف)", saveSettings: "سیٹنگز محفوظ کریں",
    logoHeading: "لوگو", logoHelp: "200 KB یا اس سے چھوٹی PNG یا JPEG فائل اپ لوڈ کریں، زیادہ سے زیادہ 1000 x 1000 پکسل۔ SVG فائلیں قبول نہیں۔ تصویر سے لوکیشن جیسی معلومات ہٹا دی جاتی ہیں۔ اپ لوڈ شدہ لوگو، لوگو ایڈریس کی جگہ لے لیتا ہے۔",
    currentLogo: "موجودہ لوگو", logoFile: "لوگو فائل", uploadLogo: "لوگو اپ لوڈ کریں", removeLogo: "اپ لوڈ شدہ لوگو ہٹائیں",
    previewHeading: "نمونہ (فرضی ڈیٹا)", previewNote: "محفوظ شدہ سیٹنگز دکھائی گئی ہیں۔ نمونے کا لیبل انگریزی میں ہے، جیسا پرنٹ ہوتا ہے۔ یہاں نام اور پتے فرضی ہیں۔",
    colPrint: "پرنٹ", colTracking: "ٹریکنگ", colOrder: "آرڈر", colCity: "شہر", colCourier: "کوریئر", colPdf: "کوریئر PDF", downloadPdf: "PDF ڈاؤن لوڈ کریں", printLabelFor: "{tracking} کا لیبل پرنٹ کریں",
    logoTooBig: "لوگو 200 KB یا اس سے چھوٹا ہونا چاہیے۔", chooseLogo: "PNG یا JPEG لوگو منتخب کریں۔",
  },
  {
    title: "Shipping labels", subtitle: "Book shuda parcels ke liye Code 128 label print karein.", printHeading: "Labels print karein",
    printHelp: "Ziyada se ziyada {max} parcel chunein. Buyer ki tafseel page khulte waqt Shopify se parhi jaati hai aur save nahin ki jaati.", noParcels: "Abhi koi book shuda parcel nahin.",
    openPrint: "Print view kholein", settingsHeading: "Label ki settings", ownerOnly: "Label ki settings sirf store ka malik badal sakta hai.", format: "Size",
    showLogo: "Store ka logo dikhayein", logoAddress: "Logo ka address (sirf https, jab logo upload na ho tab istemal hota hai)", showProducts: "Product ki list print karein", showNote: "Order ka note print karein",
    showCodBig: "COD ki raqam bade huroof mein dikhayein", showShipperPhone: "Bhejne wale ka phone dikhayein", footer: "Footer ki ibarat (ziyada se ziyada {max} huroof)", saveSettings: "Settings save karein",
    logoHeading: "Logo", logoHelp: "200 KB ya us se chhoti PNG ya JPEG file upload karein, ziyada se ziyada 1000 x 1000 pixel. SVG files qabool nahin. Tasveer se location jaisi maloomat hata di jaati hain. Upload shuda logo, logo address ki jagah le leta hai.",
    currentLogo: "Maujooda logo", logoFile: "Logo file", uploadLogo: "Logo upload karein", removeLogo: "Upload shuda logo hataein",
    previewHeading: "Namoona (farzi data)", previewNote: "Save shuda settings dikhayi gayi hain. Namoone ka label angrezi mein hai, jaisa print hota hai. Yahan naam aur pate farzi hain.",
    colPrint: "Print", colTracking: "Tracking", colOrder: "Order", colCity: "Shehar", colCourier: "Courier", colPdf: "Courier PDF", downloadPdf: "PDF download karein", printLabelFor: "{tracking} ka label print karein",
    logoTooBig: "Logo 200 KB ya us se chhota hona chahiye.", chooseLogo: "PNG ya JPEG logo chunein.",
  },
);
