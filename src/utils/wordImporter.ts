import JSZip from 'jszip';
import mammoth from 'mammoth';
import type {
  BSStatement,
  MatchingStatement,
  Question,
  QuestionOption,
  QuestionType,
} from '../types';
import { DEFAULT_QUESTION_DURATION } from '../types';

export type ImportedQuestionDraft = Omit<Question, 'id' | 'teacherId' | 'createdAt' | 'updatedAt'>;

/**
 * Converts a Word OMML (<m:oMath>) XML node recursively into LaTeX syntax
 */
function ommlNodeToLatex(node: Element): string {
  const local = node.localName;

  if (local === 't') {
    return node.textContent || '';
  }

  if (local === 'f') {
    // Fraction: <m:num> / <m:den>
    const num = Array.from(node.children).find((c) => c.localName === 'num');
    const den = Array.from(node.children).find((c) => c.localName === 'den');
    const numTxt = num ? childrenToLatex(num) : '';
    const denTxt = den ? childrenToLatex(den) : '';
    return `\\frac{${numTxt}}{${denTxt}}`;
  }

  if (local === 'sSup') {
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    const sup = Array.from(node.children).find((c) => c.localName === 'sup');
    return `{${e ? childrenToLatex(e) : ''}}^{${sup ? childrenToLatex(sup) : ''}}`;
  }

  if (local === 'sSub') {
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    const sub = Array.from(node.children).find((c) => c.localName === 'sub');
    return `{${e ? childrenToLatex(e) : ''}}_{${sub ? childrenToLatex(sub) : ''}}`;
  }

  if (local === 'sSubSup') {
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    const sub = Array.from(node.children).find((c) => c.localName === 'sub');
    const sup = Array.from(node.children).find((c) => c.localName === 'sup');
    return `{${e ? childrenToLatex(e) : ''}}_{${sub ? childrenToLatex(sub) : ''}}^{${sup ? childrenToLatex(sup) : ''}}`;
  }

  if (local === 'rad') {
    const deg = Array.from(node.children).find((c) => c.localName === 'deg');
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    const degTxt = deg ? childrenToLatex(deg).trim() : '';
    const eTxt = e ? childrenToLatex(e) : '';
    return degTxt ? `\\sqrt[${degTxt}]{${eTxt}}` : `\\sqrt{${eTxt}}`;
  }

  if (local === 'd') {
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    return `\\left(${e ? childrenToLatex(e) : ''}\\right)`;
  }

  if (local === 'nary') {
    const sub = Array.from(node.children).find((c) => c.localName === 'sub');
    const sup = Array.from(node.children).find((c) => c.localName === 'sup');
    const e = Array.from(node.children).find((c) => c.localName === 'e');
    return `\\sum_{${sub ? childrenToLatex(sub) : ''}}^{${sup ? childrenToLatex(sup) : ''}} ${e ? childrenToLatex(e) : ''}`;
  }

  return childrenToLatex(node);
}

function childrenToLatex(el: Element): string {
  let out = '';
  for (const child of Array.from(el.children)) {
    out += ommlNodeToLatex(child);
  }
  return out;
}

/**
 * Pre-processes a .docx ArrayBuffer to preserve OMML math formulas (as $...$ text runs)
 * and paragraph alignments before passing to Mammoth.
 */
