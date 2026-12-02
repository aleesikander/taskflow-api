import puppeteer from 'puppeteer';

type ReportTask = {
  task: { title: string; description?: string; completed: boolean };
  createdAt: number;
};

const renderTimeout = 15_000;

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function reportHtml(tasks: readonly ReportTask[]) {
  const rows = tasks.map(({ task, createdAt }) => `
    <tr>
      <th scope="row">${escapeHtml(task.title)}</th>
      <td class="description">${task.description ? escapeHtml(task.description) : '—'}</td>
      <td><span class="status ${task.completed ? 'completed' : 'incomplete'}">${task.completed ? 'Completed' : 'Incomplete'}</span></td>
      <td class="date">${new Date(createdAt).toISOString().slice(0, 10)}</td>
    </tr>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Taskflow Task Report</title>
  <style>
    @page { size: A4; margin: 16mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #18283d; font: 10pt/1.45 Arial, sans-serif; }
    header { padding: 0 0 14px; margin-bottom: 20px; border-bottom: 3px solid #166b69; }
    .brand { color: #166b69; font-size: 10pt; font-weight: bold; }
    h1 { margin: 3px 0 8px; font-size: 28pt; line-height: 1.1; }
    p { margin: 0; color: #40536b; }
    table { width: 100%; table-layout: fixed; border-spacing: 0; }
    thead { display: table-header-group; }
    thead th { background: #243e55; color: white; }
    th, td { text-align: left; vertical-align: top; padding: 9px; overflow-wrap: anywhere; }
    tbody th, tbody td { border-bottom: 1px solid #d6dfe7; }
    tbody tr { break-inside: avoid; }
    tbody tr:nth-child(even) { background: #f2f6fa; }
    col.title { width: 25%; }
    col.description { width: 42%; }
    col.status { width: 17%; }
    col.date { width: 16%; }
    td.description { white-space: pre-wrap; }
    td.date { white-space: nowrap; }
    span.status { display: inline-block; border-radius: 4px; padding: 2px 5px; font-weight: bold; }
    .completed { color: #165747; background: #e2f2ec; }
    .incomplete { color: #69470d; background: #fbefd4; }
  </style>
</head>
<body>
  <header>
    <div class="brand">Taskflow</div>
    <h1>Task report</h1>
    <p>${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}</p>
  </header>
  ${rows ? `<table aria-label="Tasks">
    <colgroup><col class="title"><col class="description"><col class="status"><col class="date"></colgroup>
    <thead><tr><th scope="col">Title</th><th scope="col">Description</th>
      <th scope="col">Status</th><th scope="col">Created (UTC)</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>` : '<p>No tasks to report.</p>'}
</body>
</html>`;
}

export async function generateTasksPdf(tasks: readonly ReportTask[]) {
  const browser = await puppeteer.launch({
    pipe: true,
    timeout: renderTimeout,
    protocolTimeout: renderTimeout,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(reportHtml(tasks), { timeout: renderTimeout });
    return Buffer.from(await page.pdf({
      printBackground: true,
      preferCSSPageSize: true,
      timeout: renderTimeout,
    }));
  } finally {
    await browser.close();
  }
}
