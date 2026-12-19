# Industry one-pagers (internal)

Internal sales one-pagers for email correspondence. Not published on the website.

- `company.json`: company-wide content (headline, offer, services, buttons, footer, sender signature, results, testimonial). Empty fields are omitted.
- `industries.json`: per-industry hook, pains, fixes, and optional `results` / `testimonial` overrides. Add or remove industries here.
- Rebuild: `node build.js && node pdf.js` (PDFs land in `out/`).
