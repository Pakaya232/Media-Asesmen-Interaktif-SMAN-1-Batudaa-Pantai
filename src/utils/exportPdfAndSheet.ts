import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import type {
  CheatLogEntry,
  ExamAttempt,
  Question,
  QuestionAnalysisItem,
  SubjectToken,
  UserAccount,
} from '../types';

export interface RekapSummaryRow {
  studentId: string;
  studentUsername: string;
  studentName: string;
  className: string;
  absentNumber: string;
  subject: string;
  murni: ExamAttempt | null;
  remedial1: ExamAttempt | null;
  remedial2: ExamAttempt | null;
  remedial3: ExamAttempt | null;
  finalScore: number;
  isPassed: boolean;
  totalCheatCount: number;
  attempts: ExamAttempt[];
}

export interface TranscriptSubjectGroup {
  subject: string;
  className: string;
  attempts: ExamAttempt[];
}

export function countAttemptAnswered(att: ExamAttempt): number {
  return Object.values(att.answers || {}).filter(
    (a) =>
      (a.selectedKeys && a.selectedKeys.length > 0) ||
      (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
      (a.matchingAnswers && Object.keys(a.matchingAnswers).length > 0) ||
      (a.textAnswer && a.textAnswer.trim().length > 0)
  ).length;
}

export function computeGradePredicate(score: number): {
  letter: 'A' | 'B' | 'C' | 'D';
  label: string;
} {
  if (score >= 90) return { letter: 'A', label: 'Sangat Baik (Lulus)' };
  if (score >= 80) return { letter: 'B', label: 'Baik (Lulus)' };
  if (score >= 70) return { letter: 'C', label: 'Cukup (Tuntas)' };
  return { letter: 'D', label: 'Perlu Pembinaan' };
}

export function describeAttemptCompletion(att: ExamAttempt): {
  code: 'normal' | 'timeout' | 'teacher_finish' | 'cheat' | 'teacher_kick' | 'in_progress';
  label: string;
  shortLabel: string;
  tone: 'emerald' | 'amber' | 'red' | 'sky';
  detail: string;
} {
  if (att.status === 'in_progress') {
    return {
      code: 'in_progress',
      label: 'Sedang Mengerjakan',
      shortLabel: 'Berlangsung',
      tone: 'sky',
      detail: 'Siswa masih aktif mengerjakan soal pada sesi ini.',
    };
  }
  if (att.completionReason === 'teacher_kick') {
    return {
      code: 'teacher_kick',
      label: 'Dikeluarkan Guru (Kecurangan)',
      shortLabel: 'Dikeluarkan Guru',
      tone: 'red',
      detail: 'Guru/Admin menghentikan dan mengeluarkan siswa dari sesi asesmen karena terindikasi curang.',
    };
  }
  if (att.status === 'terminated_cheat' || att.completionReason === 'cheat') {
    return {
      code: 'cheat',
      label: 'Diselesaikan Paksa (3x Keluar Tab)',
      shortLabel: 'Diselesaikan (3x Tab)',
      tone: 'red',
      detail: 'Sistem menghentikan asesmen otomatis karena mencapai 3x pelanggaran keluar tab/kecurangan.',
    };
  }
  if (att.completionReason === 'teacher_finish') {
    return {
      code: 'teacher_finish',
      label: 'Diselesaikan & Disimpan Guru',
      shortLabel: 'Disimpan Guru',
      tone: 'emerald',
      detail: 'Guru/Admin menyelesaikan sesi pengerjaan dan menyimpan jawaban siswa secara langsung.',
    };
  }
  if (att.completionReason === 'timeout' || att.remainingSeconds <= 0) {
    return {
      code: 'timeout',
      label: 'Diselesaikan Otomatis (Waktu Habis)',
      shortLabel: 'Waktu Habis',
      tone: 'amber',
      detail: 'Asesmen diselesaikan dan disimpan otomatis oleh sistem karena durasi waktu tes habis.',
    };
  }
  return {
    code: 'normal',
    label: 'Selesai Sampai Akhir',
    shortLabel: 'Selesai Normal',
    tone: 'emerald',
    detail: 'Siswa menyelesaikan pengerjaan hingga akhir dan menekan tombol Selesaikan Tes.',
  };
}

export function formatAttemptDurationUsed(att: ExamAttempt): string {
  const totalSec = att.testDurationSeconds || 3600;
  const usedSec = Math.max(0, totalSec - Math.max(0, att.remainingSeconds || 0));
  const mins = Math.floor(usedSec / 60);
  const secs = usedSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}d`;
}

export async function downloadStudentResultPdf(
  studentName: string,
  studentUsername: string,
  className: string,
  absentNumber: string,
  subject: string,
  attempts: ExamAttempt[],
  allGroups?: TranscriptSubjectGroup[]
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const sorted = [...attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
  const latest = sorted[sorted.length - 1];
  const latestScore = latest?.score ?? 0;
  const isPassed = latestScore >= 70;
  const predicate = computeGradePredicate(latestScore);
  const completion = latest ? describeAttemptCompletion(latest) : null;
  const certCode = `SERT-TKA/${new Date().getFullYear()}/${(latest?.id || '000000').slice(-6).toUpperCase()}`;

  const transcriptGroups: TranscriptSubjectGroup[] =
    allGroups && allGroups.length > 0
      ? allGroups
      : [{ subject, className, attempts: sorted }];

  // Certificate Double Frame Border
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.8);
  doc.rect(8, 8, 194, 281);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.3);
  doc.rect(10.5, 10.5, 189, 276);

  // Header Banner
  doc.setFillColor(15, 23, 42);
  doc.rect(11, 11, 188, 32, 'F');

  doc.setTextColor(125, 211, 252);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('PEMERINTAH PROVINSI GORONTALO · DINAS PENDIDIKAN DAN KEBUDAYAAN', 105, 18, {
    align: 'center',
  });

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.text('SMAN 1 BATUDAA PANTAI', 105, 25.5, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text('SERTIFIKAT & TRANSKRIP NILAI HASIL ASESMEN INTERAKTIF TKA', 105, 32, {
    align: 'center',
  });

  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(`Nomor Dokumen: ${certCode}`, 105, 38.5, { align: 'center' });

  // Formal Certificate Statement
  doc.setTextColor(51, 65, 85);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.8);
  doc.text(
    'Diberikan secara resmi kepada peserta didik berikut atas capaian kompetensi pada Tes Kemampuan Akademik (TKA):',
    105,
    49,
    { align: 'center' }
  );

  // Student Identity Box
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(15, 53, 180, 34, 2, 2, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Nama Peserta   : ${studentName}`, 20, 61);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Username Akun  : ${studentUsername}`, 20, 67);
  doc.text(`Kelas / Absen  : ${className} (No. ${absentNumber})`, 20, 73);
  doc.text(`Mapel Utama    : ${subject}`, 20, 79);

  doc.text(`Skor Akhir     : ${latestScore.toFixed(2)} / 100`, 114, 61);
  doc.text(`Predikat       : ${predicate.letter} (${predicate.label})`, 114, 67);
  doc.text(`Penyelesaian   : ${completion ? completion.shortLabel : '-'}`, 114, 73);
  doc.text(
    `Tanggal Terbit : ${new Date().toLocaleDateString('id-ID', { dateStyle: 'long' })}`,
    114,
    79
  );

  // Certificate Highlight Status Strip
  doc.setFillColor(isPassed ? 236 : 255, isPassed ? 253 : 251, isPassed ? 245 : 235);
  doc.setDrawColor(isPassed ? 16 : 217, isPassed ? 185 : 119, isPassed ? 129 : 6);
  doc.roundedRect(15, 91, 180, 15, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(isPassed ? 6 : 146, isPassed ? 95 : 64, isPassed ? 70 : 14);
  doc.text(
    isPassed
      ? `DINYATAKAN TUNTAS / LULUS KOMPETENSI (KKM >= 70) · SKOR AKHIR ${latestScore.toFixed(2)}`
      : `STATUS SELESAI — PERLU PEMBINAAN (< 70) · SKOR AKHIR ${latestScore.toFixed(2)}`,
    105,
    100.2,
    { align: 'center' }
  );

  // SECTION A: MULTI-SUBJECT TRANSCRIPT TABLE
  let y = 114;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('A. TRANSKRIP NILAI AKADEMIK PER MATA PELAJARAN', 15, y);

  y += 4;
  doc.setFillColor(15, 23, 42);
  doc.rect(15, y, 180, 7.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(7.8);
  doc.text('Mata Pelajaran', 17.5, y + 5);
  doc.text('Murni', 76, y + 5);
  doc.text('Rem 1', 93, y + 5);
  doc.text('Rem 2', 110, y + 5);
  doc.text('Rem 3', 127, y + 5);
  doc.text('Akhir', 144, y + 5);
  doc.text('Pred.', 160, y + 5);
  doc.text('Keterangan', 173, y + 5);
  y += 7.5;

  let transcriptSum = 0;
  doc.setFont('helvetica', 'normal');
  transcriptGroups.forEach((grp, idx) => {
    if (y > 255) {
      doc.addPage();
      y = 20;
    }
    const gSorted = [...grp.attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
    const murni = gSorted.find((a) => a.attemptNumber === 1);
    const rem1 = gSorted.find((a) => a.attemptNumber === 2);
    const rem2 = gSorted.find((a) => a.attemptNumber === 3);
    const rem3 = gSorted.find((a) => a.attemptNumber === 4);
    const gLatest = gSorted[gSorted.length - 1];
    const gScore = gLatest?.score ?? 0;
    transcriptSum += gScore;
    const gPred = computeGradePredicate(gScore);

    const bg = idx % 2 === 0 ? 255 : 248;
    doc.setFillColor(bg, bg === 255 ? 255 : 250, bg === 255 ? 255 : 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(15, y, 180, 8, 'FD');

    doc.setTextColor(15, 23, 42);
    doc.text(`${grp.subject} (${grp.className})`.slice(0, 32), 17.5, y + 5.2);
    doc.text(murni ? murni.score.toFixed(1) : '-', 76, y + 5.2);
    doc.text(rem1 ? rem1.score.toFixed(1) : '-', 93, y + 5.2);
    doc.text(rem2 ? rem2.score.toFixed(1) : '-', 110, y + 5.2);
    doc.text(rem3 ? rem3.score.toFixed(1) : '-', 127, y + 5.2);
    doc.setFont('helvetica', 'bold');
    doc.text(gScore.toFixed(1), 144, y + 5.2);
    doc.text(gPred.letter, 162, y + 5.2);
    doc.setFont('helvetica', 'normal');
    doc.text(gScore >= 70 ? 'Tuntas' : 'Remedial', 173, y + 5.2);
    y += 8;
  });

  if (transcriptGroups.length > 0) {
    const avgAll = transcriptSum / transcriptGroups.length;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.rect(15, y, 180, 7.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `Rata-Rata Transkrip (${transcriptGroups.length} Mapel): ${avgAll.toFixed(2)}`,
      17.5,
      y + 5
    );
    y += 12;
  }

  // SECTION B: ATTEMPT HISTORY + COMPLETION MODE
  if (y > 235) {
    doc.addPage();
    y = 20;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`B. RIWAYAT PENGERJAAN & STATUS PENYELESAIAN (${subject.toUpperCase()})`, 15, y);

  y += 4;
  doc.setFillColor(30, 41, 59);
  doc.rect(15, y, 180, 7.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(7.8);
  doc.text('Tahap', 17.5, y + 5);
  doc.text('Waktu Selesai', 50, y + 5);
  doc.text('Terjawab', 94, y + 5);
  doc.text('Tab', 114, y + 5);
  doc.text('Skor', 128, y + 5);
  doc.text('Status Penyelesaian', 146, y + 5);
  y += 7.5;

  doc.setFont('helvetica', 'normal');
  sorted.forEach((att, idx) => {
    if (y > 262) {
      doc.addPage();
      y = 20;
    }
    const rowBg = idx % 2 === 0 ? 255 : 248;
    doc.setFillColor(rowBg, rowBg === 255 ? 255 : 250, rowBg === 255 ? 255 : 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(15, y, 180, 8, 'FD');

    const answeredCount = countAttemptAnswered(att);
    const finishText = att.finishedAt
      ? new Date(att.finishedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })
      : 'Berlangsung';
    const comp = describeAttemptCompletion(att);

    doc.setTextColor(15, 23, 42);
    doc.text(att.attemptLabel, 17.5, y + 5.2);
    doc.text(finishText, 50, y + 5.2);
    doc.text(`${answeredCount}/${att.questionOrder.length}`, 95, y + 5.2);
    doc.text(`${att.cheatCount}/3`, 114, y + 5.2);
    doc.setFont('helvetica', 'bold');
    doc.text(att.score.toFixed(1), 128, y + 5.2);
    doc.setFont('helvetica', 'normal');
    doc.text(comp.label.slice(0, 32), 146, y + 5.2);
    y += 8;
  });

  // SECTION C: QUESTION MASTERY SUMMARY (LATEST ATTEMPT)
  if (latest) {
    y += 8;
    if (y > 245) {
      doc.addPage();
      y = 20;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`C. RINGKASAN KETUNTASAN BUTIR SOAL (${latest.attemptLabel.toUpperCase()})`, 15, y);
    y += 4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    latest.questionOrder.forEach((qId, idx) => {
      if (y > 264) {
        doc.addPage();
        y = 20;
      }
      const rec = latest.answers[qId];
      const ratio =
        typeof rec?.manualScoreRatio === 'number'
          ? rec.manualScoreRatio
          : rec?.autoScoreRatio ?? 0;
      const reason = rec?.unansweredReason;
      const label = reason
        ? reason
        : ratio >= 0.7
          ? `Benar (${Math.round(ratio * 100)}%)`
          : ratio > 0
            ? `Parsial (${Math.round(ratio * 100)}%)`
            : 'Kurang Tepat (0%)';

      doc.setDrawColor(226, 232, 240);
      doc.rect(15, y, 180, 6.5, 'S');
      doc.text(`Soal No. ${idx + 1}`, 18, y + 4.4);
      doc.text(label, 52, y + 4.4);
      y += 6.5;
    });
  }

  // Official Signature Block
  let sigY = y + 10;
  if (sigY > 250) {
    doc.addPage();
    sigY = 25;
  }
  doc.setFontSize(8.8);
  doc.setTextColor(51, 65, 85);
  doc.text('Batudaa Pantai, ' + new Date().toLocaleDateString('id-ID', { dateStyle: 'long' }), 126, sigY);
  doc.text('Kepala Sekolah / Guru Pengampu,', 126, sigY + 5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('SMAN 1 Batudaa Pantai', 126, sigY + 21);

  const safeName = studentName.replace(/[^a-zA-Z0-9_-]+/g, '_');
  doc.save(`Sertifikat_Transkrip_TKA_${safeName}_${subject}.pdf`);
}

export function exportCanvaSheetWorkbook(params: {
  summaries: RekapSummaryRow[];
  attempts: ExamAttempt[];
  questionAnalysis: QuestionAnalysisItem[];
  questions: Question[];
  teachers: UserAccount[];
  students: UserAccount[];
  tokens: SubjectToken[];
  cheatLogs: CheatLogEntry[];
  format: 'xlsx' | 'csv';
}) {
  const { summaries, attempts, questionAnalysis, teachers, students, tokens, cheatLogs, format } = params;

  const rekapRows = summaries.map((s) => {
    const latestAtt = s.attempts[s.attempts.length - 1];
    return {
      Username: s.studentUsername,
      'Nama Lengkap': s.studentName,
      Kelas: s.className,
      'No Absen': s.absentNumber,
      'Mata Pelajaran': s.subject,
      'Nilai Murni': s.murni ? s.murni.score : '-',
      'Remedial 1': s.remedial1 ? s.remedial1.score : '-',
      'Remedial 2': s.remedial2 ? s.remedial2.score : '-',
      'Remedial 3': s.remedial3 ? s.remedial3.score : '-',
      'Nilai Akhir': s.finalScore,
      Ketuntasan: s.isPassed ? 'Tuntas (>=70)' : 'Belum Tuntas (<70)',
      'Status Penyelesaian Terakhir': latestAtt ? describeAttemptCompletion(latestAtt).label : '-',
      'Total Keluar Tab': s.totalCheatCount,
    };
  });

  if (format === 'csv') {
    const ws = XLSX.utils.json_to_sheet(rekapRows);
    const csv = XLSX.utils.sheet_to_csv(ws);
    const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `CanvaSheet_Rekap_SMAN1_Batudaa_Pantai_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    return;
  }

  const wb = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rekapRows), 'Rekap Nilai Siswa');

  const historyRows = attempts.map((att) => ({
    Username: att.studentUsername,
    'Nama Siswa': att.studentName,
    Kelas: att.className,
    'No Absen': att.absentNumber,
    'Mata Pelajaran': att.subject,
    Tahap: att.attemptLabel,
    'Waktu Mulai': new Date(att.startedAt).toLocaleString('id-ID'),
    'Waktu Selesai': att.finishedAt ? new Date(att.finishedAt).toLocaleString('id-ID') : 'Berlangsung',
    'Durasi Terpakai': formatAttemptDurationUsed(att),
    'Soal Terjawab': `${countAttemptAnswered(att)}/${att.questionOrder.length}`,
    'Keluar Tab': `${att.cheatCount}/3`,
    Skor: att.score,
    'Status Penyelesaian': describeAttemptCompletion(att).label,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(historyRows), 'Riwayat Pengerjaan');

  const detailAnswerRows: Array<Record<string, unknown>> = [];
  for (const att of attempts) {
    att.questionOrder.forEach((qId, idx) => {
      const rec = att.answers[qId];
      const answerSummary = rec?.selectedKeys?.length
        ? rec.selectedKeys.join(', ')
        : rec?.bsAnswers
          ? JSON.stringify(rec.bsAnswers)
          : rec?.matchingAnswers
            ? JSON.stringify(rec.matchingAnswers)
            : rec?.textAnswer || rec?.unansweredReason || 'Kosong';
      detailAnswerRows.push({
        'Nama Siswa': att.studentName,
        Username: att.studentUsername,
        Kelas: att.className,
        'Mata Pelajaran': att.subject,
        Tahap: att.attemptLabel,
        'No Soal': idx + 1,
        'ID Soal': qId,
        'Jawaban Siswa': answerSummary,
        'Skor Soal (%)': Math.round(
          (typeof rec?.manualScoreRatio === 'number' ? rec.manualScoreRatio : rec?.autoScoreRatio ?? 0) * 100
        ),
        Status: rec?.unansweredReason || 'Terjawab',
      });
    });
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailAnswerRows), 'Detail Jawaban Siswa');

  const analisisRows = questionAnalysis.map((qa) => ({
    'Mata Pelajaran': qa.subject,
    Kelas: qa.className,
    'Nomor Soal': qa.number,
    Tipe: qa.type,
    'Cuplikan Soal': qa.promptSnippet,
    'Jawab Benar': qa.correctCount,
    'Jawab Salah': qa.wrongCount,
    Kosong: qa.unansweredCount,
    'Persentase Benar (%)': qa.correctPercentage,
    'Kategori Kesukaran': qa.difficulty,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(analisisRows), 'Analisis Butir Soal');

  const guruRows = teachers.map((t) => ({
    Username: t.username,
    'Nama Guru': t.fullName,
    'Mata Pelajaran': t.subjects.join(', '),
    Kelas: t.classes.join(', '),
    Status: t.isActive ? 'Aktif' : 'Nonaktif',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(guruRows), 'Data Guru');

  const muridRows = students.map((st) => ({
    Username: st.username,
    'Nama Murid': st.fullName,
    Kelas: st.classes.join(', '),
    Status: st.isActive ? 'Aktif' : 'Nonaktif',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(muridRows), 'Data Murid');

  const tokenRows = tokens.map((tk) => ({
    Token: tk.token,
    'Mata Pelajaran': tk.subject,
    Kelas: tk.className,
    'Jumlah Soal': tk.questionCount ?? 0,
    Status: tk.isActive ? 'Aktif' : 'Nonaktif',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tokenRows), 'Data Token');

  const cheatRows = cheatLogs.map((cl) => ({
    Waktu: new Date(cl.createdAt).toLocaleString('id-ID'),
    'Nama Siswa': cl.studentName,
    Kelas: cl.className,
    'Mata Pelajaran': cl.subject,
    Pelanggaran: cl.eventType,
    Detail: cl.detail,
    'Soal Ke': cl.questionNumber,
    Perangkat: cl.deviceType,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cheatRows), 'Log Kecurangan');

  XLSX.writeFile(
    wb,
    `CanvaSheet_Database_SMAN1_Batudaa_Pantai_${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}
