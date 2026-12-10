import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  BarChart3,
  Bold,
  Check,
  ImagePlus,
  Italic,
  List,
  Plus,
  Sigma,
  Table2,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import type {
  BSStatement,
  MatchingStatement,
  Question,
  QuestionChartConfig,
  QuestionOption,
  QuestionType,
} from '../types';
import {
  DEFAULT_CLASSES,
  DEFAULT_QUESTION_DURATION,
  DEFAULT_SUBJECTS,
  QUESTION_TYPE_LABELS,
} from '../types';
import { RichQuestionRenderer } from './RichQuestionRenderer';

interface QuestionEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (payload: Partial<Question>) => Promise<void>;
  initialQuestion?: Question | null;
  allowedSubjects: string[];
  allowedClasses: string[];
  teacherId?: string;
}

const MATH_SNIPPETS = [
  { label: 'Pecahan', tex: '$\\frac{a}{b}$' },
  { label: 'Delta', tex: '$\\Delta Q / \\Delta P$' },
  { label: 'Elastisitas', tex: '$E_d = \\frac{\\Delta Q}{\\Delta P} \\times \\frac{P_1}{Q_1}$' },
  { label: 'Pangkat', tex: '$x^{2}$' },
  { label: 'Akar', tex: '$\\sqrt{x}$' },
  { label: 'Sigma', tex: '$\\sum_{i=1}^{n} x_i$' },
  { label: 'Pertidaksamaan', tex: '$\\le \\ge \\neq$' },
];

