import katex from "./vendor/katex/katex.mjs";

// Some responses escape the delimiters twice. Match their actual length,
// never unescape a whole translation (a matrix uses \\ between rows).
const opening = /\\{1,2}[([]|\$\$/;
const closing = { "(": ")", "[": "]", "$": "$" };

function delimiters(source, open) {
  const kind = open.at(-1);
  const end = open.slice(0, -1) + closing[kind];
  // A repeated wrapper such as \(\(d_k\)\) is different from two
  // adjacent expressions. Wait for *both* closing tokens on a stream.
  const twice = kind !== "$" && source.startsWith(open, open.length);
  return { size: twice ? open.length * 2 : open.length, end: twice ? end + end : end, kind };
}

// Keep a partial delimiter or unfinished formula out of the visible text.
// Each complete expression is typeset once, even on long streams.
export function nextPart(source, final) {
  const open = opening.exec(source);
  if (open?.index === 0) {
    const { size, end, kind } = delimiters(source, open[0]);
    const close = source.indexOf(end, size);
    if (close < 0) return final ? { text: source, broken: true } : null;
    const text = source.slice(0, close + size);
    let tex = source.slice(size, close).trim();
    // A fully escaped, simple expression can also have doubled commands.
    // Leave environments, manual line breaks and mixed escaping untouched.
    const escaped = /\\\\(?=[a-zA-Z,;:!|{}%#&_])/g;
    if (size === 3 && tex.includes("\\\\") && !/\\(?:begin|end)\b/.test(tex) &&
        !tex.replace(escaped, "").includes("\\")) {
      tex = tex.replace(escaped, "\\");
    }
    return { text, tex, display: kind !== "(" || /\\tag\*?\{/.test(tex) };
  }
  let end = open?.index ?? source.length;
  if (!open && !final) end -= /(?:\\{1,2}|\$)$/.exec(source)?.[0].length ?? 0;
  return end ? { text: source.slice(0, end) } : null;
}

// Permit line breaks between complete expressions, never within a subscript,
// fraction, matrix, function argument or pair of stretchy delimiters.
export function displayParts(tex) {
  const label = tex.match(/\\tag\*?\{\s*(\d+[a-z]?)\s*\}/);
  if (label) tex = tex.replace(label[0], "").trim();
  let depth = 0, from = 0;
  const parts = [];
  if (!/\\begin\b/.test(tex)) {
    for (const match of tex.matchAll(/\\(?:left|right)\s*(?:\\[a-zA-Z]+|\\?.)|\\[{},;]|[{}()[\]]|[,;](?!\d)\s*(?:\\(?:qquad|quad|[,;:])\s*)?/g)) {
      const c = match[0][0];
      if ("{([".includes(c) || match[0].startsWith("\\left")) depth++;
      else if ("})]".includes(c) || match[0].startsWith("\\right")) depth--;
      else if (!depth && (c === "," || c === ";")) {
        parts.push(tex.slice(from, match.index + 1));
        from = match.index + match[0].length;
      }
    }
  }
  if (from < tex.length) parts.push(tex.slice(from));
  return { parts, label: label ? "(" + label[1] + ")" : "" };
}

export function typeset(tex, display, target) {
  if (!tex || tex.length > 4096 || /\\(?:href|url|includegraphics|html\w*|def|gdef|let|newcommand|renewcommand)\b/.test(tex)) {
    throw new Error("Unsupported formula");
  }
  katex.render(tex, target, {
    displayMode: display, throwOnError: true, trust: false, strict: "ignore",
    maxExpand: 300, maxSize: 12,
  });
}

function renderFormula({ tex, display }) {
  const wrapper = document.createElement("span");
  wrapper.className = display ? "pdfsel-equation" : "pdfsel-inline";
  if (!display) {
    typeset(tex, false, wrapper);
    return wrapper;
  }
  const { parts, label } = displayParts(tex);
  for (const part of parts) {
    const expression = document.createElement("span");
    typeset(part, true, expression);
    wrapper.append(expression);
  }
  if (label) {
    const tag = document.createElement("span");
    tag.className = "pdfsel-number";
    tag.textContent = label;
    wrapper.append(tag);
  }
  return wrapper;
}

function originalBlock(original, expanded) {
  const { label, copy } = original;
  const details = document.createElement("details");
  details.className = "pdfsel-original";
  details.open = expanded;
  const summary = document.createElement("summary");
  summary.textContent = (expanded ? "请核对 PDF 原式 " : "查看 PDF 原式 ") + label;
  const strip = document.createElement("div");
  const zoom = document.createElement("button");
  zoom.type = "button";
  zoom.title = "放大或缩小原式";
  zoom.setAttribute("aria-label", zoom.title);
  zoom.setAttribute("aria-pressed", "false");
  zoom.addEventListener("click", () => {
    zoom.setAttribute("aria-pressed", String(zoom.getAttribute("aria-pressed") !== "true"));
    details.dispatchEvent(new Event("toggle"));
  });
  zoom.append(copy);
  strip.append(zoom);
  details.append(summary, strip);
  details.addEventListener("toggle", () => {
    if (!details.open || !original.sharpen) return;
    void original.sharpen().catch(() => {}); // The captured crop is still usable.
    original.sharpen = null;
  });
  return details;
}

export function createRenderer(result, originals = []) {
  result.replaceChildren();
  let offset = 0, broken = false, preview, previous = "";
  const equations = [];
  return function render(value, final = false) {
    // Final numeric formatting can correct an earlier streamed substring.
    if (final && offset && !value.startsWith(previous.slice(0, offset))) {
      result.replaceChildren();
      equations.length = offset = 0;
      preview = null;
      broken = false;
    }
    previous = value;
    while (offset < value.length) {
      const part = nextPart(value.slice(offset), final);
      if (!part) {
        // Preview a complete first expression while the rest is streaming.
        if (!offset && !preview && value.length > 5) {
          const { size } = delimiters(value, opening.exec(value)[0]);
          const parts = displayParts(value.slice(size)).parts;
          if (parts.length > 1 && /[=∈≤≥]/.test(parts[0])) {
            try {
              preview = renderFormula({ tex: parts[0], display: true });
              result.append(preview);
            } catch {
              // A partial environment may still be incomplete.
            }
          }
        }
        break;
      }
      if (preview) {
        preview.remove();
        preview = null;
      }
      offset += part.text.length;
      if (part.tex !== undefined) {
        try {
          const element = renderFormula(part);
          result.append(element);
          if (part.display) equations.push({ tex: part.tex, element });
          continue;
        } catch {
          broken = true;
        }
      }
      broken ||= !!part.broken;
      if (result.lastChild?.nodeType === Node.TEXT_NODE) result.lastChild.appendData(part.text);
      else result.append(document.createTextNode(part.text));
    }
    if (final) {
      for (const original of originals) {
        const eq = equations.find(e => displayParts(e.tex).label === original.label);
        const suspect = !eq || (original.value.includes("\\frac") && !/\\[dt]?frac(?![a-zA-Z])/.test(eq.tex)) ||
          (original.value.includes("∑") && !/\\sum(?![a-zA-Z])|∑/.test(eq.tex));
        const block = originalBlock(original, suspect || broken);
        if (eq) eq.element.after(block);
        else result.append(block);
        broken ||= suspect;
      }
    }
    return { visible: offset > 0 || !!preview, broken };
  };
}
