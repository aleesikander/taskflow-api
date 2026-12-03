import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { decodeHTMLStrict } from 'entities';
import { marked, type MarkedToken, type Token } from 'marked';
import PDFDocument from 'pdfkit';

const bodyFont = fileURLToPath(new URL('../assets/NotoSans-Regular.ttf', import.meta.url));
const margin = 56;
const bodySize = 11;
const lineGap = 3;
const bodyColor = '#182332';
const headingColor = '#173d60';
const headingSizes = [27, 19, 15, 13, 12, 11];

type InlineStyle = { bold?: boolean; italic?: boolean; code?: boolean; strike?: boolean };
type TextRun = { text: string; style: InlineStyle };

function inlineRuns(tokens: Token[], style: InlineStyle = {}, literal = false): TextRun[] {
  // The built-in lexer produces only Marked's standard tokens.
  return (tokens as MarkedToken[]).flatMap((token): TextRun[] => {
    switch (token.type) {
      case 'strong': return inlineRuns(token.tokens, { ...style, bold: true }, literal);
      case 'em': return inlineRuns(token.tokens, { ...style, italic: true }, literal);
      case 'del': return inlineRuns(token.tokens, { ...style, strike: true }, literal);
      case 'link': return inlineRuns(token.tokens, style, literal || Boolean(token.autolink));
      case 'image': return inlineRuns(token.tokens, style, literal);
      case 'codespan': return [{ text: token.text, style: { ...style, code: true } }];
      case 'br': return [{ text: '\n', style }];
      case 'checkbox': return [{ text: token.checked ? '[x] ' : '[ ] ', style }];
      case 'text':
        return [{
          text: (literal || token.escaped ? token.text : decodeHTMLStrict(token.text))
            .replace(/\n[ \t]*/g, ' '),
          style,
        }];
      case 'escape':
      case 'html': return [{ text: token.text, style }];
      default: return [];
    }
  });
}

export function generateMarkdownPdf(markdown: string): Promise<Buffer> {
  const tokens = marked.lexer(markdown);
  const doc = new PDFDocument({
    size: 'A4', margin, font: bodyFont, info: { Title: 'Markdown document' },
  });
  const right = doc.page.width - margin;

  function fontFor({ text, style }: TextRun) {
    return style.code && /^[\t\n -~]*$/.test(text) ? 'Courier' : bodyFont;
  }

  function keepSpace(height: number) {
    if (doc.y > margin && doc.y + height > doc.page.height - margin) doc.addPage();
  }

  function writeRuns(runs: TextRun[], x: number, size = bodySize, color = bodyColor, gap = 8) {
    const visible = runs.filter(({ text }) => text.length > 0);
    visible.forEach((run, index) => {
      const { bold, italic, strike, code } = run.style;
      // Apply emphasis to the embedded Unicode font, including Greek and Cyrillic text.
      const ink = code ? '#324c66' : color;
      doc.font(fontFor(run)).fontSize(size).fillColor(ink).strokeColor(ink).lineWidth(0.28);
      const options = {
        width: right - x, lineGap, continued: index < visible.length - 1,
        fill: true, stroke: Boolean(bold), oblique: italic ? 12 : false, strike: Boolean(strike),
      };
      if (index === 0) doc.text(run.text, x, doc.y, options);
      else doc.text(run.text, options);
    });
    if (visible.length > 0) doc.y += gap;
  }

  function render(blocks: Token[], x = margin, gap = 8) {
    for (const token of blocks as MarkedToken[]) {
      switch (token.type) {
        case 'heading': {
          const size = headingSizes[token.depth - 1] ?? bodySize;
          const runs = inlineRuns(token.tokens, { bold: true });
          const title = runs.map(({ text }) => text).join('');
          doc.font(bodyFont).fontSize(size);
          const height = doc.heightOfString(title, { width: right - x, lineGap });
          keepSpace(height + (doc.y > margin ? 8 : 0) + 29);
          if (doc.y > margin) doc.y += 8;
          writeRuns(runs, x, size, headingColor, 6);
          break;
        }
        case 'paragraph':
        case 'text':
          writeRuns(token.tokens ? inlineRuns(token.tokens) : inlineRuns([token]), x, bodySize, bodyColor, gap);
          break;
        case 'list': {
          const start = token.start === '' ? 1 : token.start;
          doc.font(bodyFont).fontSize(bodySize);
          const markerWidth = token.ordered ? doc.widthOfString(`${start + token.items.length - 1}.`) + 8 : 16;
          const itemX = Math.min(x + markerWidth, right - 120);
          for (const [index, item] of token.items.entries()) {
            doc.font(bodyFont).fontSize(bodySize).fillColor(headingColor);
            keepSpace(doc.currentLineHeight(true) + lineGap);
            const y = doc.y;
            const marker = token.ordered ? `${start + index}.` : '•';
            doc.text(marker, Math.min(x, itemX - markerWidth), y, { lineBreak: false });
            doc.y = y;
            render(item.tokens, itemX, token.loose ? gap : 3);
            if (doc.y === y) doc.y += doc.currentLineHeight(true) + lineGap;
          }
          doc.y += gap;
          break;
        }
        case 'code':
          writeRuns([{ text: token.text.replaceAll('\t', '    '), style: { code: true } }],
            Math.min(x + 12, right - 100), 9.5, bodyColor, gap + 4);
          break;
        case 'html':
          writeRuns([{ text: token.text.trimEnd(), style: {} }], x, bodySize, bodyColor, gap);
          break;
        case 'blockquote':
          render(token.tokens, Math.min(x + 16, right - 120), gap);
          break;
        case 'hr':
          keepSpace(12);
          doc.strokeColor('#cbd7e2').lineWidth(1).moveTo(x, doc.y + 4).lineTo(right, doc.y + 4).stroke();
          doc.y += 12;
          break;
        case 'table':
          for (const row of [token.header, ...token.rows]) {
            const runs = row.flatMap((cell, index) => [
              ...(index === 0 ? [] : [{ text: '  |  ', style: {} }]),
              ...inlineRuns(cell.tokens, { bold: cell.header }),
            ]);
            writeRuns(runs, x);
          }
          break;
      }
    }
  }

  try {
    render(tokens);
    doc.end();
    return buffer(doc);
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
