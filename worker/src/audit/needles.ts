/** The literals the checks look for in raw HTML, in one place (precision work 2026-11-06). */

export const REVIEW_VENDORS: Record<string, string> = {
  "judge.me": "Judge.me", yotpo: "Yotpo", okendo: "Okendo", "stamped.io": "Stamped", loox: "Loox",
  trustpilot: "Trustpilot", "reviews.io": "REVIEWS.io", junip: "Junip",
  // Added after the 2026-11-06 precision review (a store on the legacy Shopify app was told it had no reviews).
  "shopify-product-reviews": "Shopify Product Reviews", "spr-badge": "Shopify Product Reviews", judgeme: "Judge.me",
  "fera.ai": "Fera", "alireviews": "Ali Reviews", "ali-reviews": "Ali Reviews", rivyo: "Rivyo", growave: "Growave",
  "air-reviews": "Air Reviews", airreviews: "Air Reviews", ryviu: "Ryviu", trustoo: "Trustoo", "lai-reviews": "Lai Reviews",
  feefo: "Feefo", bazaarvoice: "Bazaarvoice", powerreviews: "PowerReviews", kudobuzz: "Kudobuzz", reviewsio: "REVIEWS.io",
};

export const PAYMENT_NAMES = ["shop pay", "apple pay", "google pay", "paypal", "klarna", "afterpay", "clearpay", "affirm"];
/** "shop pay" also appears as "shop-pay" and "shoppay" in markup. */
export const PAYMENT_VARIANTS = (p: string) => [p, p.replace(" ", "-"), p.replace(" ", "")];

export const BOOKING: Record<string, string> = {
  "calendly.com": "Calendly", chilipiper: "Chili Piper", "meetings.hubspot.com": "HubSpot Meetings", savvycal: "SavvyCal",
  "cal.com": "Cal.com", oncehub: "OnceHub", revenuehero: "RevenueHero", "default.com": "Default", "zcal.co": "zcal",
};
export const CHAT: Record<string, string> = {
  intercom: "Intercom", "js.driftt.com": "Drift", drift: "Drift", "crisp.chat": "Crisp", "tawk.to": "tawk.to",
  livechatinc: "LiveChat", "qualified.com": "Qualified", "zdassets.com": "Zendesk", "js.usemessages.com": "HubSpot Chat", tidio: "Tidio",
};
export const GOOGLE_SIGNIN = "accounts.google.com/gsi";

/** Structural add-to-cart markers: the cart form itself (Shopify posts to /cart/add, WooCommerce names its button
 *  single_add_to_cart_button). Button text is often filled in by script or translated, so text alone misses it. */
export const ATC_NEEDLES = [
  'action="/cart/add', "action='/cart/add", "action=\"/cart/add.js", 'name="add"', "single_add_to_cart_button",
  "product-form__submit", "add-to-cart", "addtocart", "add_to_cart",
];
