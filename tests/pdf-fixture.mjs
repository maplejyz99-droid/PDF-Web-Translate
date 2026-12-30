export function singlePagePdf(text) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>",
    "<< /Length " + text.length + " >>\nstream\n" + text + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
  ];
  let pdf = "%PDF-1.4\n", table = "0000000000 65535 f \n";
  for (const [i, body] of objects.entries()) {
    table += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
  }
  return pdf + "xref\n0 6\n" + table + "trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}
