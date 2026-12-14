import {coverGallery} from './publishing-media.js';
import {api} from './services.js';
import {pdfReader} from './ebooks.js?v=pdf-pinch-pan-v1';
import {downloadMessage, downloadQuestionPaper, resultDownloadMessage, saveResultDownload, saveControl} from './saved-content.js?v=formatted-test-pdfs-v1';
import {backLink, button, el, empty, heading, icon, iconAction, idPart, link, loadInto, run, say, status} from './ui.js?v=merge-resolved-v1';

const protectedGet = (ctx, path, image = false) => api(path, {ctx, auth: true, image});

export function showTest(main, ctx, courseId, testId, phone, query) {
  const path = `/tests/${idPart(testId)}`;
  const content = el('div', {class: 'exam-shell'});
  const isCurrentAffairs = courseId === 'current-affairs';
  const isFreeTest = courseId === 'free-tests';
  const year = query?.get('year');
  const month = query?.get('month');
  const archive = year && month ? `#current-affairs?${new URLSearchParams({year, month})}` : '#current-affairs';
  const backTarget = isFreeTest ? '#free-tests' : isCurrentAffairs ? archive : `#course/${idPart(courseId)}`;
  const back = () => backLink(isFreeTest ? 'Back to Free Test Series' :
    isCurrentAffairs ? 'Back to Current Affairs' : 'Back to Course', backTarget);
  main.append(back(), ...heading('Exam room'), content);
  loadInto(content, ctx, async () => {
    const test = await protectedGet(ctx, path);
    if (!test.questions.length) {
      main.replaceChildren(back(), ...heading(test.title), empty('This test has no questions yet.'));
      return;
    }
    const session = await api(`${path}/start`, {ctx, auth: true, method: 'POST'});
    let sessionChannel = null;
    if (typeof BroadcastChannel === 'function') {
      sessionChannel = new BroadcastChannel('mission-selection-exam-session');
      const tabId = `${Date.now().toString().padStart(16, '0')}:${Math.random().toString(36).slice(2)}`;
      let anotherTabOwnsSession = false;
      const announceSession = () => sessionChannel.postMessage({type: 'claim', sessionId: session.id, tabId});
      sessionChannel.addEventListener('message', event => {
        if (event.data?.type !== 'claim' || event.data.sessionId !== session.id || event.data.tabId === tabId) return;
        if (event.data.tabId < tabId) anotherTabOwnsSession = true;
        else announceSession();
      });
      announceSession();
      await new Promise(resolve => setTimeout(resolve, 150));
      if (!ctx.current()) {
        sessionChannel.close();
        return;
      }
      if (anotherTabOwnsSession) {
        sessionChannel.close();
        main.replaceChildren(back(), ...heading('Test already open in another tab'),
          el('p', {class: 'status', role: 'status'},
            'Continue in the other tab to keep your answers and avoid submitting the same attempt twice.'));
        return;
      }
      ctx.signal.addEventListener('abort', () => sessionChannel.close(), {once: true});
    }
    let current = 0;
    const answers = test.questions.map((_, index) =>
      Number.isInteger(session.answers?.[index]) ? session.answers[index] : null);
    const marked = new Set((session.marked || []).filter(index => Number.isInteger(index)));
    const sections = [...new Set(test.questions.map(question => question.section || 'General'))];
    const guardKey = `mission-exam-visibility-${session.id}`;
    let visibilityState = {switches: 0, pending: false};
    try {
      const saved = sessionStorage.getItem(guardKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!Number.isInteger(parsed.switches) || parsed.switches < 0 || typeof parsed.pending !== 'boolean' ||
            (parsed.pending && (!Array.isArray(parsed.answers) || parsed.answers.length !== answers.length))) {
          throw new Error('Invalid saved exam visibility state.');
        }
        visibilityState = parsed;
        if (parsed.pending) answers.splice(0, answers.length, ...parsed.answers);
      }
    } catch (error) {
      console.error('Could not restore exam visibility state:', error);
      throw new Error('Could not restore this test safely. Check browser storage and try again.');
    }
    const persistVisibility = () => {
      try {
        sessionStorage.setItem(guardKey, JSON.stringify(visibilityState));
        return true;
      } catch (error) {
        console.error('Could not save exam visibility state:', error);
        say(feedback, 'Could not save the test warning. Keep this page open and check browser storage.', true);
        return false;
      }
    };
    const subjectTabs = el('div', {
      class: 'exam-subject-tabs', role: 'tablist', 'aria-label': 'Subject sections',
    });
    const marksPerQuestion = test.marksPerQuestion || 1;
    const markText = value => `${value} ${Number(value) === 1 ? 'mark' : 'marks'}`;
    const scoringInfo = el('div', {class: 'exam-scoring'},
      el('span', {class: 'score-chip score-correct'},
        el('span', {}, 'Correct answer'), el('strong', {}, `+${markText(marksPerQuestion)}`)),
      test.negativeMark ?
        el('span', {class: 'score-chip score-penalty'},
          el('span', {}, 'Wrong answer'), el('strong', {}, `−${markText(test.negativeMark)}`)) :
        el('span', {class: 'score-chip score-neutral'},
          el('span', {}, 'Wrong answer'), el('strong', {}, 'No penalty')));
    let submitted = false;
    let finished = false;
    const questionArea = el('div', {class: 'exam-question'});
    questionArea.id = 'exam-question-panel';
    const palette = el('div', {class: 'question-palette'});
    const paletteHeading = el('h3', {}, 'Question Navigator');
    const counters = el('div', {class: 'exam-counters'});
    const timer = el('strong', {class: 'exam-timer', role: 'timer'});
    const timerNotice = el('p', {class: 'exam-timer-notice', role: 'status', 'aria-live': 'polite'});
    const timerGroup = el('div', {class: 'exam-timer-group'}, timer, timerNotice);
    const feedback = status();
    const switchWarning = el('p', {class: 'exam-switch-warning', role: 'alert', hidden: ''});
    const retrySubmission = button('Retry Submission', 'secondary');
    retrySubmission.hidden = true;
    const previous = iconAction(button('', 'secondary exam-nav-button exam-prev-button'), 'back', 'Previous question');
    const next = iconAction(button('', 'exam-nav-button exam-next-button'), 'arrow-right', 'Next question');
    const questionNavigation = el('nav', {class: 'exam-question-navigation', 'aria-label': 'Question navigation'},
      previous, next);
    const mark = button('Mark for Review', 'secondary exam-mark-button');
    const submit = button('Submit Exam', 'exam-submit-button');
    const confirmationTitle = el('h2', {id: 'exam-confirm-title'}, 'Ready to submit?');
    const confirmationSummary = el('div', {class: 'exam-confirm-summary'});
    const keepWorking = button('Keep working', 'secondary');
    keepWorking.autofocus = true;
    const confirmSubmit = button('Submit test', 'exam-confirm-submit');
    const confirmation = el('dialog', {class: 'exam-confirm-dialog', 'aria-labelledby': 'exam-confirm-title',
      'aria-describedby': 'exam-confirm-description'},
      el('span', {class: 'exam-confirm-icon'}, icon('test', 'line-icon')),
      confirmationTitle,
      el('p', {id: 'exam-confirm-description'}, 'Your answers will be saved. You cannot change them after submitting.'),
      confirmationSummary,
      el('div', {class: 'exam-confirm-actions'}, keepWorking, confirmSubmit));
    keepWorking.addEventListener('click', () => confirmation.close());
    const confirmSubmission = (leaving = false) => {
      if (finished || submitted || visibilityState.pending || confirmation.open) return;
      confirmationTitle.textContent = leaving ? 'Submit before leaving?' : 'Ready to submit?';
      const answered = answers.filter(answer => answer !== null).length;
      confirmationSummary.replaceChildren(
        ...[[answered, 'Answered'], [answers.length - answered, 'Unanswered'], [marked.size, 'For review']]
          .map(([count, label]) => el('div', {}, el('strong', {}, count), el('span', {}, label))));
      confirmation.showModal();
    };

    const save = () => api(`${path}/progress`, {
      ctx, auth: true, method: 'PUT', json: {answers, marked: [...marked]},
    }).catch(() => {});
    const scoreState = index => {
      if (answers[index] === null) return marked.has(index) ? 'marked' : 'unanswered';
      return marked.has(index) ? 'answered-marked' : 'answered';
    };
    const renderPalette = () => {
      const activeSection = test.questions[current].section || 'General';
      const sectionIndices = test.questions.reduce((indices, question, index) => {
        if ((question.section || 'General') === activeSection) indices.push(index);
        return indices;
      }, []);
      const answered = sectionIndices.filter(index => answers[index] !== null).length;
      const markedInSection = sectionIndices.filter(index => marked.has(index)).length;
      paletteHeading.textContent = `Question Navigator — ${activeSection}`;
      counters.replaceChildren(
        el('span', {class: 'counter-answered'}, el('strong', {}, String(answered)), ' Answered'),
        el('span', {class: 'counter-marked'}, el('strong', {}, String(markedInSection)), ' Marked'),
        el('span', {class: 'counter-unanswered'},
          el('strong', {}, String(sectionIndices.length - answered)), ' Unanswered'));
      palette.replaceChildren(...sectionIndices.map((index, sectionQuestion) => {
        const questionNumber = test.questions[index].questionNumber ?? String(sectionQuestion + 1);
        const tile = button(String(questionNumber), `question-tile ${scoreState(index)}`);
        tile.setAttribute('aria-label',
          `${activeSection} question ${questionNumber}, overall question ${index + 1}, ${scoreState(index).replace('-', ' ')}`);
        tile.title = `${activeSection} question ${questionNumber} · Overall question ${index + 1}`;
        if (index === current) tile.setAttribute('aria-current', 'step');
        tile.addEventListener('click', () => { current = index; renderQuestion(); });
        return tile;
      }));
    };
    const renderSubjectTabs = () => {
      const activeSection = test.questions[current].section || 'General';
      subjectTabs.replaceChildren(...sections.map((section, index) => {
        const tab = button('', 'exam-subject-tab');
        const questionCount = test.questions.filter(question => (question.section || 'General') === section).length;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(section === activeSection));
        tab.setAttribute('aria-controls', questionArea.id);
        tab.setAttribute('tabindex', section === activeSection ? '0' : '-1');
        tab.replaceChildren(el('span', {}, section),
          el('small', {}, `${questionCount} ${questionCount === 1 ? 'question' : 'questions'}`));
        const selectSection = focusTab => {
          current = test.questions.findIndex(question => (question.section || 'General') === section);
          renderQuestion();
          if (focusTab) subjectTabs.querySelectorAll('[role="tab"]')[index]?.focus();
        };
        tab.addEventListener('click', () => selectSection(false));
        tab.addEventListener('keydown', event => {
          let nextIndex = index;
          if (event.key === 'ArrowRight') nextIndex = (index + 1) % sections.length;
          else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + sections.length) % sections.length;
          else if (event.key === 'Home') nextIndex = 0;
          else if (event.key === 'End') nextIndex = sections.length - 1;
          else return;
          event.preventDefault();
          const nextSection = sections[nextIndex];
          current = test.questions.findIndex(question => (question.section || 'General') === nextSection);
          renderQuestion();
          subjectTabs.querySelectorAll('[role="tab"]')[nextIndex]?.focus();
        });
        return tab;
      }));
    };
    const renderQuestion = () => {
      const question = test.questions[current];
      questionArea.replaceChildren(
        el('div', {class: 'exam-question-head'},
          el('span', {class: 'badge'}, question.section || 'General'),
          el('span', {class: 'muted'}, question.questionNumber === undefined ?
            `Question ${current + 1} of ${test.questions.length}` :
            `PDF question ${question.questionNumber} · ${current + 1} of ${test.questions.length}`)),
        el('h2', {}, question.prompt),
        ...question.options.map((option, index) => {
          const input = el('input', {type: 'radio', name: `question-${current}`, value: index});
          input.checked = answers[current] === index;
          input.addEventListener('change', () => { answers[current] = index; renderPalette(); save(); });
          return el('label', {class: 'exam-option'}, input,
            el('span', {class: 'option-letter'}, String.fromCharCode(65 + index)),
            el('span', {class: 'option-text'}, option));
        }));
      previous.disabled = current === 0;
      next.disabled = current === test.questions.length - 1;
      mark.textContent = marked.has(current) ? 'Unmark Review' : 'Mark for Review';
      mark.classList.toggle('is-marked', marked.has(current));
      renderSubjectTabs();
      renderPalette();
      questionArea.querySelector('input:checked, input')?.focus();
    };
    previous.addEventListener('click', () => { if (current > 0) { current--; renderQuestion(); } });
    next.addEventListener('click', () => { if (current < test.questions.length - 1) { current++; renderQuestion(); } });
    mark.addEventListener('click', () => {
      marked.has(current) ? marked.delete(current) : marked.add(current);
      renderQuestion(); save();
    });
    const deadline = Date.parse(session.startedAt) + (test.durationMinutes || 90) * 60_000;
    let timerId;
    let releaseNavigation = () => {};
    const finish = async () => {
      if (submitted) return;
      if (confirmation.open) confirmation.close();
      submitted = true;
      lockForSubmission();
      retrySubmission.hidden = true;
      clearInterval(timerId);
      try {
        const result = await api(`${path}/submit`, {ctx, auth: true, method: 'POST', json: {answers}});
        finished = true;
        sessionChannel?.close();
        releaseNavigation();
        try { sessionStorage.removeItem(guardKey); }
        catch (error) { console.error('Could not clear exam visibility state:', error); }
        const resultTitle = el('h2', {tabindex: '-1'}, 'Your Result');
        const score = Number(result.score) || 0;
        const maxMarks = Number(result.maxMarks || result.total) || 0;
        const scoreProgress = maxMarks > 0 ? Math.max(0, Math.min(1, score / maxMarks)) : 0;
        const scoreCircle = el('div', {
          class: 'result-score',
          role: 'img',
          'aria-label': `Score ${score} out of ${maxMarks} marks`,
        }, el('strong', {}, String(result.score)), el('span', {}, `/ ${maxMarks}`));
        scoreCircle.style.setProperty('--score-progress', `${scoreProgress * 100}%`);
        const sectionResults = el('div', {class: 'section-results'},
          ...(result.sectionScores || []).map(section => el('article', {},
            el('strong', {}, section.section), el('span', {}, `${section.score}/${section.total}`),
            el('small', {}, `${section.correct} correct · ${section.wrong} incorrect · ${section.unanswered} unattempted`))));
        const correctAnswers = result.correctAnswers;
        const hasValidAnswerKey = Array.isArray(correctAnswers) && correctAnswers.length === test.questions.length &&
          correctAnswers.every((answer, index) =>
            Number.isInteger(answer) && answer >= 0 && answer < test.questions[index].options.length);
        const questionReview = hasValidAnswerKey ?
          el('section', {class: 'question-review', 'aria-labelledby': 'question-review-heading'},
            el('div', {class: 'question-review-heading'},
              el('div', {}, el('h3', {id: 'question-review-heading'}, 'Question-by-question review'),
                el('p', {}, 'See your response and the correct answer for every question.'))),
            el('div', {class: 'question-review-list'},
              ...test.questions.map((question, index) => {
                const selected = answers[index];
                const correctAnswer = correctAnswers[index];
                const correct = selected === correctAnswer;
                const unanswered = selected === null;
                const state = correct ? 'correct' : unanswered ? 'unattempted' : 'incorrect';
                const statusLabel = correct ? 'Correct' : unanswered ? 'Unattempted' : 'Incorrect';
                const options = el('div', {class: 'question-review-options'},
                  ...question.options.map((option, optionIndex) => {
                    const isCorrect = optionIndex === correctAnswer;
                    const isSelected = optionIndex === selected;
                    const classes = ['question-review-option'];
                    if (isCorrect) classes.push('is-correct-answer');
                    if (isSelected && !isCorrect) classes.push('is-selected-incorrect');
                    const tags = [];
                    if (isSelected) tags.push(el('span', {class: 'question-review-tag is-your-answer'}, 'Your answer'));
                    if (isCorrect) tags.push(el('span', {class: 'question-review-tag is-correct-tag'}, 'Correct answer'));
                    return el('div', {class: classes.join(' ')},
                      el('span', {class: 'question-review-letter'}, String.fromCharCode(65 + optionIndex)),
                      el('span', {class: 'question-review-option-text'}, option),
                      tags.length ? el('span', {class: 'question-review-tags'}, ...tags) : null);
                  }));
                return el('article', {class: `question-review-card is-${state}`},
                  el('div', {class: 'question-review-card-heading'},
                    el('span', {class: 'question-review-number'}, `Question ${question.questionNumber ?? index + 1}`),
                    el('span', {class: 'question-review-status'}, statusLabel),
                    question.section ? el('span', {class: 'question-review-section'}, question.section) : null),
                  el('p', {class: 'question-review-prompt'}, question.prompt),
                  unanswered ? el('p', {class: 'question-review-unanswered'}, 'You did not select an answer.') : null,
                  options);
              }))) :
          el('p', {class: 'question-review-unavailable status', role: 'status'},
            'Your test was submitted and your score was saved, but detailed review is unavailable from the current server version.');
        const resultAction = (label, iconName, className, href) => {
          const control = href ? link('', href, className) : button('', className);
          control.replaceChildren(icon(iconName, 'line-icon'), el('span', {}, label));
          return control;
        };
        const returnButton = resultAction(isFreeTest ? 'Return to Free Test Series' : isCurrentAffairs ? 'Return to Current Affairs' : 'Return to Course',
          'back', 'result-action-back');
        const resultButton = result.attemptId ?
          resultAction('Download Result PDF', 'download', 'secondary result-action-download') : null;
        const paperButton = result.questionPaperDownload ?
          resultAction('Download Question Paper', 'files', 'secondary result-action-paper') : null;
        const leaderboardButton = test.live ?
          resultAction('View Leaderboard', 'progress', 'button secondary result-action-leaderboard',
            `#leaderboard/${idPart(courseId)}/${idPart(testId)}`) : null;
        const resultActions = el('div', {class: 'result-actions'},
          returnButton, resultButton, paperButton, leaderboardButton);
        content.replaceChildren(el('section', {class: 'exam-result'},
          resultTitle, visibilityState.pending ?
            el('p', {role: 'status'}, 'Your test was submitted automatically after a second tab or app switch.') : null, scoreCircle,
          el('div', {class: 'result-stats'},
            el('span', {class: 'result-stat-correct'}, el('strong', {}, String(result.correct ?? result.score)), el('small', {}, 'Correct')),
            el('span', {class: 'result-stat-incorrect'}, el('strong', {}, String(result.wrong ?? 0)), el('small', {}, 'Incorrect')),
            el('span', {class: 'result-stat-unattempted'}, el('strong', {}, String(result.unanswered ?? 0)), el('small', {}, 'Unattempted'))),
          sectionResults,
          test.live && Date.now() < Date.parse(test.expiresAt) ?
            el('p', {class: 'leaderboard-locked'}, `Leaderboard unlocks ${new Date(test.expiresAt).toLocaleString('en-IN', {
              timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'
            })} IST.`) : null,
          questionReview, resultActions, feedback));
        returnButton.addEventListener('click', () => {
          location.hash = backTarget;
        });
        if (resultButton) {
          resultButton.addEventListener('click', () => run(resultButton, feedback, async () => {
              say(feedback, resultDownloadMessage(await saveResultDownload(ctx, result.attemptId, test.title)));
            }, 'Saving result in Downloads…'));
        }
        if (paperButton) {
          paperButton.addEventListener('click', () => run(paperButton, feedback, async () => {
              say(feedback, downloadMessage(await downloadQuestionPaper(ctx, {id: testId, title: test.title})));
            }, 'Preparing question paper…'));
        }
        resultTitle.focus();
      } catch (error) {
        if (error.message === 'Start the test before submitting.') {
          submitted = true;
          submit.disabled = true;
          retrySubmission.hidden = true;
          clearInterval(timerId);
          say(feedback, 'This test attempt is no longer active. It may have been submitted in another tab. Reload the test to check its current state.', true);
          const reload = button('Reload test', 'secondary');
          reload.addEventListener('click', () => location.reload());
          feedback.append(' ', reload);
          return;
        }
        if (finished) {
          console.error('Could not render the submitted test result:', error);
          submitted = true;
          submit.disabled = true;
          retrySubmission.hidden = true;
          clearInterval(timerId);
          say(feedback, 'Your test was submitted and saved, but the result could not be fully displayed. Reload this page to check it.', true);
          return;
        }
        submitted = false;
        if (visibilityState.pending || Date.now() >= deadline) {
          retrySubmission.hidden = false;
          say(feedback, `Automatic submission failed: ${error.message} Retry submission to complete your test.`, true);
        } else {
          unlockAfterFailedSubmission();
          say(feedback, error.message, true);
          timerId = setInterval(tick, 1000);
          tick();
        }
      }

    };
    retrySubmission.addEventListener('click', finish);
    confirmSubmit.addEventListener('click', finish);
    submit.addEventListener('click', () => confirmSubmission());
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      const seconds = remaining % 60;
      timer.textContent = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
      timer.classList.toggle('danger', remaining <= 300);
      const noticeMinutes = Math.ceil(remaining / 60);
      if (remaining > 0 && remaining <= 300 && noticeMinutes <= 5 && timerNotice.dataset.minute !== String(noticeMinutes)) {
        timerNotice.dataset.minute = String(noticeMinutes);
        timerNotice.textContent = `Only ${noticeMinutes} ${noticeMinutes === 1 ? 'minute' : 'minutes'} remaining.`;
      }
      if (!remaining) {
        timerNotice.textContent = 'Time is up. Submitting your test…';
        finish();
      }
    };
    const lockForSubmission = () => {
      questionArea.querySelectorAll('input').forEach(input => { input.disabled = true; });
      subjectTabs.querySelectorAll('button').forEach(control => { control.disabled = true; });
      palette.querySelectorAll('button').forEach(control => { control.disabled = true; });
      previous.disabled = next.disabled = mark.disabled = submit.disabled = true;
    };
    const unlockAfterFailedSubmission = () => {
      questionArea.querySelectorAll('input').forEach(input => { input.disabled = false; });
      subjectTabs.querySelectorAll('button').forEach(control => { control.disabled = false; });
      palette.querySelectorAll('button').forEach(control => { control.disabled = false; });
      previous.disabled = current === 0;
      next.disabled = current === test.questions.length - 1;
      mark.disabled = submit.disabled = false;
    };
    let lastVisibility = document.visibilityState;
    const onVisibilityChange = () => {
      if (finished) return;
      if (document.visibilityState === lastVisibility) return;
      lastVisibility = document.visibilityState;
      if (document.visibilityState === 'hidden') {
        if (submitted || visibilityState.pending) return;
        visibilityState.switches++;
        if (visibilityState.switches >= 2) {
          visibilityState.pending = true;
          visibilityState.answers = [...answers];
          persistVisibility();
          lockForSubmission();
          switchWarning.hidden = false;
          switchWarning.textContent = 'A second tab or app switch was detected. Submitting your test…';
          finish();
        } else {
          persistVisibility();
          switchWarning.hidden = false;
          switchWarning.textContent = 'Tab or app switching is not allowed. A second switch will submit your test automatically.';
        }
      } else if (visibilityState.pending && !submitted) {
        finish();
      }
    };
    const beforeUnload = event => {
      if (!finished) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const onConnectionChange = event => {
      if (event.detail.connected && visibilityState.pending && !finished && !submitted) finish();
    };
    releaseNavigation = ctx.guardExamNavigation(() => {
      if (submitted || visibilityState.pending) {
        say(feedback, 'Your test must finish submitting before you leave.', true);
      } else confirmSubmission(true);
    });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('mission-connection-change', onConnectionChange);
    ctx.signal.addEventListener('abort', () => {
      clearInterval(timerId);
      if (confirmation.open) confirmation.close();
      releaseNavigation();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('mission-connection-change', onConnectionChange);
    }, {once: true});
    main.replaceChildren(back(), ...heading(test.title, test.live ?
      `Live attempt ${test.attempts + 1}${test.limited ? ` of ${test.attemptsLimit}` : ' · unlimited window'}` :
      'Practice attempt · unlimited'), content);
    content.replaceChildren(switchWarning, subjectTabs, el('div', {class: 'exam-topbar'},
      scoringInfo, timerGroup),
      el('div', {class: 'exam-layout'}, el('div', {class: 'exam-main'}, questionNavigation, questionArea),
        el('aside', {class: 'exam-sidebar'}, paletteHeading, counters, palette)),
      el('div', {class: 'exam-actions'}, mark, submit, retrySubmission), feedback, confirmation);
    renderQuestion();
    if (visibilityState.pending) {
      switchWarning.hidden = false;
      switchWarning.textContent = 'A second tab or app switch was detected. Submitting your test…';
      lockForSubmission();
      finish();
    } else {
      if (visibilityState.switches) {
        switchWarning.hidden = false;
        switchWarning.textContent = 'Tab or app switching is not allowed. A second switch will submit your test automatically.';
      }
      timerId = setInterval(tick, 1000);
      tick();
    }
  });
}

