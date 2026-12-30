import { ZipWriter } from './bookkeeping-zip.js';

// A small Excel writer: text, dates, money, totals and file links are all the tax package needs.
const xml = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const column = index => { let name = ''; for (index++; index; index = Math.floor((index - 1) / 26)) name = String.fromCharCode(65 + (index - 1) % 26) + name; return name; };
const serial = value => Math.round(Date.parse(`${value}T00:00:00Z`) / 86400000) + 25569;
const STYLE = { text: 0, header: 1, money: 2, date: 3, bold: 4, boldMoney: 5, title: 6, note: 7, link: 8, number: 0 };
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function cell(reference, value, type = 'text') {
  if (value && typeof value === 'object') {
    if (value.link) return `<c r="${reference}" s="${STYLE.link}" t="str"><f>HYPERLINK("${xml(value.link.replaceAll('"', '""'))}","${xml(String(value.text).replaceAll('"', '""'))}")</f><v>${xml(value.text)}</v></c>`;
    if (value.sum) return `<c r="${reference}" s="${STYLE.boldMoney}"><f>SUM(${value.sum})</f><v>${Number(value.value) || 0}</v></c>`;
    return cell(reference, value.value, value.type);
  }
  const style = STYLE[type] ?? 0;
  if (value == null || value === '') return style ? `<c r="${reference}" s="${style}"/>` : '';
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `<c r="${reference}" s="${style}"><v>${serial(value)}</v></c>`;
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${reference}" s="${style}"><v>${value}</v></c>`;
  // Inline text is never run as a formula, whatever a vendor name starts with.
  return `<c r="${reference}" s="${type === 'date' || type === 'money' ? 0 : style}" t="inlineStr"><is><t xml:space="preserve">${xml(String(value).slice(0, 32000))}</t></is></c>`;
}

function worksheet({ columns, rows, note, totals = [], plain = false }) {
  const output = [], write = (cells, height) => { const number = output.length + 1; output.push(`<row r="${number}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells(number)}</row>`); return number; };
  if (note) write(number => cell(`A${number}`, note, 'note'));
  const headerRow = plain ? 0 : write(number => columns.map((item, index) => cell(`${column(index)}${number}`, item.title, 'header')).join(''));
  for (const row of rows) write(number => row.map((value, index) => cell(`${column(index)}${number}`, value, columns[index]?.type)).join(''));
  const last = output.length;
  if (totals.length && rows.length) {
    write(number => columns.map((_, index) => {
      if (!totals.includes(index)) return index === 0 ? cell(`A${number}`, 'Total', 'bold') : '';
      const value = Math.round(rows.reduce((sum, row) => sum + (Number(row[index]) || 0), 0) * 100) / 100;
      return cell(`${column(index)}${number}`, { sum: `${column(index)}${headerRow + 1}:${column(index)}${last}`, value });
    }).join(''));
  }
  const freeze = plain ? '' : `<pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/>`;
  return `${HEADER}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"${plain ? ' showGridLines="0"' : ''}>${freeze}</sheetView></sheetViews>` +
    `<cols>${columns.map((item, index) => `<col min="${index + 1}" max="${index + 1}" width="${item.width || 16}" customWidth="1"/>`).join('')}</cols><sheetData>${output.join('')}</sheetData>` +
    `${!plain && rows.length ? `<autoFilter ref="A${headerRow}:${column(columns.length - 1)}${last}"/>` : ''}<pageSetup orientation="${columns.length > 5 ? 'landscape' : 'portrait'}" fitToHeight="0"/></worksheet>`;
}

const styles = `${HEADER}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00;[Red]\\-&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="mm/dd/yyyy"/></numFmts>` +
  '<fonts count="6"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF66756D"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF147762"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color auto="1"/></top><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  `<cellXfs count="9">${[[0, 0, 0, 0], [0, 1, 2, 0], [164, 0, 0, 0], [165, 0, 0, 0], [0, 2, 0, 0], [164, 2, 0, 1], [0, 3, 0, 0], [0, 4, 0, 0], [0, 5, 0, 0]].map(([format, font, fill, border]) => `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>`).join('')}</cellXfs>` +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export async function buildWorkbook(sheets) {
  const chunks = [], zip = new ZipWriter(async chunk => { chunks.push(chunk); });
  const add = (name, content) => zip.add(name, content, { compress: true });
  const filters = sheets.map((sheet, index) => ({ sheet, index })).filter(({ sheet }) => !sheet.plain && sheet.rows.length);
  await add('[Content_Types].xml', `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  await add('_rels/.rels', `${HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  await add('xl/workbook.xml', `${HEADER}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sheet, index) => `<sheet name="${xml(sheet.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets>` +
    `${filters.length ? `<definedNames>${filters.map(({ sheet, index }) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">'${xml(sheet.name.replaceAll("'", "''"))}'!$A$${sheet.note ? 2 : 1}:$${column(sheet.columns.length - 1)}$${sheet.rows.length + (sheet.note ? 2 : 1)}</definedName>`).join('')}</definedNames>` : ''}</workbook>`);
  await add('xl/_rels/workbook.xml.rels', `${HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`);
  await add('xl/styles.xml', styles);
  for (const [index, sheet] of sheets.entries()) await add(`xl/worksheets/sheet${index + 1}.xml`, worksheet(sheet));
  await zip.finish();
  return Buffer.concat(chunks);
}