async function preprocessDocxWithMathAndAlignments(
  arrayBuffer: ArrayBuffer
): Promise<{ modifiedBuffer: ArrayBuffer; alignments: string[] }> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    return { modifiedBuffer: arrayBuffer, alignments: [] };
  }

  const xmlText = await docFile.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
  const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  // Extract paragraph alignments in order
  const alignments: string[] = [];
  const paragraphs = Array.from(xmlDoc.getElementsByTagNameNS(W_NS, 'p'));
  for (const p of paragraphs) {
    const pPr = Array.from(p.children).find((c) => c.localName === 'pPr');
    const jc = pPr ? Array.from(pPr.children).find((c) => c.localName === 'jc') : undefined;
    const val = jc?.getAttribute('w:val') || jc?.getAttribute('val') || 'justify';
    if (val === 'both' || val === 'distribute') alignments.push('justify');
    else if (val === 'center') alignments.push('center');
    else if (val === 'right' || val === 'end') alignments.push('right');
    else alignments.push('left');
  }

  // Replace every <m:oMath> with a <w:r><w:t>$...$</w:t></w:r> so Mammoth preserves equations!
  const oMaths = Array.from(xmlDoc.getElementsByTagName('*')).filter(
    (el) => el.localName === 'oMath'
  );
  for (const mNode of oMaths) {
    const latex = childrenToLatex(mNode).trim();
    const wRun = xmlDoc.createElementNS(W_NS, 'w:r');
    const wText = xmlDoc.createElementNS(W_NS, 'w:t');
    wText.setAttribute('xml:space', 'preserve');
    wText.textContent = latex ? ` $${latex}$ ` : '';
    wRun.appendChild(wText);
    mNode.parentNode?.replaceChild(wRun, mNode);
  }

  const serializer = new XMLSerializer();
  const updatedXml = serializer.serializeToString(xmlDoc);
  zip.file('word/document.xml', updatedXml);
  const modifiedBuffer = await zip.generateAsync({ type: 'arraybuffer' });
  return { modifiedBuffer, alignments };
}

function applyParagraphAlignmentsToHtml(html: string, alignments: string[]): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return html;

  const pEls = Array.from(root.querySelectorAll('p'));
  pEls.forEach((p, idx) => {
    const align = alignments[idx] || 'justify';
    if (!p.style.textAlign) {
      p.style.textAlign = align;
    }
  });
  return root.innerHTML;
}

