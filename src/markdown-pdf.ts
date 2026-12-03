import { defaultConfig } from 'md-to-pdf/dist/lib/config.js';
import { getHtml } from 'md-to-pdf/dist/lib/get-html.js';
import { Renderer } from 'marked';
import puppeteer from 'puppeteer';

const printStyles = `
  body {
    color: #182332;
    font: 11pt/1.55 Arial, sans-serif;
    overflow-wrap: anywhere;
  }
  h1, h2, h3, h4, h5, h6 {
    color: #173d60;
    line-height: 1.22;
    margin: 1.25em 0 .45em;
    break-after: avoid;
  }
  h1 { font-size: 27pt; border-bottom: 1px solid #cbd7e2; padding-bottom: .25em; }
  h2 { font-size: 18pt; }
  h3 { font-size: 14pt; }
  body > :first-child { margin-top: 0; }
  p, ul, ol, pre { margin: 0 0 .85em; orphans: 3; widows: 3; }
  li p { margin-bottom: .3em; }
  code { font: 9.5pt/1.45 monospace; }
  pre {
    background: #f1f5f9;
    border: 1px solid #dbe4ed;
    border-radius: 4px;
    padding: .75em 1em;
    white-space: pre-wrap;
  }
`;

export async function generateMarkdownPdf(markdown: string): Promise<Buffer> {
  const renderer = new Renderer();
  renderer.html = (source) => source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  renderer.link = (_href, _title, text) => text;
  renderer.image = (_href, _title, text) => text;

  // Use md-to-pdf's renderer directly to skip front-matter parsing and its file server.
  const html = getHtml(markdown, {
    ...defaultConfig,
    document_title: 'Markdown document',
    marked_options: { renderer },
  }).replace('<head>', `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>${printStyles}</style>`);

  const browser = await puppeteer.launch({ headless: 'shell', timeout: 15_000 });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(html, { waitUntil: 'load', timeout: 10_000 });
    const pdf = await page.pdf({
      format: 'A4',
      margin: { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' },
      printBackground: true,
      timeout: 10_000,
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
