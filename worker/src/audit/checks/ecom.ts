import type { Check } from "../types";
import { allSeen, anyTruncated, findLink, findMatch, hasSub, pages, rawOf, textOf, vendorHit } from "./helpers";
import { ATC_NEEDLES, PAYMENT_NAMES, PAYMENT_VARIANTS, REVIEW_VENDORS } from "../needles";

// Precision rule (2026-11-06): a check that says something is MISSING returns null unless we searched the whole
// page for it. Big storefronts run past the extraction cap (median Shopify product page about 530 KB; 8 of 40 sampled
// had the add-to-cart button past 400 KB), and "you have no reviews" said to a store whose reviews sit at byte
// 900,000 costs the sale and the sender's reputation.

export const ecomChecks: Check[] = [
  {
    id: "ecom.shipping_clarity", title: "Shipping cost/time visible", modules: ["ecom"], weight: 8, severity: "high", needsEnglish: true,
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const t = textOf(pages(ctx, ["product"]));
      // "Free UK delivery over £100" is a perfectly clear shipping promise that the old pattern missed, because it
      // required "free" and "delivery" to be adjacent. A false "you don't state shipping" is the kind of claim that
      // makes a prospect stop reading, so the pattern allows a few words in between.
      // Broadened after the 330-store review: "free U.S. standard shipping", "ships nationwide in 1-2 days",
      // "free same-day delivery", "delivery is free for orders over..." are all clear promises the old pattern missed.
      const hit = findMatch(t, /free [a-z .-]{0,24}(shipping|delivery)|(shipping|delivery) (is )?(always )?free|ships? [a-z ]{0,20}(in|within) \d|ships? (today|same day|next day|within)|delivery (in|within|updates?)|delivered (in|within)|dispatch(ed|es)? [a-z ]{0,12}(in|within|today|same day)|(next|same)[- ]day (delivery|shipping|dispatch)|\d+\s?(-|–|to)\s?\d+ (business |working )?days|shipping (from|on orders|costs?)|(shipping|delivery)[^.]{0,20}[$£€₹]\s?\d|[$£€₹]\s?\d+(\.\d\d)? (shipping|delivery)|(rs\.?|r|p|aed|sar|qar) ?\d[\d,.]* (shipping|delivery)/);
      if (!hit && anyTruncated(pages(ctx, ["product"]))) return null; // text past the cap was not read
      return {
        pass: !!hit, metric: hit ? "found" : "no clear shipping cost/time found", evidence: hit ?? "Searched homepage and a product page for shipping cost/time.",
        fix: "Unexpected shipping cost is the #1 cart-abandonment reason. State cost + delivery time near the price and in the header bar.",
      };
    },
  },
  {
    // The claim is about a WINDOW or GUARANTEE a shopper can rely on, not about a policy link: nearly every store has a
    // "Returns" link in the footer, and "no returns wording" said to them is false (2026-11-06 review, 7 stores).
    id: "ecom.returns", title: "Returns window stated", modules: ["ecom"], weight: 6, severity: "med", needsEnglish: true,
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const ps = pages(ctx, ["product"]);
      const t = textOf(ps);
      // A product warranty is not a returns promise; a money-back or satisfaction guarantee is.
      const hit = findMatch(t, /\b(\d{1,3}|thirty|sixty|ninety)[- ]?(day|days)\b[^.]{0,30}\b(returns?|refunds?|exchanges?|money[- ]back|guarantee)|\b(returns?|returned|refunds?|refunded|exchanges?|exchanged)\b[^.]{0,40}\b(\d{1,3}|thirty|sixty|ninety)[- ]?(day|days)\b|within (\d{1,3}|thirty|sixty|ninety) days of (purchase|delivery|receipt)|money[- ]back|(free|easy|hassle[- ]free) (returns?|exchanges?)|satisfaction guarantee|guaranteed? satisfaction|love it or/);
      if (!hit && anyTruncated(ps)) return null;
      // A "Guarantee" link may hold exactly the promise we looked for: too ambiguous to claim absence.
      if (!hit && findLink(ps, /guarantee/i)) return null;
      const link = hit ? null : findLink(ps, /returns?|refunds?|exchanges?/i);
      return {
        pass: !!hit, metric: hit ? "stated" : "no returns window or money-back guarantee stated",
        evidence: hit ?? (link ? `There is a "${link.text.slice(0, 40)}" link, but the homepage and product page don't state a returns window.` : "No returns window or money-back guarantee on the homepage or product page."),
        fix: "State your returns window (e.g. '30-day free returns') next to Add to Cart, not only on the policy page.",
      };
    },
  },
  {
    // About the PRODUCT page only: a homepage testimonial strip is social proof, but it isn't a review of the thing the
    // shopper is about to buy, and "no social proof" said to a store with testimonials is false (2026-11-06 review).
    id: "ecom.reviews", title: "Product reviews on the product page", modules: ["ecom"], weight: 8, severity: "high", needsEnglish: true,
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const ps = [ctx.sub.product!];
      const vendors = vendorHit(rawOf(ps), REVIEW_VENDORS);
      const schema = ps.some((p) => p.jsonLdTypes.some((t) => /AggregateRating|Review/.test(t)));
      const text = findMatch(textOf(ps), /\b\d[\d,]* (reviews|ratings)\b|★★★★|rated \d(\.\d)? (out of|\/) ?5/);
      const pass = vendors.length > 0 || schema || !!text;
      if (!pass && (!allSeen(ps) || anyTruncated(ps))) return null;
      return {
        pass, metric: pass ? [vendors.join(", "), schema ? "rating schema" : "", text ? "review count shown" : ""].filter(Boolean).join(" · ") : "no reviews or star rating on the product page",
        evidence: text ?? `Checked ${ps[0].finalUrl} for a review app, rating schema and a review count.`,
        fix: "Show star rating + review count under product titles and add AggregateRating schema (star snippets in Google).",
      };
    },
  },
  {
    id: "ecom.payment_trust", title: "Express / trusted payments shown", modules: ["ecom"], weight: 5, severity: "med",
    run: (ctx) => {
      const ps = pages(ctx, ["product"]);
      const blob = textOf(ps) + rawOf(ps);
      const found = PAYMENT_NAMES.filter((p) => PAYMENT_VARIANTS(p).some((v) => blob.includes(v)));
      if (!found.length && (!allSeen(ps) || anyTruncated(ps))) return null;
      return { pass: found.length > 0, metric: found.length ? found.join(", ") : "none detected", evidence: "Looked for express checkout / BNPL markers.", fix: "Enable express checkout (Shop Pay/Apple Pay/PayPal) on product pages — it cuts checkout steps for mobile shoppers." };
    },
  },
  {
    id: "ecom.product_schema", title: "Product structured data", modules: ["ecom"], weight: 4, severity: "low",
    run: (ctx) => {
      const p = ctx.sub.product;
      if (!p) return null;
      const isProduct = (ts: string[]) => ts.includes("Product") || ts.includes("ProductGroup");
      const ok = isProduct(p.jsonLdTypes) || isProduct(p.microdataTypes);
      if (!ok && isProduct(p.invalidJsonLdTypes)) return {
        pass: false, metric: "Product JSON-LD present but not valid JSON", evidence: `On ${p.finalUrl}: the application/ld+json block declaring Product fails to parse.`,
        fix: "Fix the JSON syntax in the theme's product JSON-LD (usually an unescaped line break or quote from a product description), then confirm it in Google's Rich Results Test. Invalid blocks may be ignored.",
      };
      if (!ok && p.truncated) return null; // JSON-LD often sits at the end of big pages
      return { pass: ok, metric: ok ? (isProduct(p.jsonLdTypes) ? "Product schema" : "Product microdata") : "missing", evidence: `On ${p.finalUrl}`, fix: "Add Product + Offer JSON-LD (price, availability, rating) for rich results and Google Shopping free listings." };
    },
  },
  {
    id: "ecom.atc_cta", title: "Clear Add-to-Cart on product page", modules: ["ecom"], weight: 5, severity: "high", needsEnglish: true,
    run: (ctx) => {
      if (!hasSub(ctx, "product")) return null; // no product page reached: say nothing rather than invent a defect
      const p = ctx.sub.product;
      if (!p) return null;
      const l = findLink([p], /add to (cart|bag|basket)|buy (it )?now|shop now|order now/i);
      // Button text is often injected by script, translated or an icon. The cart form itself is the proof.
      const form = p.forms.find((f) => /\/cart\/add|add[-_]?to[-_]?cart/i.test(f.action));
      const marker = l || form ? null : ATC_NEEDLES.find((n) => p.rawLower.includes(n));
      const pass = !!(l || form || marker);
      if (!pass) {
        if (!p.seenAll) return null; // the button may sit past what we read
        // Sold-out and pre-order pages legitimately have no cart button.
        if (/sold out|out of stock|notify me|coming soon|pre-?order/i.test(p.text)) return null;
      }
      return {
        pass, metric: l ? `"${l.text}"` : form ? "add-to-cart form" : marker ? "add-to-cart control" : "no add-to-cart button or cart form in the page",
        evidence: `On ${p.finalUrl}`, fix: "Use a single, high-contrast 'Add to cart' button above the fold on mobile.",
      };
    },
  },
];
