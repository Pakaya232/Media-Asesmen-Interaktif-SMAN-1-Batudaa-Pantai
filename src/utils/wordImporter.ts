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

  // Remove rigid Word table/column widths & attributes so tables remain cleanly responsive
  for (const col of Array.from(root.querySelectorAll('colgroup, col'))) {
    col.remove();
  }
  for (const tblEl of Array.from(root.querySelectorAll('table, tr, td, th'))) {
    tblEl.removeAttribute('width');
    tblEl.removeAttribute('height');
    tblEl.removeAttribute('nowrap');
    tblEl.removeAttribute('style');
  }

  return root.innerHTML;
}

function stripTags(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

function extractReferencedQuestionNumbers(text: string): number[] | null {
  const norm = text.replace(/\s+/g, ' ').trim();
  const match = norm.match(
    /(?:(?:untuk\s+(?:menjawab\s+)?)?(?:soal|pertanyaan)\s*(?:nomor|no\.?)?\s*|nomor\s+|no\.?\s+)([0-9]+(?:\s*(?:,|dan|&|-|–|—|s\.?d\.?|s\/d)\s*[0-9]+)*)/i
  );
  if (!match) return null;

  const expr = match[1];
  const nums = new Set<number>();
  const parts = expr.split(/\s*(?:,|dan|&)\s*/i);
  for (const part of parts) {
    const range = part.match(/(\d+)\s*(?:-|–|—|s\.?d\.?|s\/d)\s*(\d+)/i);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start > 0 && end >= start && end - start <= 100) {
        for (let n = start; n <= end; n++) nums.add(n);
      }
    } else {
      const single = part.match(/\b(\d+)\b/);
      if (single) {
        const n = Number(single[1]);
        if (n > 0 && n <= 200) nums.add(n);
      }
    }
  }
  return nums.size > 0 ? Array.from(nums) : null;
}

function isStimulusHeaderText(text: string): boolean {
  const norm = text.trim();
  if (!norm) return false;
  if (/^(?:WACANA|STIMULUS|TEKS\s+(?:BACAAN|WACANA|INFORMASI)?|INFOGRAFIS|KASUS|CERITA|ARTIKEL|KUTIPAN|ILUSTRASI|GAMBAR|TABEL|GRAFIK)\b/i.test(norm)) {
    return true;
  }
  if (
    /(?:bacalah|cermatilah|perhatikan(?:lah)?|simak(?:lah)?|amati(?:lah)?)\s+(?:wacana|teks|stimulus|kutipan|paragraf|artikel|berita|dialog|percakapan|tabel|grafik|gambar|ilustrasi|data|kasus|kisah|ayat|hadis)/i.test(
      norm
    ) &&
    /(?:untuk\s+(?:menjawab\s+)?soal|soal\s+nomor|nomor\s+\d+|berikut\s*!|berikut\s*:)/i.test(norm)
  ) {
    return true;
  }
  return false;
}

function isQuestionMetaSkipLine(text: string): boolean {
  return /^(?:Pembahasan|Penjelasan|Indikator|Materi|Tingkat\s*Kesukaran|Level\s*Kognitif|Kompetensi\s*Dasar|Skor|Bobot)\s*[:=]/i.test(
    text.trim()
  );
}

function isTemplateBannerLine(text: string): boolean {
  return /^(?:FORMAT TEMPLATE IMPOR SOAL|Simpan dokumen ini sebagai \.docx)/i.test(text.trim());
}

function startsNewQuestionElement(el: Element): { matches: boolean; qNum: number | null } {
  const text = (el.textContent || '').trim();
  const numMatch = text.match(/^(?:Soal\s*)?(?:No\.?\s*)?(\d+)\s*[\.\):]\s+/i);
  if (numMatch) {
    return { matches: true, qNum: Number(numMatch[1]) };
  }
  if (/^\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/i.test(text)) {
    return { matches: true, qNum: null };
  }
  return { matches: false, qNum: null };
}