export function QuestionEditorModal({
  isOpen,
  onClose,
  onSave,
  initialQuestion,
  allowedSubjects,
  allowedClasses,
  teacherId,
}: QuestionEditorModalProps) {
  const subjectChoices = allowedSubjects.length > 0 ? allowedSubjects : DEFAULT_SUBJECTS;
  const classChoices = allowedClasses.length > 0 ? allowedClasses : DEFAULT_CLASSES;

  const [subject, setSubject] = useState(initialQuestion?.subject || subjectChoices[0]);
  const [targetClasses, setTargetClasses] = useState<string[]>(() => {
    const init =
      initialQuestion?.targetClasses && initialQuestion.targetClasses.length > 0
        ? initialQuestion.targetClasses
        : initialQuestion?.className
          ? [initialQuestion.className]
          : [];
    return init.length > 0 ? init : [classChoices[0]];
  });
  const [type, setType] = useState<QuestionType>(initialQuestion?.type || 'PG');
  const [promptHtml, setPromptHtml] = useState(
    initialQuestion?.promptHtml || '<p style="text-align: justify;">Tuliskan stimulus dan pertanyaan soal di sini...</p>'
  );
  const [durationSeconds, setDurationSeconds] = useState<number>(
    initialQuestion?.durationSeconds || DEFAULT_QUESTION_DURATION[initialQuestion?.type || 'PG']
  );

  const [options, setOptions] = useState<QuestionOption[]>(
    initialQuestion?.options?.length
      ? initialQuestion.options
      : [
          { id: 'A', textHtml: '' },
          { id: 'B', textHtml: '' },
          { id: 'C', textHtml: '' },
          { id: 'D', textHtml: '' },
          { id: 'E', textHtml: '' },
        ]
  );
  const [correctKeys, setCorrectKeys] = useState<string[]>(initialQuestion?.correctKeys || ['A']);
  const [bsStatements, setBsStatements] = useState<BSStatement[]>(
    initialQuestion?.bsStatements?.length === 3
      ? initialQuestion.bsStatements
      : [
          { id: 'bs1', textHtml: '', correct: true },
          { id: 'bs2', textHtml: '', correct: false },
          { id: 'bs3', textHtml: '', correct: true },
        ]
  );
  const [matchingStatements, setMatchingStatements] = useState<MatchingStatement[]>(
    initialQuestion?.matchingStatements?.length === 3
      ? initialQuestion.matchingStatements
      : [
          { id: 'ms1', textHtml: '', correctOptionId: 'M1' },
          { id: 'ms2', textHtml: '', correctOptionId: 'M2' },
          { id: 'ms3', textHtml: '', correctOptionId: 'M3' },
        ]
  );
  const [shortAnswerKey, setShortAnswerKey] = useState(initialQuestion?.shortAnswerKey || '');
  const [essayKeywords, setEssayKeywords] = useState(initialQuestion?.essayKeywords || '');

  const [useChart, setUseChart] = useState(Boolean(initialQuestion?.chartConfig));
  const [chartConfig, setChartConfig] = useState<QuestionChartConfig>(
    initialQuestion?.chartConfig || {
      type: 'supply_demand',
      title: 'Grafik Permintaan & Penawaran',
      xLabel: 'Kuantitas (Q)',
      yLabel: 'Harga (P)',
      seriesLabel1: 'Permintaan (Qd)',
      seriesLabel2: 'Penawaran (Qs)',
      points: [
        { label: 'P1', value: 80, value2: 30 },
        { label: 'P2', value: 60, value2: 60 },
        { label: 'P3', value: 40, value2: 90 },
      ],
    }
  );

  const [showTableModal, setShowTableModal] = useState(false);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);
  const [showMathDrawer, setShowMathDrawer] = useState(false);
  const [customLatex, setCustomLatex] = useState('\\frac{\\Delta Q}{\\Delta P}');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen && editorRef.current) {
      editorRef.current.innerHTML = promptHtml;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleTypeChange = (nextType: QuestionType) => {
    setType(nextType);
    if (!initialQuestion) {
      setDurationSeconds(DEFAULT_QUESTION_DURATION[nextType]);
    }
    if (nextType === 'PG') {
      if (options.length !== 5) {
        setOptions(['A', 'B', 'C', 'D', 'E'].map((id, i) => ({ id, textHtml: options[i]?.textHtml || '' })));
      }
      setCorrectKeys([correctKeys[0] || 'A']);
    } else if (nextType === 'PGK') {
      if (options.length !== 5) {
        setOptions(['A', 'B', 'C', 'D', 'E'].map((id, i) => ({ id, textHtml: options[i]?.textHtml || '' })));
      }
      if (correctKeys.length !== 3) setCorrectKeys(['A', 'B', 'C']);
    } else if (nextType === 'MENJODOHKAN') {
      setOptions(
        ['M1', 'M2', 'M3', 'M4', 'M5'].map((id, i) => ({
          id,
          textHtml: options[i]?.textHtml || '',
        }))
      );
    }
  };

  const execFormat = (cmd: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
    if (editorRef.current) setPromptHtml(editorRef.current.innerHTML);
  };

  const insertHtmlAtCursor = (htmlSnippet: string) => {
    editorRef.current?.focus();
    document.execCommand('insertHTML', false, htmlSnippet);
    if (editorRef.current) setPromptHtml(editorRef.current.innerHTML);
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        insertHtmlAtCursor(`<p style="text-align: center;"><img src="${reader.result}" alt="Gambar Soal" /></p>`);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleInsertTable = () => {
    let html = '<table><thead><tr>';
    for (let c = 0; c < tableCols; c++) {
      html += `<th>Kolom ${c + 1}</th>`;
    }
    html += '</tr></thead><tbody>';
    for (let r = 0; r < tableRows; r++) {
      html += '<tr>';
      for (let c = 0; c < tableCols; c++) {
        html += '<td>Isi data</td>';
      }
      html += '</tr>';
    }
    html += '</tbody></table><p style="text-align: justify;"></p>';
    insertHtmlAtCursor(html);
    setShowTableModal(false);
  };

  const togglePGKKey = (key: string) => {
    if (correctKeys.includes(key)) {
      setCorrectKeys(correctKeys.filter((k) => k !== key));
    } else {
      if (correctKeys.length >= 3) {
        setError('Pilihan Ganda Kompleks harus memilih tepat 3 jawaban benar.');
        return;
      }
      setError('');
      setCorrectKeys([...correctKeys, key]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const currentHtml = editorRef.current ? editorRef.current.innerHTML : promptHtml;

    if (!currentHtml.replace(/<[^>]+>/g, '').trim() && !currentHtml.includes('<img')) {
      setError('Teks atau gambar soal wajib diisi.');
      return;
    }

    if (type === 'PG' && (options.some((o) => !o.textHtml.trim()) || correctKeys.length !== 1)) {
      setError('Pilihan Ganda wajib mengisi 5 opsi (A-E) dan 1 jawaban benar.');
      return;
    }

    if (type === 'PGK' && (options.some((o) => !o.textHtml.trim()) || correctKeys.length !== 3)) {
      setError('Pilihan Ganda Kompleks wajib mengisi 5 opsi (A-E) dan tepat 3 jawaban benar.');
      return;
    }

    if (type === 'BS' && bsStatements.some((s) => !s.textHtml.trim())) {
      setError('Benar - Salah wajib mengisi 3 pernyataan.');
      return;
    }

    if (
      type === 'MENJODOHKAN' &&
      (matchingStatements.some((s) => !s.textHtml.trim()) || options.some((o) => !o.textHtml.trim()))
    ) {
      setError('Menjodohkan wajib mengisi 3 pernyataan dan 5 opsi jawaban.');
      return;
    }

    if (type === 'ISIAN' && !shortAnswerKey.trim()) {
      setError('Isian Singkat wajib mengisi kunci jawaban.');
      return;
    }

    if (targetClasses.length === 0) {
      setError('Pilih minimal satu kelas yang akan diberikan soal.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        ...(initialQuestion ? { id: initialQuestion.id } : {}),
        ...(teacherId ? { teacherId } : {}),
        subject,
        className: targetClasses[0],
        targetClasses,
        type,
        promptHtml: currentHtml,
        chartConfig: useChart ? chartConfig : null,
        options: type === 'PG' || type === 'PGK' || type === 'MENJODOHKAN' ? options : [],
        correctKeys: type === 'PG' || type === 'PGK' ? correctKeys : [],
        bsStatements: type === 'BS' ? bsStatements : [],
        matchingStatements: type === 'MENJODOHKAN' ? matchingStatements : [],
        shortAnswerKey: type === 'ISIAN' ? shortAnswerKey : '',
        essayKeywords: type === 'URAIAN' ? essayKeywords : '',
        durationSeconds,
        source: initialQuestion?.source || 'manual',
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan soal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div>
            <h3 className="font-display text-lg font-bold text-slate-900">
              {initialQuestion ? 'Edit Soal TKA' : 'Tambah Soal TKA Manual'}
            </h3>
            <p className="text-xs text-slate-500">
              Tampilan pratinjau di kanan identik dengan yang akan dikerjakan oleh siswa.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6">
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          {/* Metadata Row */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Mata Pelajaran</label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {subjectChoices.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Kelas Diberikan (Pilih 1 atau lebih)
              </label>
              <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 min-h-[38px]">
                {Array.from(new Set([...classChoices, ...targetClasses])).map((c) => {
                  const selected = targetClasses.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        setTargetClasses((prev) =>
                          selected
                            ? prev.length > 1
                              ? prev.filter((item) => item !== c)
                              : prev
                            : [...prev, c]
                        );
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {selected && <Check className="h-3 w-3" />}
                      {c}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Bentuk Soal TKA</label>
              <select
                value={type}
                onChange={(e) => handleTypeChange(e.target.value as QuestionType)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((qt) => (
                  <option key={qt} value={qt}>
                    {QUESTION_TYPE_LABELS[qt]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Pengaturan Waktu Tes</label>
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] leading-snug text-sky-900">
                Timer berlaku <strong>per tes (keseluruhan soal)</strong> dan diatur pada menu{' '}
                <strong>Token Mapel</strong>.
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left: Rich Editor & Answer Configuration */}
            <div className="lg:col-span-7 space-y-5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Stimulus & Pertanyaan Soal (Teks Rapi Kiri-Kanan, Gambar, Grafik, Tabel, Rumus)
                </label>

                {/* Formatting Toolbar */}
                <div className="flex flex-wrap items-center gap-1 rounded-t-lg border border-slate-300 bg-slate-50 px-2 py-1.5">
                  <button type="button" onClick={() => execFormat('bold')} title="Tebal" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <Bold className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('italic')} title="Miring" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <Italic className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('underline')} title="Garis Bawah" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <Underline className="h-4 w-4" />
                  </button>
                  <span className="h-4 w-px bg-slate-300 mx-1" />
                  <button type="button" onClick={() => execFormat('justifyLeft')} title="Rata Kiri" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <AlignLeft className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('justifyCenter')} title="Rata Tengah" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <AlignCenter className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('justifyRight')} title="Rata Kanan" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <AlignRight className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('justifyFull')} title="Rata Kiri-Kanan (Justify)" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <AlignJustify className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => execFormat('insertUnorderedList')} title="Daftar Poin" className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                    <List className="h-4 w-4" />
                  </button>
                  <span className="h-4 w-px bg-slate-300 mx-1" />
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-slate-200 text-slate-700"
                  >
                    <ImagePlus className="h-3.5 w-3.5" /> Gambar
                  </button>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTableModal((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-slate-200 text-slate-700"
                  >
                    <Table2 className="h-3.5 w-3.5" /> Tabel
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMathDrawer((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-slate-200 text-slate-700"
                  >
                    <Sigma className="h-3.5 w-3.5" /> Rumus
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseChart((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded ${
                      useChart ? 'bg-sky-100 text-sky-800' : 'hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    <BarChart3 className="h-3.5 w-3.5" /> Grafik
                  </button>
                </div>

                {showTableModal && (
                  <div className="border-x border-slate-300 bg-slate-50 px-3 py-2 flex flex-wrap items-center gap-3 text-xs">
                    <span>Baris:</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={tableRows}
                      onChange={(e) => setTableRows(Number(e.target.value) || 2)}
                      className="w-16 rounded border border-slate-300 px-2 py-1"
                    />
                    <span>Kolom:</span>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={tableCols}
                      onChange={(e) => setTableCols(Number(e.target.value) || 2)}
                      className="w-16 rounded border border-slate-300 px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={handleInsertTable}
                      className="px-3 py-1 rounded bg-slate-900 text-white font-medium"
                    >
                      Sisipkan Tabel
                    </button>
                  </div>
                )}

                {showMathDrawer && (
                  <div className="border-x border-slate-300 bg-slate-50 p-3 space-y-2 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                      {MATH_SNIPPETS.map((m) => (
                        <button
                          key={m.label}
                          type="button"
                          onClick={() => insertHtmlAtCursor(` ${m.tex} `)}
                          className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 font-medium text-slate-700"
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={customLatex}
                        onChange={(e) => setCustomLatex(e.target.value)}
                        placeholder="Masukkan LaTeX, cth: \frac{a}{b}"
                        className="flex-1 rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => insertHtmlAtCursor(` $${customLatex}$ `)}
                        className="px-3 py-1.5 rounded bg-sky-700 text-white font-medium"
                      >
                        Sisipkan Rumus
                      </button>
                    </div>
                  </div>
                )}

                <div
                  ref={editorRef}
                  contentEditable
                  suppressContentEditableWarning
                  onInput={() => {
                    if (editorRef.current) setPromptHtml(editorRef.current.innerHTML);
                  }}
                  className="min-h-[170px] rounded-b-lg border border-t-0 border-slate-300 p-4 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 tka-rich-content bg-white"
                />
              </div>

              {/* Optional Chart Builder */}
              {useChart && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-800">Pembuat Grafik / Kurva Interaktif</h4>
                    <button
                      type="button"
                      onClick={() => setUseChart(false)}
                      className="text-xs text-red-600 hover:underline"
                    >
                      Hapus Grafik
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={chartConfig.type}
                      onChange={(e) =>
                        setChartConfig({ ...chartConfig, type: e.target.value as QuestionChartConfig['type'] })
                      }
                      className="rounded border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                    >
                      <option value="supply_demand">Kurva Ganda (Ekonomi)</option>
                      <option value="line">Grafik Garis</option>
                      <option value="bar">Diagram Batang</option>
                    </select>
                    <input
                      type="text"
                      value={chartConfig.title}
                      onChange={(e) => setChartConfig({ ...chartConfig, title: e.target.value })}
                      placeholder="Judul Grafik"
                      className="sm:col-span-2 rounded border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                    />
                    <input
                      type="text"
                      value={chartConfig.xLabel}
                      onChange={(e) => setChartConfig({ ...chartConfig, xLabel: e.target.value })}
                      placeholder="Label Sumbu X"
                      className="rounded border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                    />
                    <input
                      type="text"
                      value={chartConfig.seriesLabel1}
                      onChange={(e) => setChartConfig({ ...chartConfig, seriesLabel1: e.target.value })}
                      placeholder="Nama Seri 1"
                      className="rounded border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                    />
                    <input
                      type="text"
                      value={chartConfig.seriesLabel2 || ''}
                      onChange={(e) => setChartConfig({ ...chartConfig, seriesLabel2: e.target.value })}
                      placeholder="Nama Seri 2 (Opsional)"
                      className="rounded border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    {chartConfig.points.map((pt, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          value={pt.label}
                          onChange={(e) => {
                            const next = [...chartConfig.points];
                            next[idx] = { ...pt, label: e.target.value };
                            setChartConfig({ ...chartConfig, points: next });
                          }}
                          placeholder="Label"
                          className="col-span-4 rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                        />
                        <input
                          type="number"
                          value={pt.value}
                          onChange={(e) => {
                            const next = [...chartConfig.points];
                            next[idx] = { ...pt, value: Number(e.target.value) };
                            setChartConfig({ ...chartConfig, points: next });
                          }}
                          placeholder="Nilai 1"
                          className="col-span-3 rounded border border-slate-300 px-2 py-1 text-xs bg-white font-mono"
                        />
                        <input
                          type="number"
                          value={pt.value2 ?? ''}
                          onChange={(e) => {
                            const next = [...chartConfig.points];
                            next[idx] = {
                              ...pt,
                              value2: e.target.value === '' ? undefined : Number(e.target.value),
                            };
                            setChartConfig({ ...chartConfig, points: next });
                          }}
                          placeholder="Nilai 2"
                          className="col-span-3 rounded border border-slate-300 px-2 py-1 text-xs bg-white font-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setChartConfig({
                              ...chartConfig,
                              points: chartConfig.points.filter((_, i) => i !== idx),
                            })
                          }
                          className="col-span-2 text-slate-400 hover:text-red-600 flex justify-center"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        setChartConfig({
                          ...chartConfig,
                          points: [
                            ...chartConfig.points,
                            { label: `P${chartConfig.points.length + 1}`, value: 50, value2: 50 },
                          ],
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline"
                    >
                      <Plus className="h-3.5 w-3.5" /> Tambah Titik Data
                    </button>
                  </div>
                </div>
              )}

              {/* Answer Configurations by TKA Question Type */}
              {(type === 'PG' || type === 'PGK') && (
                <div className="space-y-2.5">
                  <div
                    className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                      type === 'PGK'
                        ? 'border-indigo-200 bg-indigo-50 text-indigo-950'
                        : 'border-sky-200 bg-sky-50 text-sky-950'
                    }`}
                  >
                    <label className="text-xs font-bold">
                      {type === 'PG'
                        ? 'Pilihan Ganda Biasa · Pilih 1 Kunci Benar (Radio)'
                        : 'Pilihan Ganda Kompleks · Centang Tepat 3 Kunci Benar (Kotak Centang)'}
                    </label>
                    <span className="text-xs font-mono font-semibold">
                      Terpilih: {correctKeys.join(', ') || '-'}{type === 'PGK' ? ` (${correctKeys.length}/3)` : ''}
                    </span>
                  </div>
                  {options.map((opt, idx) => {
                    const isChecked = correctKeys.includes(opt.id);
                    return (
                      <div key={opt.id} className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() =>
                            type === 'PG' ? setCorrectKeys([opt.id]) : togglePGKKey(opt.id)
                          }
                          className={`h-9 w-9 rounded-lg border text-xs font-bold shrink-0 flex items-center justify-center transition-colors ${
                            isChecked
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                          title="Klik untuk jadikan kunci jawaban"
                        >
                          {isChecked ? <Check className="h-4 w-4" /> : opt.id}
                        </button>
                        <input
                          type="text"
                          value={opt.textHtml}
                          onChange={(e) => {
                            const next = [...options];
                            next[idx] = { ...opt, textHtml: e.target.value };
                            setOptions(next);
                          }}
                          placeholder={`Isi opsi ${opt.id} (mendukung LaTeX $...$)`}
                          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {type === 'BS' && (
                <div className="space-y-2.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    3 Pernyataan Benar - Salah
                  </label>
                  {bsStatements.map((st, idx) => (
                    <div key={st.id} className="flex items-center gap-2">
                      <span className="text-xs font-mono font-semibold text-slate-500 w-6">P{idx + 1}</span>
                      <input
                        type="text"
                        value={st.textHtml}
                        onChange={(e) => {
                          const next = [...bsStatements];
                          next[idx] = { ...st, textHtml: e.target.value };
                          setBsStatements(next);
                        }}
                        placeholder={`Pernyataan ${idx + 1}`}
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <select
                        value={st.correct ? 'true' : 'false'}
                        onChange={(e) => {
                          const next = [...bsStatements];
                          next[idx] = { ...st, correct: e.target.value === 'true' };
                          setBsStatements(next);
                        }}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold bg-white"
                      >
                        <option value="true">Benar</option>
                        <option value="false">Salah</option>
                      </select>
                    </div>
                  ))}
                </div>
              )}

              {type === 'MENJODOHKAN' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      5 Opsi Jawaban (Sisi Kanan)
                    </label>
                    {options.map((opt, idx) => (
                      <div key={opt.id} className="flex items-center gap-2">
                        <span className="text-xs font-mono font-bold text-slate-600 w-8">{opt.id}</span>
                        <input
                          type="text"
                          value={opt.textHtml}
                          onChange={(e) => {
                            const next = [...options];
                            next[idx] = { ...opt, textHtml: e.target.value };
                            setOptions(next);
                          }}
                          placeholder={`Opsi jawaban ${idx + 1}`}
                          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                    ))}
                  </div>
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      3 Pernyataan (Sisi Kiri) & Pasangan Benar
                    </label>
                    {matchingStatements.map((st, idx) => (
                      <div key={st.id} className="flex items-center gap-2">
                        <span className="text-xs font-mono font-semibold text-slate-500 w-8">P{idx + 1}</span>
                        <input
                          type="text"
                          value={st.textHtml}
                          onChange={(e) => {
                            const next = [...matchingStatements];
                            next[idx] = { ...st, textHtml: e.target.value };
                            setMatchingStatements(next);
                          }}
                          placeholder={`Pernyataan ${idx + 1}`}
                          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={st.correctOptionId}
                          onChange={(e) => {
                            const next = [...matchingStatements];
                            next[idx] = { ...st, correctOptionId: e.target.value };
                            setMatchingStatements(next);
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold bg-white"
                        >
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              Pasangan {o.id}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {type === 'ISIAN' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Kunci Jawaban Isian Singkat (pisahkan variasi dengan tanda |)
                  </label>
                  <input
                    type="text"
                    value={shortAnswerKey}
                    onChange={(e) => setShortAnswerKey(e.target.value)}
                    placeholder="Contoh: 1|1.0|1,0|satu"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              )}

              {type === 'URAIAN' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Kata Kunci Rubrik Penilaian Otomatis (pisahkan dengan koma, dapat dikoreksi manual oleh Guru)
                  </label>
                  <input
                    type="text"
                    value={essayKeywords}
                    onChange={(e) => setEssayKeywords(e.target.value)}
                    placeholder="Contoh: inflasi,daya beli,pendapatan tetap,konsumsi"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              )}
            </div>

            {/* Right: Live TKA Preview (100% synced with Student Portal) */}
            <div className="lg:col-span-5">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 sticky top-0">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-4">
                  <span className="text-xs font-bold text-slate-800">
                    Pratinjau Tampilan Siswa (Model TKA)
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                      type === 'PGK'
                        ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                        : 'bg-sky-50 text-sky-800 border-sky-200'
                    }`}
                  >
                    {QUESTION_TYPE_LABELS[type]}
                  </span>
                </div>

                <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
                  <RichQuestionRenderer
                    html={promptHtml}
                    chartConfig={useChart ? chartConfig : null}
                    className="text-sm"
                  />

                  {type === 'PG' && (
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <p className="text-[11px] font-semibold text-sky-800">
                        PILIHAN GANDA · Pilih 1 jawaban benar
                      </p>
                      {options.map((o) => (
                        <div
                          key={o.id}
                          className="flex items-start gap-2.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700"
                        >
                          <span className="h-5 w-5 rounded-full border border-slate-300 bg-slate-50 font-mono text-[10px] font-bold text-slate-600 flex items-center justify-center shrink-0">
                            {o.id}
                          </span>
                          <RichQuestionRenderer html={o.textHtml || '...'} className="text-xs" />
                        </div>
                      ))}
                    </div>
                  )}

                  {type === 'PGK' && (
                    <div className="space-y-2 pt-2 border-t border-indigo-100">
                      <p className="text-[11px] font-semibold text-indigo-800">
                        PILIHAN GANDA KOMPLEKS · Lebih dari 1 jawaban (tepat 3 jawaban)
                      </p>
                      {options.map((o) => (
                        <div
                          key={o.id}
                          className="flex items-start gap-2.5 rounded-lg border border-indigo-200 bg-indigo-50/30 px-3 py-2 text-xs text-slate-700"
                        >
                          <span className="h-5 w-5 rounded border border-indigo-300 bg-white font-mono text-[10px] font-bold text-indigo-700 flex items-center justify-center shrink-0">
                            {o.id}
                          </span>
                          <RichQuestionRenderer html={o.textHtml || '...'} className="text-xs" />
                        </div>
                      ))}
                    </div>
                  )}

                  {type === 'BS' && (
                    <div className="border border-slate-200 rounded-lg overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50">
                          <tr>
                            <th className="p-2 text-left font-semibold">Pernyataan</th>
                            <th className="p-2 text-center font-semibold">B</th>
                            <th className="p-2 text-center font-semibold">S</th>
                          </tr>
                        </thead>
                        <tbody>
                          {bsStatements.map((s) => (
                            <tr key={s.id} className="border-t border-slate-200">
                              <td className="p-2">{s.textHtml || '...'}</td>
                              <td className="p-2 text-center">○</td>
                              <td className="p-2 text-center">○</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {type === 'MENJODOHKAN' && (
                    <div className="space-y-2 text-xs">
                      {matchingStatements.map((ms) => (
                        <div key={ms.id} className="flex items-center justify-between gap-2 border border-slate-200 rounded p-2">
                          <span>{ms.textHtml || '...'}</span>
                          <span className="text-slate-400">→ [Pilih Opsi]</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {type === 'ISIAN' && (
                    <div className="rounded border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-400">
                      Ketik jawaban singkat di sini (anti copy-paste)...
                    </div>
                  )}

                  {type === 'URAIAN' && (
                    <div className="rounded border border-slate-300 bg-slate-50 px-3 py-4 text-xs text-slate-400">
                      Ketik jawaban uraian lengkap di sini (anti copy-paste)...
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {saving ? 'Menyimpan...' : 'Simpan ke Bank Soal'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
