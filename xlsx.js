/* Minimal .xlsx writer (stored zip + SpreadsheetML), no dependencies.
   makeXlsx([{name, rows: [[cell, ...], ...], widths?: [chars...], rtl?: true}]) -> Blob
   Cells: string | number (shown as 1,234.00) | {v, int?, bold?, fill?} | {f: "SUM(A1:A3)", v: cached result, bold?, fill?} | null.
   Give formulas their result in v: phone previews show v and never calculate.
   Row 1 of every sheet is styled as a header, unless the sheet has plain: true (no header, no grid lines; cells pick a look with {st}, see LOOKS).
   Optional per sheet: heights [points per row], freeze: rows kept on screen (default 1). */
(function(){
  const enc = new TextEncoder();
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

  function zip(files){ // [{name, data: Uint8Array}] -> Uint8Array, no compression
    const parts = [], central = []; let off = 0;
    for (const f of files){
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // UTF-8 names
      lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
      parts.push(new Uint8Array(lh.buffer), name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
      central.push(new Uint8Array(ch.buffer), name);
      off += 30 + name.length + size;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
    let p = 0; for (const a of all){ out.set(a, p); p += a.length; } return out;
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  const col = i => { let s = ""; i++; while (i){ const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  // styles: 0 normal, 1 header, 2 bold, 3 number, 4 bold number, 5 highlighted bold number
  // looks copied from the owner's own monthly sheet: [number format, font, fill, border]
  const LOOKS = { title: [0, 3, 0, 0], head: [0, 4, 4, 1], label: [0, 8, 6, 1], item: [0, 9, 6, 1], item2: [0, 9, 0, 0], exp: [0, 12, 6, 0],
    total: [167, 10, 6, 1], cost: [168, 11, 6, 1], cost2: [168, 11, 0, 0] };
  for (const [k, n, f] of [["no", 0, 5], ["date", 165, 4], ["name", 0, 6], ["text", 0, 4], ["phone", 49, 4], ["money", 166, 4], ["done", 0, 7]]){ LOOKS[k] = [n, f, 0, 1]; LOOKS[k + "2"] = [n, f, 5, 1]; }
  const lookId = k => 6 + Object.keys(LOOKS).indexOf(k);
  const font = (size, color, bold) => `<font>${bold ? "<b/>" : ""}<sz val="${size}"/><color rgb="FF${color}"/><name val="Corbel"/></font>`;
  const fill = c => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/></patternFill></fill>`;
  const EGP = "[$ج.م.-3801]";
  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="5"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="d/m/yyyy"/><numFmt numFmtId="166" formatCode="#,##0\\ ${EGP};\\-#,##0\\ ${EGP};&quot;&quot;"/><numFmt numFmtId="167" formatCode="#,##0\\ ${EGP};[Red]\\-#,##0\\ ${EGP}"/><numFmt numFmtId="168" formatCode="#,##0.0\\ ${EGP}"/></numFmts><fonts count="13"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font>${font(14, "404040", 1)}${font(10, "404040")}${font(8, "404040")}${font(11, "262626", 1)}${font(12, "00B050", 1)}${font(16, "000000", 1)}${font(14, "000000", 1)}${font(14, "4F6228", 1)}${font(14, "FF0000", 1)}${font(16, "FF0000", 1)}</fonts><fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF12121F"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDE7CF"/></patternFill></fill>${fill("D7E4BD")}${fill("EEF3E2")}${fill("EBF1DE")}</fills><borders count="2"><border/><border><left style="thin"><color rgb="FFC4D79B"/></left><right style="thin"><color rgb="FFC4D79B"/></right><top style="thin"><color rgb="FFC4D79B"/></top><bottom style="thin"><color rgb="FFC4D79B"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${6 + Object.keys(LOOKS).length}"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf fontId="2" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="164" fontId="2" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="2" fillId="3" applyNumberFormat="1" applyFont="1" applyFill="1"/>${Object.entries(LOOKS).map(([k, [n, f, b, d]]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${b}" borderId="${d}" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${k === "title" ? "" : ' horizontal="center" wrapText="1"'}/></xf>`).join("")}</cellXfs></styleSheet>`;

  function sheetXml(s){
    const rows = s.rows.map((r, ri) => `<row r="${ri + 1}"${s.heights?.[ri] ? ` ht="${s.heights[ri]}" customHeight="1"` : ""}>` + r.map((c, ci) => {
      if (c == null || c === "") return "";
      if (c.st && c.v == null && c.f == null) return `<c r="${col(ci)}${ri + 1}" s="${lookId(c.st)}"/>`; // colour only
      const ref = col(ci) + (ri + 1), o = typeof c === "object" ? c : { v: c };
      const isNum = o.f != null || typeof o.v === "number";
      const st = o.st ? lookId(o.st) : ri === 0 && !s.plain ? 1 : isNum && o.int ? 0 : isNum ? (o.fill ? 5 : o.bold ? 4 : 3) : (o.bold ? 2 : 0);
      if (o.f != null) return `<c r="${ref}" s="${st}"><f>${esc(o.f)}</f>${o.v == null ? "" : `<v>${o.v}</v>`}</c>`;
      if (typeof o.v === "number") return `<c r="${ref}" s="${st}"><v>${o.v}</v></c>`;
      return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${esc(o.v)}</t></is></c>`;
    }).join("") + `</row>`).join("");
    const cols = s.widths ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView${s.plain ? ' showGridLines="0"' : ""} workbookViewId="0"${s.rtl ? ' rightToLeft="1"' : ""}><pane ySplit="${s.freeze || 1}" topLeftCell="A${(s.freeze || 1) + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData></worksheet>`;
  }

  window.makeXlsx = function(sheets){
    const n = sheets.length, ct = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
    const files = [
      ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${ct}</Types>`],
      ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`],
      ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ["xl/styles.xml", STYLES],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
    ];
    return new Blob([zip(files.map(([name, xml]) => ({ name, data: enc.encode(xml) })))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  };
})();