function stripTags(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

function parseSingleQuestionBlock(
  blockElements: Element[],
  subject: string,
  className: string
): ImportedQuestionDraft | null {
  if (blockElements.length === 0) return null;

  // Detect explicit type marker like [PG], [PGK], [BS], [MENJODOHKAN], [ISIAN], [URAIAN]
  const fullPlain = blockElements.map((el) => el.textContent || '').join('\n');
  let detectedType: QuestionType = 'PG';

  const typeMarkerMatch = fullPlain.match(/\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/i);
  if (typeMarkerMatch) {
    detectedType = typeMarkerMatch[1].toUpperCase() as QuestionType;
  } else if (/benar\s*[-/]\s*salah|\(B\s*\/\s*S\)/i.test(fullPlain)) {
    detectedType = 'BS';
  } else if (/menjodohkan|pasangkan/i.test(fullPlain)) {
    detectedType = 'MENJODOHKAN';
  } else if (/uraian|essay|jelaskan|analisislah/i.test(fullPlain) && !/\n\s*[A-E][\.\)]/m.test(fullPlain)) {
    detectedType = 'URAIAN';
  }

  const promptParts: string[] = [];
  const options: QuestionOption[] = [];
  const bsStatements: BSStatement[] = [];
  const matchingStatements: MatchingStatement[] = [];
  let correctKeys: string[] = [];
  let shortAnswerKey = '';
  let essayKeywords = '';
  let inOptionsSection = false;

  for (const el of blockElements) {
    const tag = el.tagName.toLowerCase();
    const rawHtml = el.outerHTML;
    const text = (el.textContent || '').trim();

    if (!text && !el.querySelector('img, table')) continue;

    // Clean leading question number (e.g. "1. " or "Soal 1:") & type marker from first text element
    let cleanedHtml = rawHtml
      .replace(/\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/gi, '')
      .replace(/(<p[^>]*>)\s*(?:Soal\s*)?\d+\s*[\.\):]\s*/i, '$1');

    // Check Kunci / Jawaban line
    const kunciMatch = text.match(/^(?:Kunci(?:\s*Jawaban)?|Jawaban)\s*[:=]\s*(.+)$/i);
    if (kunciMatch) {
      const val = kunciMatch[1].trim();
      if (detectedType === 'PG' || detectedType === 'PGK') {
        correctKeys = val
          .toUpperCase()
          .split(/[,;\s]+/)
          .map((k) => k.trim())
          .filter((k) => ['A', 'B', 'C', 'D', 'E'].includes(k));
      } else if (detectedType === 'BS') {
        const vals = val.split(/[,;\s]+/).map((v) => v.trim().toUpperCase());
        bsStatements.forEach((st, idx) => {
          if (vals[idx]) {
            st.correct = vals[idx] === 'B' || vals[idx] === 'BENAR' || vals[idx] === 'TRUE';
          }
        });
      } else if (detectedType === 'MENJODOHKAN') {
        const pairs = val.split(/[,;]+/).map((p) => p.trim());
        pairs.forEach((pair, idx) => {
          const m = pair.match(/(?:\d+\s*[-=:>]\s*)?([A-E1-5])/i);
          if (m && matchingStatements[idx]) {
            const code = m[1].toUpperCase();
            const mapNum: Record<string, string> = { A: 'M1', B: 'M2', C: 'M3', D: 'M4', E: 'M5', '1': 'M1', '2': 'M2', '3': 'M3', '4': 'M4', '5': 'M5' };
            matchingStatements[idx].correctOptionId = mapNum[code] || 'M1';
          }
        });
      } else if (detectedType === 'ISIAN') {
        shortAnswerKey = val;
      } else if (detectedType === 'URAIAN') {
        essayKeywords = val;
      }
      continue;
    }

    // Keep tables and images inside stimulus
    if (tag === 'table' || el.querySelector('table') || (!text && el.querySelector('img'))) {
      // Check if it's a Benar-Salah table (3 statement rows)
      if (detectedType === 'BS' && tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr')).slice(1); // skip header
        if (rows.length >= 2 && rows.length <= 5) {
          rows.forEach((tr, idx) => {
            const cells = Array.from(tr.querySelectorAll('td, th'));
            if (cells.length >= 1) {
              const stmtText = cells[0].innerHTML.trim();
              const ansCell = (cells[1]?.textContent || '').trim().toUpperCase();
              const isBenar = ansCell.includes('BENAR') || ansCell === 'B';
              bsStatements.push({
                id: `bs_${idx + 1}`,
                textHtml: stmtText,
                correct: isBenar,
              });
            }
          });
          if (bsStatements.length > 0) continue;
        }
      }
      promptParts.push(cleanedHtml);
      continue;
    }

    // Detect PG/PGK/Menjodohkan Option lines: A. ..., B. ..., etc.
    const optMatch = text.match(/^([A-E])\s*[\.\)]\s*(.+)$/i);
    if (optMatch && (detectedType === 'PG' || detectedType === 'PGK' || detectedType === 'MENJODOHKAN')) {
      inOptionsSection = true;
      const letter = optMatch[1].toUpperCase();
      const optInnerHtml = el.innerHTML.replace(/^\s*[A-E]\s*[\.\)]\s*/i, '').trim();
      const optId =
        detectedType === 'MENJODOHKAN'
          ? `M${['A', 'B', 'C', 'D', 'E'].indexOf(letter) + 1}`
          : letter;
      options.push({
        id: optId,
        textHtml: optInnerHtml || optMatch[2],
      });
      continue;
    }

    // Detect BS or Menjodohkan numbered statements: S1. ..., P1. ..., or (-) ...
    const stmtMatch = text.match(/^(?:P|S|Pernyataan)\s*(\d+)\s*[\.\):]\s*(.+)$/i);
    if (stmtMatch && (detectedType === 'BS' || detectedType === 'MENJODOHKAN')) {
      const idx = Number(stmtMatch[1]);
      let bodyText = el.innerHTML.replace(/^(?:P|S|Pernyataan)\s*\d+\s*[\.\):]\s*/i, '').trim();
      if (detectedType === 'BS') {
        const inlineTag = bodyText.match(/\((B|S|Benar|Salah)\)\s*$/i);
        let correct = true;
        if (inlineTag) {
          correct = /^B/i.test(inlineTag[1]);
          bodyText = bodyText.replace(/\((B|S|Benar|Salah)\)\s*$/i, '').trim();
        }
        bsStatements.push({
          id: `bs_${idx}`,
          textHtml: bodyText,
          correct,
        });
      } else {
        matchingStatements.push({
          id: `ms_${idx}`,
          textHtml: bodyText,
          correctOptionId: 'M1',
        });
      }
      continue;
    }

    if (!inOptionsSection) {
      promptParts.push(cleanedHtml);
    }
  }

  // Normalize structure to exact TKA rules
  if (detectedType === 'PG' || detectedType === 'PGK') {
    const letters = ['A', 'B', 'C', 'D', 'E'];
    while (options.length < 5) {
      const nextL = letters[options.length];
      options.push({ id: nextL, textHtml: `Opsi ${nextL}` });
    }
    if (detectedType === 'PG' && correctKeys.length === 0) correctKeys = ['A'];
    if (detectedType === 'PGK' && correctKeys.length === 0) correctKeys = ['A', 'B', 'C'];
  }

  if (detectedType === 'BS') {
    while (bsStatements.length < 3) {
      bsStatements.push({
        id: `bs_${bsStatements.length + 1}`,
        textHtml: `Pernyataan ${bsStatements.length + 1}`,
        correct: true,
      });
    }
  }

  if (detectedType === 'MENJODOHKAN') {
    while (matchingStatements.length < 3) {
      matchingStatements.push({
        id: `ms_${matchingStatements.length + 1}`,
        textHtml: `Pernyataan ${matchingStatements.length + 1}`,
        correctOptionId: 'M1',
      });
    }
    while (options.length < 5) {
      options.push({
        id: `M${options.length + 1}`,
        textHtml: `Pilihan ${options.length + 1}`,
      });
    }
  }

  const promptHtml = promptParts.join('\n').trim();
  if (!stripTags(promptHtml) && !promptHtml.includes('<img') && !promptHtml.includes('<table')) {
    return null;
  }

  return {
    subject,
    className,
    type: detectedType,
    promptHtml,
    chartConfig: null,
    options: options.slice(0, 5),
    correctKeys,
    bsStatements: bsStatements.slice(0, 3),
    matchingStatements: matchingStatements.slice(0, 3),
    shortAnswerKey,
    essayKeywords,
    durationSeconds: DEFAULT_QUESTION_DURATION[detectedType],
    source: 'word',
  };
}

