import { describe, expect, it } from "vitest";
import { getOpenedEmailReference, isOutlookHost } from "./office";

describe("détection de l’hôte Office", () => {
  it("reconnaît Outlook et permet le même affichage dans le navigateur", () => {
    expect(
      isOutlookHost({
        context: { host: "Outlook" },
        HostType: { Outlook: "Outlook" },
      }),
    ).toBe(true);
    expect(isOutlookHost({ context: { host: "Word" }, HostType: { Outlook: "Outlook" } })).toBe(
      false,
    );
    expect(isOutlookHost(undefined)).toBe(false);
  });

  it("ne récupère que la référence du message sans son contenu", () => {
    expect(
      getOpenedEmailReference({
        context: { mailbox: { item: { itemId: "fictional-message-reference" } } },
      }),
    ).toBe("fictional-message-reference");
    expect(getOpenedEmailReference({ context: { mailbox: { item: {} } } })).toBeUndefined();
  });
});
