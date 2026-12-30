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

// Keep the source notation on screen. Equality is only used to recognize
// an unambiguous reformatting, never to invent a missing or changed value.
export const numericPrompt = "数字、正负号、精度、科学计数法和单位逐字照抄，25B 等不换算。";

const scale = { k: 3, K: 3, M: 6, B: 9, T: 12, 千: 3, 万: 4, 亿: 8, 万亿: 12 };
const number = /(?<![\d.])([+−-]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE]([+−-]?\d+)|\s*(?:×|·|\\times|\\cdot)\s*10\s*\^\s*(?:\{([+−-]?\d+)\}|([+−-]?\d+)))?(?:[ \t]*(\\?[%％]|[kKMBT]\b|万亿|[千万亿]))?/g;

function quantities(text) {
  const list = [];
  for (const match of text.matchAll(number)) {
    const [raw, sign, digits, exp, braced, plain, unit = ""] = match;
    const power = braced ?? plain;
    // An ASCII hyphen in a name such as GPT-4 is not a minus sign.
    const hyphen = sign === "-" && /[a-zA-Z]/.test(text[match.index - 1] ?? "");
    const signed = hyphen ? "" : sign.replace("−", "-");
    const value = hyphen ? raw.slice(1) : raw;
    const suffix = /[%％]/.test(unit) ? "%" : "";
    const [whole, fraction = ""] = digits.replaceAll(",", "").split(".");
    const coefficient = (whole + fraction).replace(/^0+/, "");
    const significant = coefficient.replace(/0+$/, "");
    const exponent = Number((exp ?? power ?? "0").replace("−", "-")) +
      (scale[unit] ?? 0) - fraction.length + coefficient.length - significant.length;
    if (!Number.isSafeInteger(exponent)) continue;
    const key = signed + (significant ? significant + "e" + exponent : "0") + suffix;
    list.push({ key, value, index: match.index + Number(hyphen), unit,
      distinctive: !!(signed || unit || exp || power || /[.,]/.test(digits)) });
  }
  return list;
}

export function preserveNumbers(source, translated) {
  if (!/\d/.test(source) || typeof translated !== "string") return translated;
  const originals = new Map();
  for (const q of quantities(source)) {
    if (!originals.has(q.key)) originals.set(q.key, q);
    else if (originals.get(q.key)?.value !== q.value) originals.set(q.key, null);
  }
  if (![...originals.values()].some(q => q?.distinctive)) return translated;
  // Leave equations intact. In particular, writing 2e-4 into an equation
  // would typeset e as a variable. A standalone inline count can use prose.
  const math = [...translated.matchAll(/(\\{1,2}\(|\\{1,2}\[|\$\$)([\s\S]*?)(?:\\{1,2}[)\]]|\$\$)/g)];
  for (const q of quantities(translated).reverse()) {
    const src = originals.get(q.key);
    if (!src?.distinctive || src.value === q.value || src.value.includes("\\")) continue;
    const expanded = scale[src.unit] && !q.unit && /^[\d,]{4,}$/.test(q.value);
    if (!expanded && ((!q.distinctive && !src.value.includes(",")) ||
        Boolean(scale[src.unit]) !== Boolean(scale[q.unit]))) continue;
    const formula = math.find(m => m.index <= q.index && q.index < m.index + m[0].length);
    if (formula && (!formula[1].endsWith("(") || formula[2].trim() !== q.value)) continue;
    const start = formula?.index ?? q.index;
    const end = start + (formula?.[0] ?? q.value).length;
    translated = translated.slice(0, start) + src.value + translated.slice(end);
  }
  return translated;
}

function references(text, source) {
  const values = new Set();
  const normalized = text.replace(/10([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, "10^$1").normalize("NFKC")
    .replace(/\\(?:mathrm|text)\{([kKMBT])\}/g, "$1")
    .replace(/\\,/g, "").replace(/[–—]/g, "-").replace(/【/g, "[").replace(/】/g, "]")
    .replace(/(?<![×·\d])\b10\s*\^\s*\{?([+−-]?\d+)\}?/g, (s, power, i, all) =>
      /(?:\\times|\\cdot|[×·])\s*$/.test(all.slice(0, i)) ? s : "1e" + power);
  for (const [group] of normalized.matchAll(/\[\s*\d+(?:\s*[,、;-]\s*\d+)*\s*\]/g)) {
    for (const id of group.match(/\d+/g)) values.add("[" + id + "]");
  }
  for (const q of quantities(normalized)) {
    if (!source || q.distinctive) values.add(q.key);
  }
  return values;
}

export function missingReference(source, translation) {
  if (!/\d/.test(source)) return false;
  const expected = references(source, true);
  if (!expected.size) return false;
  const actual = references(String(translation), false);
  for (const value of expected) if (!actual.has(value)) return true;
  return false;
}
