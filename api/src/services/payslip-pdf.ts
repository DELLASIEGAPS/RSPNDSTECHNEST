import PDFDocument from "pdfkit";

export interface PayslipDocumentData {
  number: string;
  period: string;
  employeeName: string;
  approvedMinutes: number;
  absenceMinutes: number;
  variables: readonly {
    kind: string;
    amountMinor: number;
    currency: string;
    description: string;
  }[];
}

export function renderPayslipPreparationPdf(data: PayslipDocumentData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 48,
      info: { Title: "Préparation de paie" },
    });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    document.fontSize(18).text("Préparation des éléments de paie", { align: "center" });
    document.moveDown();
    document.fontSize(10).text(`Référence : ${data.number}`);
    document.text(`Période : ${data.period}`);
    document.text(`Collaborateur : ${data.employeeName}`);
    document.moveDown();
    document.fontSize(12).text("Éléments validés");
    document.fontSize(10).text(`Temps approuvé : ${data.approvedMinutes} minutes`);
    document.text(`Absences : ${data.absenceMinutes} minutes`);
    document.moveDown();
    for (const item of data.variables) {
      document.text(`${item.kind} — ${item.description}: ${item.amountMinor} ${item.currency}`);
    }
    document.moveDown(2);
    document
      .fontSize(9)
      .text(
        "Document de préparation uniquement — ne constitue pas un bulletin de paie légal. " +
          "La conformité doit être vérifiée par un professionnel de la paie du pays concerné.",
      );
    document.end();
  });
}
