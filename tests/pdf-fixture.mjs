export function singlePagePdf(text) {
  return pagesPdf([text]);
}

export function pagesPdf(streams) {
  const kids = streams.map((_, i) => (4 + i * 2) + " 0 R").join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + streams.length + " /Kids [" + kids + "] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
  ];
  for (const text of streams) {
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents " +
        (objects.length + 2) + " 0 R /Resources << /Font << /F 3 0 R >> >> >>",
      "<< /Length " + text.length + " >>\nstream\n" + text + "endstream",
    );
  }
  let pdf = "%PDF-1.4\n", table = "0000000000 65535 f \n";
  for (const [i, body] of objects.entries()) {
    table += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
  }
  const size = objects.length + 1;
  return pdf + "xref\n0 " + size + "\n" + table + "trailer\n<< /Root 1 0 R /Size " +
    size + " >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}