export function showLeaderboard(main, ctx, courseId, testId) {
  const content = el('div', {class: 'leaderboard-shell'});
  const isFreeTest = courseId === 'free-tests';
  const isCurrentAffairs = courseId === 'current-affairs';
  main.append(backLink(isFreeTest ? 'Back to Free Test Series' :
    isCurrentAffairs ? 'Back to Current Affairs' : 'Back to Course',
    isFreeTest ? '#free-tests' : isCurrentAffairs ? '#current-affairs' : `#course/${idPart(courseId)}`),
    ...heading('Live test leaderboard', 'Rankings use the first attempt and are finalized when the live window closes.'), content);
  loadInto(content, ctx, async () => {
    const board = await protectedGet(ctx, `/tests/${idPart(testId)}/leaderboard`);
    const top = board.rows.slice(0, 3);
    const podium = el('div', {class: 'leaderboard-podium'},
      ...[1, 0, 2].map(index => {
        const row = top[index];
        if (!row) return null;
        return el('article', {class: `podium-place place-${row.rank}${row.isCurrentUser ? ' mine' : ''}`},
          el('span', {class: 'podium-medal'}, row.rank === 1 ? '🥇' : row.rank === 2 ? '🥈' : '🥉'),
          el('div', {class: 'podium-avatar', 'aria-hidden': 'true'}, row.name.slice(0, 1).toUpperCase()),
          el('strong', {}, row.name), el('b', {}, `${row.score}/${row.maxMarks}`),
          el('small', {}, `${Math.floor(row.elapsedSeconds / 60)}m ${row.elapsedSeconds % 60}s`));
      }).filter(Boolean));
    const mine = board.mine ? el('section', {class: 'leaderboard-you'},
      el('span', {}, 'Your Rank'), el('strong', {}, `#${board.mine.rank}`),
      el('span', {}, `${board.mine.score}/${board.mine.maxMarks} · ${board.mine.attempts} attempt${board.mine.attempts === 1 ? '' : 's'}`)) : null;
    const rankingRows = board.rows.map(row => el('div', {class: `leaderboard-row${row.isCurrentUser ? ' mine' : ''}`},
      el('span', {class: 'leaderboard-rank'}, `#${row.rank}`),
      el('div', {class: 'leaderboard-student'}, el('strong', {}, row.isCurrentUser ? `${row.name} (You)` : row.name),
        el('small', {}, `${row.attempts} attempt${row.attempts === 1 ? '' : 's'} · ${Math.floor(row.elapsedSeconds / 60)}m ${row.elapsedSeconds % 60}s`)),
      el('div', {class: 'leaderboard-score'}, el('strong', {}, `${row.score}/${row.maxMarks}`),
        el('small', {}, `${Math.round((row.score / (row.maxMarks || 1)) * 100)}%`))));
    content.replaceChildren(
      el('section', {class: 'leaderboard-summary'}, el('div', {}, el('span', {}, 'Live Test'), el('strong', {}, board.title)),
        el('div', {}, el('span', {}, 'Participants'), el('strong', {}, String(board.participants))),
        el('div', {}, el('span', {}, 'Closed'), el('strong', {}, new Date(board.expiresAt).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'
        }))), mine), podium,
      el('section', {class: 'panel leaderboard-list'}, el('h2', {}, 'Final Rankings'),
        ...rankingRows));
  });
}