export async function parseWordDocumentToQuestions(
  file: File,
  subject: string,
  className: string
): Promise<{ questions: ImportedQuestionDraft[]; rawHtmlPreview: string }> {
  const rawBuffer = await file.arrayBuffer();
  const { modifiedBuffer, alignments } = await preprocessDocxWithMathAndAlignments(rawBuffer);

  const result = await mammoth.convertToHtml(
    { arrayBuffer: modifiedBuffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const b64 = await image.read('base64');
        return {
          src: `data:${image.contentType};base64,${b64}`,
        };
      }),
    }
  );

  const alignedHtml = applyParagraphAlignmentsToHtml(result.value, alignments);
  const doc = new DOMParser().parseFromString(`<div>${alignedHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return { questions: [], rawHtmlPreview: alignedHtml };

  const blocks: Element[][] = [];
  let currentBlock: Element[] = [];

  for (const child of Array.from(root.children)) {
    const text = (child.textContent || '').trim();
    const startsNewQuestion =
      /^(?:Soal\s*)?\d+\s*[\.\):]\s+/i.test(text) ||
      /^\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/i.test(text);

    if (startsNewQuestion && currentBlock.length > 0) {
      blocks.push(currentBlock);
      currentBlock = [child];
    } else {
      currentBlock.push(child);
    }
  }
  if (currentBlock.length > 0) {
    blocks.push(currentBlock);
  }

  const parsed = blocks
    .map((b) => parseSingleQuestionBlock(b, subject, className))
    .filter((q): q is ImportedQuestionDraft => q !== null);

  return {
    questions: parsed,
    rawHtmlPreview: alignedHtml,
  };
}

export function downloadWordTemplateDoc() {
  const htmlContent = `
  <html xmlns:o="urn:schemas-microsoft-com:office:office"
        xmlns:w="urn:schemas-microsoft-com:office:word"
        xmlns="http://www.w3.org/TR/REC-html40">
  <head><meta charset="utf-8"><title>Template Soal TKA SMAN 1 Batudaa Pantai</title></head>
  <body style="font-family: Calibri, sans-serif; font-size: 11pt;">
    <p><b>FORMAT TEMPLATE IMPOR SOAL OTOMATIS TKA — SMAN 1 BATUDAA PANTAI</b></p>
    <p>Simpan dokumen ini sebagai <b>.docx</b> di Microsoft Word setelah mengedit soal, gambar, grafik, tabel, atau rumus matematika.</p>
    <hr/>
    <p style="text-align: justify;">1. [PG] Perhatikan fungsi permintaan $Q_d = 80 - 2P$. Jika harga barang naik dari Rp15 menjadi Rp20, maka jumlah barang yang diminta adalah...</p>
    <p>A. 30 unit</p>
    <p>B. 40 unit</p>
    <p>C. 50 unit</p>
    <p>D. 60 unit</p>
    <p>E. 70 unit</p>
    <p>Kunci: B</p>

    <p style="text-align: justify;">2. [PGK] Pilih 3 instrumen kebijakan fiskal yang dilakukan pemerintah untuk mengatasi resesi ekonomi!</p>
    <p>A. Menurunkan tarif pajak penghasilan</p>
    <p>B. Meningkatkan belanja infrastruktur negara</p>
    <p>C. Memberikan subsidi UMKM dan bantuan langsung</p>
    <p>D. Menaikkan suku bunga acuan bank sentral</p>
    <p>E. Menjual surat berharga negara di pasar uang</p>
    <p>Kunci: A, B, C</p>

    <p style="text-align: justify;">3. [BS] Cermati data neraca perdagangan berikut ini dan tentukan Benar atau Salah:</p>
    <table border="1" cellspacing="0" cellpadding="4">
      <tr><th>Pernyataan</th><th>Status</th></tr>
      <tr><td>Ekspor lebih besar daripada impor menghasilkan surplus perdagangan.</td><td>Benar</td></tr>
      <tr><td>Devaluasi mata uang domestik cenderung menurunkan daya saing ekspor.</td><td>Salah</td></tr>
      <tr><td>Kurs jual selalu lebih tinggi daripada kurs beli di bank devisa.</td><td>Benar</td></tr>
    </table>

    <p style="text-align: justify;">4. [MENJODOHKAN] Jodohkan jenis pasar berikut dengan ciri utamanya!</p>
    <p>P1. Pasar Persaingan Sempurna</p>
    <p>P2. Pasar Monopoli</p>
    <p>P3. Pasar Oligopoli</p>
    <p>A. Penjual banyak dan produk homogen</p>
    <p>B. Hanya terdapat satu penjual tunggal tanpa substitusi dekat</p>
    <p>C. Dikuasai beberapa perusahaan besar dengan saling ketergantungan</p>
    <p>D. Terjadi tawar-menawar langsung antar koperasi</p>
    <p>E. Seluruh barang ditetapkan oleh serikat pekerja</p>
    <p>Kunci: 1-A, 2-B, 3-C</p>

    <p style="text-align: justify;">5. [ISIAN] Hitunglah nilai $\\Delta Q$ jika kuantitas meningkat dari 120 menjadi 165 unit!</p>
    <p>Kunci: 45|45 unit</p>

    <p style="text-align: justify;">6. [URAIAN] Jelaskan pengaruh kenaikan inflasi terhadap daya beli masyarakat berpenghasilan tetap!</p>
    <p>Kunci: daya beli,menurun,harga naik,pendapatan tetap</p>
  </body>
  </html>`;

  const blob = new Blob(['\ufeff', htmlContent], { type: 'application/msword' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Template_Soal_TKA_SMAN1_Batudaa_Pantai.doc';
  a.click();
  URL.revokeObjectURL(url);
}
