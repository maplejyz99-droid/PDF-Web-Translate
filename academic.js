// Hints only. Neither matching nor validation changes the PDF selection.
const terms = [
  ["learning rate transfer", "学习率迁移"], ["weight decay", "权重衰减"],
  ["gradient clipping", "梯度裁剪"], ["gradient norm", "梯度范数"],
  ["healthy norm", "正常的范数"],
  ["vanishing gradient", "梯度消失"], ["preconditioning", "预条件化"],
  ["ablation study", "消融实验"], ["scaling law", "缩放定律"],
  ["self-attention", "自注意力"], ["multi-head attention", "多头注意力"],
  ["dot-product attention", "点积注意力"], ["additive attention", "加性注意力"],
  ["embedding", "嵌入"],
  ["residual connection", "残差连接"], ["residual learning", "残差学习"],
  ["batch normalization", "批归一化"], ["fine-tuning", "微调"],
];
const glossary = terms.map(([term, meaning]) => {
  const phrase = term.replaceAll("-", "[- ]").replace(/study$/, "stud(?:y|ies)");
  const plural = /(?:norm|gradient|law|embedding|connection)$/.test(term) ? "s?" : "";
  const key = "\\b" + phrase + plural + "\\b";
  const unscaled = term.endsWith("attention") ? new RegExp(key + " without scaling\\b", "i") : null;
  return { pattern: new RegExp(key, "i"), unscaled, term, meaning };
});

export function termHints(text) {
  const source = text.normalize("NFKC").replace(/[‐‑]/g, "-").replace(/-[ \t]*\r?\n\s*/g, "-").replace(/\s+/g, " ");
  const matches = [];
  for (const { pattern, unscaled, term, meaning } of glossary) {
    if (!pattern.test(source)) continue;
    // English postmodifiers can otherwise become conditions on both methods.
    if (unscaled?.test(source)) {
      matches.push(term + " without scaling＝未缩放的" + meaning);
    } else {
      matches.push(term + "＝" + meaning);
    }
    if (matches.length === 6) break;
  }
  const glossaryHint = matches.length ? " 机器学习术语参考（以语境为准）：" + matches.join("，") + "。" : "";
  return glossaryHint + (/\btokens?\b/i.test(source) ? " token 和 tokens 保留英文，其余照常翻译。" : "");
}

// Check distinctive values, not every integer (page numbers, footnotes, etc.).
// Compare citation IDs independently of grouping and order.
function references(text, source) {
  const values = new Set();
  const normalized = text.replace(/10([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, "10^$1").normalize("NFKC")
    .replace(/\\(?:mathrm|text)\{([BMK])\}/g, "$1")
    .replace(/\\([%,])|\\(?:cdot|times)\b/g, (op, ch) => ch === "%" ? "%" : ch === "," ? "" : "×")
    .replace(/[−–—]/g, "-").replace(/【/g, "[").replace(/】/g, "]")
    .replace(/(\d)\s+(?=%|[BMK]\b)/g, "$1").replace(/\b10\s*\^\s*\{?([+-]?\d+)\}?/g, "1e$1")
    .replace(/(\d)\s*[×·]\s*1e([+-]?\d+)/g, "$1e$2");
  for (const [group] of normalized.matchAll(/\[\s*\d+(?:\s*[,、;-]\s*\d+)*\s*\]/g)) {
    for (const id of group.match(/\d+/g)) values.add("[" + id + "]");
  }
  const scales = { B: 1e9, M: 1e6, K: 1e3, 亿: 1e8, 万: 1e4 };
  for (const [raw, number, unit] of normalized.matchAll(/(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(%|[BMK]\b|亿|万)?/g)) {
    const scale = scales[unit];
    if (scale) values.add(String(Number(number) * scale));
    else if (!source || !/^\d+$/.test(raw)) values.add(String(Number(number)) + (unit ?? ""));
  }
  return values;
}

export function missingReference(source, translation) {
  const expected = references(source, true);
  if (!expected.size) return false;
  const actual = references(translation, false);
  for (const value of expected) if (!actual.has(value)) return true;
  return false;
}