export function showVideo(main, ctx, courseId, videoId, query) {
  const parent = query?.get('parent');
  const fromCourse = parent?.startsWith(`#course/${idPart(courseId)}?`);
  const back = () => backLink(fromCourse ? 'Back to Course' : 'Back to Study Materials',
    fromCourse || parent?.startsWith('#materials?') ? parent : '#materials');
  const content = el('div');
  main.append(back(), ...heading('Chapter video'), content);
  loadInto(content, ctx, async () => {
    const {videos = [], downloadsEnabled} = await protectedGet(ctx, `/courses/${idPart(courseId)}`);
    const video = videos.find(item => String(item.id) === videoId);
    if (!video) throw new Error('This video is not available in the course.');
    const videoLink = `/videos/${idPart(videoId)}/link`;
    const playbackLink = async () => {
      const linkResult = await protectedGet(ctx, videoLink);
      const url = typeof linkResult?.url === 'string' && linkResult.url.trim() &&
        !/^(null|undefined)$/i.test(linkResult.url.trim()) ? linkResult.url : '';
      if (!url) throw new Error('The video link is unavailable. Please try again later.');
      return new URL(url, location.origin).href;
    };
    const playbackUrl = await playbackLink();
    main.replaceChildren(back(), ...heading(video.title, `${video.subject} · ${video.chapter}`), content);
    const download = downloadsEnabled ? saveControl(ctx, {type: 'course-video', id: String(videoId), courseId,
      title: video.title, videoLink: `/videos/${idPart(videoId)}/link`}) : null;
    download?.classList.add('video-download-action');
    const feedback = status();
    const retry = button('Retry video', 'secondary');
    retry.hidden = true;
    const player = el('video', {class: 'chapter-video', src: playbackUrl, controls: '', controlslist: 'nodownload',
      preload: 'metadata', playsinline: '', 'aria-label': video.title});
    const reconnect = async () => {
      const position = player.currentTime;
      const resume = !player.paused;
      const url = await playbackLink();
      if (!ctx.current()) return;
      retry.hidden = true;
      player.addEventListener('loadedmetadata', () => {
        if (!ctx.current()) return;
        if (Number.isFinite(position) && position > 0) player.currentTime = position;
        if (resume) player.play().catch(error => {
          if (ctx.current() && error.name !== 'AbortError') say(feedback, 'Tap Play to continue the video.');
        });
      }, {once: true, signal: ctx.signal});
      player.src = url;
      player.load();
    };
    let retryAttempted = false;
    player.addEventListener('error', async () => {
      if (!ctx.current()) return;
      if (retryAttempted) {
        retry.hidden = false;
        say(feedback, 'The video could not be played. Retry on a stable connection. If it still fails, ask the administrator to check the video format.', true);
        return;
      }
      retryAttempted = true;
      try {
        await reconnect();
      } catch (error) {
        if (ctx.current()) {
          retry.hidden = false;
          say(feedback, error.message, true);
        }
      }
    });
    retry.addEventListener('click', () => run(retry, feedback, async () => {
      retryAttempted = true;
      await reconnect();
      say(feedback, 'Tap Play to continue the video.');
    }));
    ctx.signal.addEventListener('abort', () => {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }, {once: true});
    content.replaceChildren(el('section', {class: 'panel'},
      download,
      player,
      feedback, retry));
    player.load();
  });
}

