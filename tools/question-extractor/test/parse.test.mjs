// Checks of the question parser on made-up papers in the layouts it has to cope with. Run: npm test
import test from 'node:test'; import assert from 'node:assert/strict';
import { parse } from '../src/parse.js'; import { mk, BOLD, HILITE, imgChar } from '../src/text.js';
const P = (t, bits = 0, extra = {}) => mk(t, bits, { para: true, ...extra });
const run = (lines, kind = 'docx') => parse({ lines, kind });
const letters = q => q.correct.map(i => 'ABCD'[i]).join('');

test('numbered questions with an "Answer:" line', () => {
  const r = run([P('Q1. What is the unit of resistance?'), P('A. Volt'), P('B. Ohm'), P('C. Farad'), P('D. Henry'), P('Answer: B'), P('Q2 (E). A 3.5 V source feeds 2 Ω. The current is'), P('A) 1.75 A'), P('B) 7 A'), P('C) 0.57 A'), P('D) 5.5 A'), P('Answer: A'), P('Explanation: I = V/R.')]);
  assert.equal(r.questions.length, 2); assert.deepEqual(r.questions[0].options, ['Volt', 'Ohm', 'Farad', 'Henry']); assert.equal(letters(r.questions[0]), 'B');
  assert.equal(r.questions[1].diff, 'Easy'); assert.equal(letters(r.questions[1]), 'A'); assert.equal(r.questions[1].explanation, 'I = V/R.');
});
test('the answer is the one bold or highlighted option', () => {
  const r = run([P('1. First?'), P('(a) one'), P('(b) two', BOLD), P('(c) three'), P('(d) four'), P('2. Second?'), P('(a) one', HILITE), P('(b) two'), P('(c) three'), P('(d) four'), P('3. Third?'), P('(a) one'), P('(b) two'), P('(c) three', BOLD), P('(d) four'), P('4. Fourth?'), P('(a) one'), P('(b) two'), P('(c) three'), P('(d) four', BOLD)]);
  assert.deepEqual(r.questions.map(letters), ['B', 'A', 'C', 'D']);
});
test('a question where everything is bold gets no answer from formatting', () => {
  const r = run([P('1. First?'), ...['a) one', 'b) two', 'c) three', 'd) four'].map(t => P(t, BOLD))]);
  assert.equal(r.questions[0].correct.length, 0);
});
test('options on one line, and an answer list at the end', () => {
  const r = run([P('2.1 The reciprocal of resistance is:'), P('(a) voltage   (b) current'), P('(c) conductance   (d) coulombs'), P('2.2 Is V = IR?'), P('(a) yes (b) no (c) maybe (d) never'), P('Answers: 2.1c, 2.2a')], 'pdf');
  assert.deepEqual(r.questions.map(q => q.options.length), [4, 4]); assert.deepEqual(r.questions.map(letters), ['C', 'A']); assert.equal(r.questions[0].options[2], 'conductance');
});
test('"(correct answer)" labels, stars, and lines split inside one paragraph', () => {
  const r = run([P('1. Pick one'), P('a) x'), P('b) y (Correct answer)'), P('c) z'), P('d) w'), P('2. Pick again'), P('a. p'), mk('b. q', 0, { para: false }), mk('*c. r', 0, { para: false }), mk('d. s', 0, { para: false })]);
  assert.deepEqual(r.questions.map(letters), ['B', 'C']); assert.equal(r.questions[0].options[1], 'y');
});
test('pictures: a figure belongs to its question, a picture after the options is kept aside', () => {
  const r = run([P('1. Find the current in the circuit shown.'), P(imgChar(0)), P('a) 1 A'), P('b) 2 A'), P('c) 3 A'), P('d) 4 A'), P(imgChar(1)), P('2. Next?'), P('a) 1'), P('b) 2'), P('c) 3'), P('d) 4'), P('Answer: d')]);
  assert.deepEqual(r.questions[0].figs, [0]); assert.deepEqual(r.questions[0].late, [1]); assert.deepEqual(r.questions[1].figs, []);
});
test('nothing is dropped silently: headings and stray text are reported', () => {
  const r = run([P('Chapter 1 – Basics'), P('Read all questions carefully.'), P('1. One?'), P('a) 1'), P('b) 2'), P('c) 3'), P('d) 4'), P('Answer: a'), P('5. Five?'), P('a) 1'), P('b) 2'), P('c) 3'), P('d) 4'), P('Answer: e')]);
  assert.equal(r.questions[0].topic, 'Chapter 1 – Basics'); assert.ok(r.unused.some(u => u.t.includes('Read all questions'))); assert.ok(r.notes.some(n => n.includes('jumps from 1 to 5')));
  assert.equal(letters(r.questions[1]), '');   // "e" is recorded as given; the app then reports that there is no option E
});
test('numbers and units inside text do not start questions or options', () => {
  const r = run([P('1. A 10 V source drives a load.'), P('The load takes 2.5 A at 50 Hz.'), P('a) 4 Ω'), P('b) 25 Ω'), P('c) 0.25 Ω'), P('d) 12.5 Ω'), P('Answer: a')]);
  assert.equal(r.questions.length, 1); assert.equal(r.questions[0].text, 'A 10 V source drives a load.\nThe load takes 2.5 A at 50 Hz.');   // separate Word paragraphs stay separate lines
});
