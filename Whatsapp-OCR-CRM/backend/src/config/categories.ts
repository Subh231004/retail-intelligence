/**
 * Category taxonomy prompt fragment for inventory field mapping.
 *
 * The batch field-mapper asks the LLM to infer a category when the uploaded
 * row has no explicit one. This taxonomy steers those guesses toward a
 * stable, shop-friendly set of names instead of free-form text.
 * Existing tenant categories are always preferred when similar products
 * match — this list only guides genuinely new classifications.
 */
const TAXONOMY = [
  "Wires & Cables",
  "Lighting",
  "Switches & Sockets",
  "Fans & Ventilation",
  "MCBs & Protection Devices",
  "Meters & Measuring Instruments",
  "Pipes & Conduit Fittings",
  "Doorbells & Security",
  "Batteries & Inverters",
  "Appliances",
  "Tools & Accessories",
  "Fasteners & Hardware",
  "Paints & Adhesives",
  "Plumbing",
  "Sanitaryware",
  "Stationery & Office Supplies",
  "Grocery & Household",
  "Other",
] as const;

export function buildCategoryTaxonomyPrompt(): string {
  const lines = TAXONOMY.map((c) => `- ${c}`).join("\n");
  return (
    `Classify into exactly one of these categories when inferring. ` +
    `Prefer the most specific fit; use "Other" only when nothing fits:\n${lines}`
  );
}

export const CATEGORY_TAXONOMY: readonly string[] = TAXONOMY;
