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

export async function downloadStudentResultPdf(
  studentName: string,
  studentUsername: string,
  className: string,
  absentNumber: string,
  subject: string,
  attempts: ExamAttempt[]
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const sorted = [...attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
  const latest = sorted[sorted.length - 1];
  const isPassed = (latest?.score ?? 0) >= 70;

  // Header Banner
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, 210, 34, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('SMAN 1 BATUDAA PANTAI', 16, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text('KARTU HASIL ASESMEN INTERAKTIF MODEL TKA (TES KEMAMPUAN AKADEMIK)', 16, 21);
  doc.setFontSize(8.5);
  doc.setTextColor(148, 163, 184);
  doc.text('Kabupaten Gorontalo · Provinsi Gorontalo · Dokumen Hasil Resmi Asesmen Digital', 16, 27);

  // Student Identity Card
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(15, 42, 180, 42, 2, 2, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('IDENTITAS PESERTA ASESMEN', 21, 50);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Nama Lengkap   : ${studentName}`, 21, 58);
  doc.text(`Username Akun  : ${studentUsername}`, 21, 64);
  doc.text(`Kelas          : ${className}`, 21, 70);
  doc.text(`Nomor Absen    : ${absentNumber}`, 21, 76);

  doc.text(`Mata Pelajaran : ${subject}`, 112, 58);
  doc.text(`Token Tes      : ${latest?.tokenCode || '-'}`, 112, 64);
  doc.text(`Perangkat      : ${latest?.deviceType || 'Desktop'}`, 112, 70);
  doc.text(`Tanggal Cetak  : ${new Date().toLocaleDateString('id-ID', { dateStyle: 'long' })}`, 112, 76);

  // Final Status Highlight Box
  doc.setFillColor(isPassed ? 236 : 254, isPassed ? 253 : 242, isPassed ? 245 : 242);
  doc.setDrawColor(isPassed ? 16 : 220, isPassed ? 185 : 38, isPassed ? 129 : 38);
  doc.roundedRect(15, 92, 180, 24, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(isPassed ? 6 : 153, isPassed ? 95 : 27, isPassed ? 70 : 27);
  doc.text(
    isPassed ? 'STATUS KELULUSAN: TUNTAS (MEMENUHI KKM >= 70)' : 'STATUS KELULUSAN: PERLU REMEDIAL (< 70)',
    21,
    102
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Skor Akhir Terkini: ${(latest?.score ?? 0).toFixed(2)} / 100   ·   Total Pengerjaan: ${sorted.length}x   ·   Peringatan Keluar Tab: ${latest?.cheatCount ?? 0}/3`,
    21,
    110
  );

  // Table of 1 - 3x Attempts (Murni & Remedial 1, 2, 3)
  let y = 126;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('RIWAYAT HASIL PENGERJAAN (MURNI & REMEDIAL 1 - 3)', 15, y);

  y += 5;
  doc.setFillColor(15, 23, 42);
  doc.rect(15, y, 180, 8, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(8.5);
  doc.text('Tahap', 18, y + 5.5);
  doc.text('Waktu Selesai', 56, y + 5.5);
  doc.text('Terjawab', 108, y + 5.5);
  doc.text('Keluar Tab', 132, y + 5.5);
  doc.text('Skor', 158, y + 5.5);
  doc.text('Status', 175, y + 5.5);

  y += 8;
  doc.setFont('helvetica', 'normal');
  sorted.forEach((att, idx) => {
    const rowBg = idx % 2 === 0 ? 255 : 248;
    doc.setFillColor(rowBg, rowBg === 255 ? 255 : 250, rowBg === 255 ? 255 : 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(15, y, 180, 9, 'FD');

    const answeredCount = Object.values(att.answers).filter(
      (a) =>
        (a.selectedKeys && a.selectedKeys.length > 0) ||
        (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
        (a.matchingAnswers && Object.keys(a.matchingAnswers).length > 0) ||
        (a.textAnswer && a.textAnswer.trim().length > 0)
    ).length;

    const finishText = att.finishedAt
      ? new Date(att.finishedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })
      : 'Berlangsung';
    const attStatus =
      att.status === 'terminated_cheat'
        ? 'Terkunci'
        : att.score >= 70
          ? 'Tuntas'
          : 'Remedial';

    doc.setTextColor(15, 23, 42);
    doc.text(att.attemptLabel, 18, y + 6);
    doc.text(finishText, 56, y + 6);
    doc.text(`${answeredCount}/${att.questionOrder.length}`, 110, y + 6);
    doc.text(`${att.cheatCount}/3`, 136, y + 6);
    doc.setFont('helvetica', 'bold');
    doc.text(att.score.toFixed(2), 158, y + 6);
    doc.setFont('helvetica', 'normal');
    doc.text(attStatus, 175, y + 6);
    y += 9;
  });

  // Per-question breakdown for latest attempt
  if (latest) {
    y += 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`RINGKASAN JAWABAN (${latest.attemptLabel.toUpperCase()})`, 15, y);
    y += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    latest.questionOrder.forEach((qId, idx) => {
      if (y > 258) {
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
      doc.rect(15, y, 180, 7, 'S');
      doc.text(`Soal No. ${idx + 1}`, 18, y + 4.8);
      doc.text(label, 52, y + 4.8);
      y += 7;
    });
  }

  // Footer signature
  const sigY = Math.max(y + 14, 240);
  if (sigY < 275) {
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text('Batudaa Pantai, ' + new Date().toLocaleDateString('id-ID', { dateStyle: 'long' }), 130, sigY);
    doc.text('Guru Mata Pelajaran / Pengawas Asesmen,', 130, sigY + 5);
    doc.setFont('helvetica', 'bold');
    doc.text('SMAN 1 Batudaa Pantai', 130, sigY + 22);
  }

  const safeName = studentName.replace(/[^a-zA-Z0-9_-]+/g, '_');
  doc.save(`Kartu_Hasil_TKA_${safeName}_${subject}.pdf`);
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

  const rekapRows = summaries.map((s) => ({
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
    'Total Keluar Tab': s.totalCheatCount,
  }));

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
