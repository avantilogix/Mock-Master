import assert from 'node:assert/strict';
import test from 'node:test';
import {courseTestView} from '../firebase-functions/course-test-view.js';

test('Firebase course test cards contain the question count without exposing answers', () => {
  const item = {id: 'test', title: 'Test', questions: [{answer: 1}, {answer: 0}]};
  const view = courseTestView(item, {score: 1, total: 2});
  assert.equal(view.questionCount, 2);
  assert.deepEqual(view.firstAttempt, {score: 1, maxMarks: 2});
  assert.equal(view.completedAttempt, true);
  assert.equal(Object.hasOwn(view, 'questions'), false);
  assert.equal(courseTestView(item).firstAttempt, null);
});
