import { fileURLToPath } from 'node:url';
import { buffer } from 'node:stream/consumers';
import PDFDocument from 'pdfkit';

type ReportTask = {
  task: { title: string; description?: string; completed: boolean };
  createdAt: number;
};

const reportFont = fileURLToPath(new URL('../assets/NotoSans-Regular.ttf', import.meta.url));
const pageMargin = 45;
const columnWidths = [124, 219, 80, 82] as const;
const cellPadding = 8;
const rowTextHeight = 550;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function splitCellText(doc: PDFKit.PDFDocument, text: string, columnWidth: number) {
  const options = { width: columnWidth - cellPadding * 2 };
  if (doc.heightOfString(text, options) <= rowTextHeight) return [text];

  // Keep unusually tall cells within a page, with room for the report header.
  const offsets = [...graphemes.segment(text)].map(({ index }) => index);
  offsets.push(text.length);
  const chunks: string[] = [];
  let start = 0;
  while (start < offsets.length - 1) {
    let firstTooTall = offsets.length;
    let lastFit = start + 1;
    while (lastFit + 1 < firstTooTall) {
      const middle = Math.floor((lastFit + firstTooTall) / 2);
      const chunk = text.slice(offsets[start], offsets[middle]);
      if (doc.heightOfString(chunk, options) <= rowTextHeight) {
        lastFit = middle;
      } else {
        firstTooTall = middle;
      }
    }
    // Prefer a line break when one is near the page boundary.
    const chunk = text.slice(offsets[start], offsets[lastFit]);
    const lineBreak = chunk.lastIndexOf('\n');
    if (lineBreak > chunk.length / 2 && lineBreak < chunk.length - 1) {
      const boundary = offsets.indexOf((offsets[start] ?? 0) + lineBreak + 1, start + 1);
      if (boundary > start) lastFit = boundary;
    }
    chunks.push(text.slice(offsets[start], offsets[lastFit]));
    start = lastFit;
  }
  return chunks;
}

export async function generateTasksPdf(tasks: readonly ReportTask[]) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: pageMargin,
    font: reportFont,
    info: { Title: 'Taskflow Task Report' },
  });

  doc.fillColor('#166b69').fontSize(10).text('Taskflow');
  doc.fillColor('#18283d').fontSize(28).text('Task report');
  doc.fillColor('#40536b').fontSize(10).text(`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`);
  doc.moveDown();

  if (tasks.length === 0) {
    doc.text('No tasks to report.');
  } else {
    doc.fontSize(9);
    let y = doc.y;
    const tableWidth = columnWidths.reduce((sum: number, width) => sum + width, 0);
    const headings = ['Title', 'Description', 'Status', 'Created (UTC)'];

    function drawRow(cells: readonly string[], height: number, background: string, color: string, statusColor = color) {
      doc.rect(pageMargin, y, tableWidth, height).fill(background);
      let x = pageMargin;
      for (const [index, width] of columnWidths.entries()) {
        doc.fillColor(index === 2 ? statusColor : color);
        doc.text(cells[index] ?? '', x + cellPadding, y + cellPadding, {
          width: width - cellPadding * 2,
        });
        x += width;
      }
      y += height;
      doc.lineWidth(0.5).strokeColor('#d6dfe7')
        .moveTo(pageMargin, y).lineTo(pageMargin + tableWidth, y).stroke();
    }

    const headingHeight = doc.currentLineHeight(true) + cellPadding * 2;
    drawRow(headings, headingHeight, '#243e55', '#ffffff');

    for (const [index, { task, createdAt }] of tasks.entries()) {
      const titles = splitCellText(doc, task.title, columnWidths[0]);
      const descriptions = splitCellText(doc, task.description || '—', columnWidths[1]);
      const status = task.completed ? 'Completed' : 'Incomplete';
      const date = new Date(createdAt).toISOString().slice(0, 10);
      for (let row = 0; row < Math.max(titles.length, descriptions.length); row++) {
        const cells = [titles[row] ?? '', descriptions[row] ?? '',
          row === 0 ? status : '', row === 0 ? date : ''];
        const height = Math.max(...columnWidths.map((width, column) =>
          doc.heightOfString(cells[column] ?? '', { width: width - cellPadding * 2 })))
          + cellPadding * 2;
        if (y + height > doc.page.height - pageMargin) {
          doc.addPage();
          y = pageMargin;
          drawRow(headings, headingHeight, '#243e55', '#ffffff');
        }
        drawRow(cells, height, index % 2 === 0 ? '#ffffff' : '#f2f6fa', '#18283d',
          task.completed ? '#165747' : '#69470d');
      }
    }
  }

  doc.end();
  return buffer(doc);
}