export function showBook(main, ctx, courseId, bookId, query) {
  const back = () => {
    const parent = query?.get('parent');
    const fromMaterials = parent?.startsWith('#materials?');
    const fromCourse = parent?.startsWith(`#course/${idPart(courseId)}?`);
    const control = backLink(fromMaterials ? 'Back to Study Materials' : 'Back to Course',
      fromMaterials || fromCourse ? parent : `#course/${idPart(courseId)}`, 'page-back book-reader-back');
    return control;
  };
  const content = el('div', {class: 'book-reader'});
  main.append(back(), ...heading('Study book'), content);
  loadInto(content, ctx, async () => {
    const {books, downloadsEnabled} = await protectedGet(ctx, `/courses/${idPart(courseId)}`);
    const book = books.find(item => String(item.id) === bookId);
    if (!book) throw new Error('This book is not available in the course.');
    const gallery = coverGallery(book, 'reader-gallery');
    const title = heading(book.title);
    title[0].classList.add('book-reader-title');
    main.replaceChildren(back(), ...title, ...(gallery ? [gallery] : []), content);
    if (!Number.isSafeInteger(book.pages) || book.pages < 1) {
      content.replaceChildren(empty('This book has no pages to display.'));
      return;
    }
    content.replaceChildren();
    pdfReader(content, ctx, {...book,
      pagePath: `/books/${idPart(bookId)}/pages`,
      savedItem: downloadsEnabled ? {type: 'course-pdf', id: String(bookId), courseId,
        title: book.title, pages: book.pages, pagePath: `/books/${idPart(bookId)}/pages`,
        deviceDownloadPath: `/books/${idPart(bookId)}/download`} : null});
  });
}
