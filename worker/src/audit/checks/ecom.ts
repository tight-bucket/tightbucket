import type { Check } from "../types";
import { findLink, findMatch, hasSub, pages, rawOf, textOf, vendorHit } from "./helpers";

const REVIEW_VENDORS = { "judge.me": "Judge.me", yotpo: "Yotpo", okendo: "Okendo", "stamped.io": "Stamped", loox: "Loox", trustpilot: "Trustpilot", "reviews.io": "REVIEWS.io", "junip": "Junip" };

export const ecomChecks: Check[] = [
  {
    id: "ecom.shipping_clarity", title: "Shipping cost/time visible", modules: ["ecom"], weight: 8, severity: "high",
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const t = textOf(pages(ctx, ["product"]));
      // "Free UK delivery over £100" is a perfectly clear shipping promise that the old pattern missed, because it
      // required "free" and "delivery" to be adjacent. A false "you don't state shipping" is the kind of claim that
      // makes a prospect stop reading, so the pattern allows a few words in between.
      const hit = findMatch(t, /free [a-z ]{0,14}(shipping|delivery)|ships? (in|within)|delivery (in|within|updates?)|dispatch(ed)? (in|within)|next[- ]day (delivery|shipping)|\d+\s?-\s?\d+ (business )?days|shipping (from|on orders|costs?)/);
      return {
        pass: !!hit, metric: hit ? "found" : "no clear shipping cost/time found", evidence: hit ?? "Searched homepage and a product page for shipping cost/time.",
        fix: "Unexpected shipping cost is the #1 cart-abandonment reason. State cost + delivery time near the price and in the header bar.",
      };
    },
  },
  {
    id: "ecom.returns", title: "Returns / guarantee visible", modules: ["ecom"], weight: 6, severity: "med",
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const t = textOf(pages(ctx, ["product"]));
      const hit = findMatch(t, /(free|easy|\d+[- ]day) returns?|money[- ]back|refund policy|hassle[- ]free|exchanges?/);
      return { pass: !!hit, metric: hit ? "found" : "not found", evidence: hit ?? "No returns/guarantee language on homepage/product page.", fix: "Put your returns window (e.g. '30-day free returns') next to Add to Cart." };
    },
  },
  {
    id: "ecom.reviews", title: "Product reviews / social proof", modules: ["ecom"], weight: 8, severity: "high",
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const ps = pages(ctx, ["product"]);
      const vendors = vendorHit(rawOf(ps), REVIEW_VENDORS);
      const schema = ps.some((p) => p.jsonLdTypes.some((t) => /AggregateRating|Review/.test(t)));
      const text = findMatch(textOf(ps), /\b\d[\d,]* (reviews|ratings)\b|★★★★|rated \d(\.\d)? (out of|\/) ?5/);
      const pass = vendors.length > 0 || schema || !!text;
      return {
        pass, metric: pass ? [vendors.join(", "), schema ? "rating schema" : "", text ? "review count shown" : ""].filter(Boolean).join(" · ") : "none detected",
        evidence: text ?? "Checked review apps, rating schema and review counts on homepage + product page.",
        fix: "Show star rating + review count under product titles and add AggregateRating schema (star snippets in Google).",
      };
    },
  },
  {
    id: "ecom.payment_trust", title: "Express / trusted payments shown", modules: ["ecom"], weight: 5, severity: "med",
    run: (ctx) => {
      const ps = pages(ctx, ["product"]);
      const blob = textOf(ps) + rawOf(ps);
      const found = ["shop pay", "apple pay", "google pay", "paypal", "klarna", "afterpay", "clearpay", "affirm"].filter((p) => blob.includes(p) || blob.includes(p.replace(" ", "-")) || blob.includes(p.replace(" ", "")));
      return { pass: found.length > 0, metric: found.length ? found.join(", ") : "none detected", evidence: "Looked for express checkout / BNPL markers.", fix: "Enable express checkout (Shop Pay/Apple Pay/PayPal) on product pages — it cuts checkout steps for mobile shoppers." };
    },
  },
  {
    id: "ecom.product_schema", title: "Product structured data", modules: ["ecom"], weight: 4, severity: "low",
    run: (ctx) => {
      const p = ctx.sub.product;
      if (!p) return null;
      const ok = p.jsonLdTypes.includes("Product") || p.jsonLdTypes.includes("ProductGroup");
      return { pass: ok, metric: ok ? "Product schema" : "missing", evidence: `On ${p.finalUrl}`, fix: "Add Product + Offer JSON-LD (price, availability, rating) for rich results and Google Shopping free listings." };
    },
  },
  {
    id: "ecom.atc_cta", title: "Clear Add-to-Cart on product page", modules: ["ecom"], weight: 5, severity: "high",
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const p = ctx.sub.product;
      if (!p) return null;
      const l = findLink([p], /add to (cart|bag|basket)|buy (it )?now|shop now|order now/i);
      return { pass: !!l, metric: l ? `"${l.text}"` : "no clear button text found", evidence: `On ${p.finalUrl}`, fix: "Use a single, high-contrast 'Add to cart' button above the fold on mobile." };
    },
  },
];
