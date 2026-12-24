import { describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { clientInputSchema } from "@crm-rspnds/shared";
import { createClientRepository } from "../src/repositories/clients.js";

describe("repository CRM clients", () => {
  it("transmet la recherche comme paramètre SQL et non comme fragment de requête", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = createClientRepository({ query } as unknown as pg.Pool);

    await repository.list("%' OR 1=1 --");

    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[0]).toContain("ILIKE");
    expect(query.mock.calls[0]?.[0]).not.toContain("%' OR 1=1 --");
    expect(query.mock.calls[0]?.[1]).toEqual(["%' OR 1=1 --"]);
  });

  it("valide et insère uniquement des champs de client autorisés", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ id: "fictional-client", name: "Entreprise fictive", status: "ACTIVE" }],
    });
    const repository = createClientRepository({ query } as unknown as pg.Pool);
    const client = clientInputSchema.parse({ name: "Entreprise fictive" });

    await repository.create(client);

    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[1]).toEqual(["Entreprise fictive", null, "ACTIVE"]);
  });
});
