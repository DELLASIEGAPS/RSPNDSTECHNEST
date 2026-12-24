import { describe, expect, it } from "vitest";
import { csvCell } from "../src/services/csv.js";

describe("export CSV", () => {
  it("neutralise les formules CSV et échappe les guillemets", () => {
    expect(csvCell(' =HYPERLINK("https://example.invalid")')).toBe(
      `"' =HYPERLINK(""https://example.invalid"")"`,
    );
    expect(csvCell('Nom "Fictif"')).toBe('"Nom ""Fictif"""');
  });
});
