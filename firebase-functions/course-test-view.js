export function courseTestView(item, firstAttempt) {
  return {
    id: item.id, title: item.title, folderId: item.folderId ?? null, live: Boolean(item.live),
    questionCount: item.questions.length,
    startsAt: item.startsAt || '', expiresAt: item.expiresAt || '', durationMinutes: item.durationMinutes || 0,
    questionPaperDownload: Boolean(item.questionPaperDownload),
    completedAttempt: Boolean(firstAttempt),
    firstAttempt: firstAttempt ? {score: firstAttempt.score, maxMarks: firstAttempt.maxMarks || firstAttempt.total} : null,
  };
}
