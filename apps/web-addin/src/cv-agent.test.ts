import { describe, expect, it } from "vitest";
import { analyzeCv, extractKeywords } from "./cv-agent";

describe("agent CV freelance", () => {
  it("refuse une offre salariée même si elle contient parfois le mot freelance", () => {
    const result = analyzeCv({
      cvText: "Consultant Microsoft 365, Power Platform et SharePoint.",
      jobOffer: "Mission freelance annoncée en CDI, avec statut salarié.",
    });

    expect(result.freelance).toBe(false);
    expect(result.targetedCv).toBe("");
  });

  it("accepte une mission explicitement freelance et adapte sans inventer", () => {
    const result = analyzeCv({
      cvText: "Analyste Microsoft 365. Missions SharePoint et Power Platform. Gestion de migration.",
      jobOffer: "Mission freelance SharePoint et Power Platform, TJM négociable.",
      availability: "immédiate",
      candidateName: "Primo",
    });

    expect(result.freelance).toBe(true);
    expect(result.matchedKeywords).toContain("sharepoint");
    expect(result.targetedCv).toContain("PROFIL CIBLE");
  });

  it("refuse une offre ambiguë sans statut freelance explicite", () => {
    const result = analyzeCv({
      cvText: "Expert SharePoint.",
      jobOffer: "Recherche un expert SharePoint pour démarrer rapidement.",
    });

    expect(result.freelance).toBe(false);
  });

  it("extrait des mots-clés utiles sans mots courants", () => {
    expect(extractKeywords("Mission SharePoint avec Power Platform pour SharePoint")).not.toContain(
      "avec",
    );
  });
});
