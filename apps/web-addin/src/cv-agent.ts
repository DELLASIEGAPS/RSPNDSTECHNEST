export interface CvAgentInput {
  cvText: string;
  jobOffer: string;
  availability?: string;
  candidateName?: string;
}

export interface CvAgentResult {
  freelance: boolean;
  verdict: "forte" | "partielle" | "faible";
  reasons: readonly string[];
  matchedKeywords: readonly string[];
  missingKeywords: readonly string[];
  targetedCv: string;
  coverLetter: string;
  atsNote: string;
}

const freelanceSignal =
  /\b(freelance(?:r)?|indépendant(?:e)?|independant(?:e)?|consultant(?:e)? indépendant(?:e)?|b2b|tjm|portage salarial|auto[- ]entrepreneur|contractor|independent contractor)\b/i;
const salariedEmployment =
  /\b(cdi|cdd|statut salarié|contrat de travail|emploi salarié|poste permanent|permanent employment)\b/i;
const freelanceDenial =
  /\b(pas de|sans|non[- ]freelance|aucun(?:e)? freelance)\b/i;
const stopWords = new Set([
  "avec",
  "avoir",
  "dans",
  "des",
  "une",
  "pour",
  "que",
  "qui",
  "sur",
  "sous",
  "entre",
  "plus",
  "notre",
  "votre",
  "vous",
  "nous",
  "les",
  "aux",
  "est",
  "sont",
  "mission",
  "poste",
  "candidat",
  "entreprise",
  "travail",
]);

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function extractKeywords(text: string, limit = 20): readonly string[] {
  const counts = new Map<string, number>();
  for (const raw of normalize(text).match(/[a-z][a-z0-9+#.-]{3,}/g) ?? []) {
    const word = raw.replace(/[.#-]+$/, "");
    if (!stopWords.has(word) && !counts.has(word)) counts.set(word, 1);
  }
  return [...counts.keys()].slice(0, limit);
}

export function analyzeCv(input: CvAgentInput): CvAgentResult {
  const cvText = input.cvText.trim();
  const jobOffer = input.jobOffer.trim();
  const reasons: string[] = [];

  if (!cvText || !jobOffer) {
    return {
      freelance: false,
      verdict: "faible",
      reasons: ["Le CV et l’offre complète sont tous les deux nécessaires."],
      matchedKeywords: [],
      missingKeywords: [],
      targetedCv: "",
      coverLetter: "",
      atsNote: "Analyse impossible tant que les deux textes sont fournis.",
    };
  }

  const freelance = freelanceSignal.test(jobOffer);
  const denial = freelanceDenial.test(jobOffer);
  const salaried = salariedEmployment.test(jobOffer);

  if (!freelance) reasons.push("La mission n’indique pas explicitement un statut freelance.");
  if (denial) reasons.push("L’offre contient une exclusion ou une ambiguïté liée au freelance.");
  if (salaried) reasons.push("L’offre contient des termes incompatibles avec une mission freelance.");

  const accepted = freelance && !denial && !salaried;
  const keywords = extractKeywords(jobOffer);
  const normalizedCv = normalize(cvText);
  const matchedKeywords = keywords.filter((keyword) => normalizedCv.includes(keyword));
  const missingKeywords = keywords.filter((keyword) => !normalizedCv.includes(keyword));

  let verdict: CvAgentResult["verdict"] = "faible";
  if (accepted && matchedKeywords.length >= keywords.length * 0.6) verdict = "forte";
  else if (accepted && matchedKeywords.length > 0) verdict = "partielle";

  if (accepted) {
    reasons.push(
      `${matchedKeywords.length} mots-clés de l’offre sont démontrés dans le CV fourni.`,
    );
  }

  if (!accepted) {
    return {
      freelance: false,
      verdict: "faible",
      reasons,
      matchedKeywords,
      missingKeywords,
      targetedCv: "",
      coverLetter: "",
      atsNote: "Aucune adaptation ne doit être faite tant que le statut freelance n’est pas clair.",
    };
  }

  const candidateName = input.candidateName?.trim();
  const profile = matchedKeywords.length
    ? `PROFIL CIBLE\nExpertise démontrée dans le CV liée à la mission : ${matchedKeywords.join(", ")}.\n`
    : "PROFIL CIBLE\nPoints à confirmer directement avec le candidat avant toute adaptation.\n";
  const targetedCv = `${profile}\n${cvText}`;
  const availability = input.availability?.trim();
  const letterOpening = "Bonjour,\n";
  const availabilityLine = availability
    ? `Ma disponibilité indiquée est : ${availability}.`
    : "Ma disponibilité devra être confirmée directement.";
  const coverLetter = `${letterOpening}\nJe vous propose ma candidature pour la mission décrite.\n\nCette mission correspond aux expériences suivantes déjà présentes dans mon CV : ${matchedKeywords.length ? matchedKeywords.join(", ") : "à préciser après confirmation"}.\n\n${availabilityLine}\n\nLes exigences du besoin qui ne sont pas démontrées dans mon CV seront confirmées avant l’envoi : ${missingKeywords.length ? missingKeywords.join(", ") : "aucune exigence majeure détectée"}.\n\nCordialement${candidateName ? `\n${candidateName}` : ""}`;

  return {
    freelance: true,
    verdict,
    reasons,
    matchedKeywords,
    missingKeywords,
    targetedCv,
    coverLetter,
    atsNote:
      "Estimation qualitative uniquement : aucun ATS réel n’a été interrogé et aucun pourcentage n’est garanti.",
  };
}