function parseSingleQuestionBlock(
  blockElements: Element[],
  subject: string,
  className: string
): ImportedQuestionDraft | null {
  if (blockElements.length === 0) return null;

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
  let sawFirstQuestionHeading = false;

  for (const el of blockElements) {
    const tag = el.tagName.toLowerCase();
    const rawHtml = el.outerHTML;
    const text = (el.textContent || '').trim();

    if (!text && !el.querySelector('img, table')) continue;
    if (isQuestionMetaSkipLine(text)) continue;

    let cleanedHtml = rawHtml.replace(/\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/gi, '');
    if (!sawFirstQuestionHeading && /^(?:Soal\s*)?(?:No\.?\s*)?\d+\s*[\.\):]\s*/i.test(text)) {
      cleanedHtml = cleanedHtml.replace(/(<p[^>]*>)\s*(?:Soal\s*)?(?:No\.?\s*)?\d+\s*[\.\):]\s*/i, '$1');
      sawFirstQuestionHeading = true;
    }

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
            const mapNum: Record<string, string> = {
              A: 'M1',
              B: 'M2',
              C: 'M3',
              D: 'M4',
              E: 'M5',
              '1': 'M1',
              '2': 'M2',
              '3': 'M3',
              '4': 'M4',
              '5': 'M5',
            };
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

    if (tag === 'table' || el.querySelector('table') || (!text && el.querySelector('img'))) {
      if (detectedType === 'BS' && tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr'));
        const firstRowText = (rows[0]?.textContent || '').toUpperCase();
        const looksLikeBsTable =
          firstRowText.includes('PERNYATAAN') ||
          firstRowText.includes('BENAR') ||
          firstRowText.includes('SALAH') ||
          firstRowText.includes('STATUS');
        if (looksLikeBsTable && rows.length >= 3 && rows.length <= 6) {
          rows.slice(1).forEach((tr, idx) => {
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

    const stmtMatch = text.match(/^(?:P|S|Pernyataan)\s*(\d+)\s*[\.\):]\s*(.+)$/i);
    if (stmtMatch && (detectedType === 'BS' || detectedType === 'MENJODOHKAN')) {
      inOptionsSection = true;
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

function buildStimulusHtmlFromElements(elements: Element[]): string {
  const inner = elements.map((el) => el.outerHTML).join('\n').trim();
  if (!inner) return '';
  return `<div class="tka-stimulus-box" style="background:#f8fafc;border-left:4px solid #0284c7;padding:12px 14px;border-radius:8px;margin-bottom:12px;">\n${inner}\n</div>`;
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

  // Flatten top-level children; unwrap <ol> only if its <li> items look like numbered questions
  const flattenedChildren: Element[] = [];
  for (const child of Array.from(root.children)) {
    if (child.tagName.toLowerCase() === 'ol') {
      const items = Array.from(child.children).filter((li) => li.tagName.toLowerCase() === 'li');
      const olText = items.map((li) => li.textContent || '').join('\n');
      const looksLikeQuestionList =
        items.length > 0 &&
        (/\[(PGK|PG|BS|MENJODOHKAN|ISIAN|URAIAN)\]/i.test(olText) ||
          items.some((li) => /\n\s*[A-E]\s*[\.\)]/m.test(li.textContent || '')));
      if (looksLikeQuestionList) {
        items.forEach((li, liIdx) => {
          const p = doc.createElement('p');
          p.style.textAlign = 'justify';
          p.innerHTML = `${liIdx + 1}. ${li.innerHTML}`;
          flattenedChildren.push(p);
        });
        continue;
      }
    }
    flattenedChildren.push(child);
  }

  interface QuestionBlockRecord {
    qNum: number | null;
    elements: Element[];
  }
  interface StimulusRecord {
    html: string;
    targetNumbers: number[] | null;
    nextBlockIndex: number;
  }

  const questionBlocks: QuestionBlockRecord[] = [];
  const stimulusRecords: StimulusRecord[] = [];

  let currentBlock: QuestionBlockRecord | null = null;
  let currentSawOptionsOrKunci = false;
  let currentClosed = false;
  let pendingStimulusEls: Element[] = [];
  let pendingStimulusRefs: number[] | null = null;

  const flushPendingStimulus = (nextBlockIndex: number) => {
    const meaningful = pendingStimulusEls.filter((el) => {
      const txt = (el.textContent || '').trim();
      if (!txt && !el.querySelector('img, table')) return false;
      if (isTemplateBannerLine(txt)) return false;
      if (el.tagName.toLowerCase() === 'hr') return false;
      return true;
    });
    if (meaningful.length > 0) {
      const html = buildStimulusHtmlFromElements(meaningful);
      if (html) {
        stimulusRecords.push({
          html,
          targetNumbers: pendingStimulusRefs,
          nextBlockIndex,
        });
      }
    }
    pendingStimulusEls = [];
    pendingStimulusRefs = null;
  };

  for (const child of flattenedChildren) {
    const tag = child.tagName.toLowerCase();
    const text = (child.textContent || '').trim();

    if (tag === 'hr') {
      if (currentBlock && currentSawOptionsOrKunci) {
        currentClosed = true;
      }
      continue;
    }

    if (!text && !child.querySelector('img, table')) continue;

    const qStart = startsNewQuestionElement(child);
    if (qStart.matches) {
      if (currentBlock) {
        questionBlocks.push(currentBlock);
      }
      if (pendingStimulusEls.length > 0) {
        flushPendingStimulus(questionBlocks.length);
      }
      currentBlock = { qNum: qStart.qNum, elements: [child] };
      currentSawOptionsOrKunci = false;
      currentClosed = false;
      continue;
    }

    if (!currentBlock || currentClosed) {
      if (isQuestionMetaSkipLine(text) || isTemplateBannerLine(text)) continue;
      pendingStimulusEls.push(child);
      if (isStimulusHeaderText(text) || /nomor\s+\d+/i.test(text)) {
        const refs = extractReferencedQuestionNumbers(text);
        if (refs && refs.length > 0) {
          pendingStimulusRefs = refs;
        }
      }
      continue;
    }

    // Inside an active question block
    if (currentSawOptionsOrKunci && isStimulusHeaderText(text)) {
      // Stimulus for the NEXT question(s) started immediately after options without a Kunci line!
      questionBlocks.push(currentBlock);
      currentBlock = null;
      currentSawOptionsOrKunci = false;
      currentClosed = false;

      pendingStimulusEls.push(child);
      const refs = extractReferencedQuestionNumbers(text);
      if (refs && refs.length > 0) {
        pendingStimulusRefs = refs;
      }
      continue;
    }

    currentBlock.elements.push(child);

    if (
      /^[A-E]\s*[\.\)]\s*.+/i.test(text) ||
      /^(?:P|S|Pernyataan)\s*\d+\s*[\.\):]\s*.+/i.test(text)
    ) {
      currentSawOptionsOrKunci = true;
    } else if (/^(?:Kunci(?:\s*Jawaban)?|Jawaban)\s*[:=]\s*/i.test(text)) {
      currentSawOptionsOrKunci = true;
      currentClosed = true;
    } else if (tag === 'table') {
      const firstRowText = (child.querySelector('tr')?.textContent || '').toUpperCase();
      if (
        firstRowText.includes('PERNYATAAN') ||
        firstRowText.includes('BENAR') ||
        firstRowText.includes('STATUS')
      ) {
        currentSawOptionsOrKunci = true;
      }
    }
  }

  if (currentBlock) {
    questionBlocks.push(currentBlock);
  }

  const parsedEntries = questionBlocks.map((blk, idx) => ({
    qNum: blk.qNum ?? idx + 1,
    blockIndex: idx,
    draft: parseSingleQuestionBlock(blk.elements, subject, className),
  }));

  // Attach captured stimuli (both shared number-referenced and preceding single stimuli)
  for (const stim of stimulusRecords) {
    if (stim.targetNumbers && stim.targetNumbers.length > 0) {
      const targetSet = new Set(stim.targetNumbers);
      let matchedAny = false;
      for (const entry of parsedEntries) {
        if (entry.draft && (targetSet.has(entry.qNum) || targetSet.has(entry.blockIndex + 1))) {
          entry.draft.promptHtml = `${stim.html}\n${entry.draft.promptHtml}`;
          matchedAny = true;
        }
      }
      if (!matchedAny) {
        const fallback = parsedEntries[stim.nextBlockIndex];
        if (fallback?.draft) {
          fallback.draft.promptHtml = `${stim.html}\n${fallback.draft.promptHtml}`;
        }
      }
    } else {
      const target = parsedEntries[stim.nextBlockIndex];
      if (target?.draft) {
        target.draft.promptHtml = `${stim.html}\n${target.draft.promptHtml}`;
      }
    }
  }

  const parsed = parsedEntries
    .map((e) => e.draft)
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
  <head><meta charset="utf-8"><title>Template Soal Asesmen SMAN 1 Batudaa Pantai</title></head>
  <body style="font-family: Calibri, sans-serif; font-size: 11pt;">
    <p><b>FORMAT TEMPLATE IMPOR SOAL OTOMATIS ASESMEN SUMATIF — SMAN 1 BATUDAA PANTAI</b></p>
    <p>Simpan dokumen ini sebagai .docx di Microsoft Word setelah mengedit stimulus, soal, gambar, grafik, tabel, atau rumus matematika.</p>
    <hr/>
    <p><b>WACANA 1 — Bacalah teks berikut untuk menjawab soal nomor 1 dan 2!</b></p>
    <p style="text-align: justify;">Pada kuartal ketiga tahun berjalan, harga komoditas cabai rawit di wilayah Gorontalo berfluktuasi akibat perubahan musim. Diketahui fungsi permintaan pasar memenuhi $Q_d = 80 - 2P$.</p>

    <p style="text-align: justify;">1. [PG] Jika harga barang naik dari Rp15 menjadi Rp20, maka jumlah barang yang diminta berdasarkan Wacana 1 adalah...</p>
    <p>A. 30 unit</p>
    <p>B. 40 unit</p>
    <p>C. 50 unit</p>
    <p>D. 60 unit</p>
    <p>E. 70 unit</p>
    <p>Kunci: B</p>

    <p style="text-align: justify;">2. [PGK] Pilih 3 instrumen kebijakan fiskal yang dilakukan pemerintah untuk mengatasi gejolak harga dan resesi ekonomi!</p>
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
  a.download = 'Template_Soal_Asesmen_SMAN1_Batudaa_Pantai.doc';
  a.click();
  URL.revokeObjectURL(url);
}
