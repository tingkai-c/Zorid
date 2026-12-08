import { createHash } from "node:crypto";

export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function pdf(...labels: string[]) {
  const pageIds = labels.map((_, index) => 4 + index * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] /Count ${labels.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, label] of labels.entries()) {
    const contents = `BT /F1 26 Tf 58 710 Td (${label}) Tj ET\n`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageIds[index] + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${contents.length} >>\nstream\n${contents}endstream`,
    );
  }
  let document = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(document + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${document.length}\n%%EOF\n`);
}
