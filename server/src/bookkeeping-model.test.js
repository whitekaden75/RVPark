import test from 'node:test';
import assert from 'node:assert/strict';
import { bookkeepingModel, DEFAULT_MODEL, modelProblem } from './bookkeeping-model.js';

test('the server setting picks the AI model, and a retired model is explained plainly', t => {
  const before = process.env.OPENAI_BOOKKEEPING_MODEL;
  t.after(() => { if (before === undefined) delete process.env.OPENAI_BOOKKEEPING_MODEL; else process.env.OPENAI_BOOKKEEPING_MODEL = before; });
  delete process.env.OPENAI_BOOKKEEPING_MODEL;
  assert.equal(bookkeepingModel(), DEFAULT_MODEL);
  process.env.OPENAI_BOOKKEEPING_MODEL = ' ';
  assert.equal(bookkeepingModel(), DEFAULT_MODEL);
  process.env.OPENAI_BOOKKEEPING_MODEL = 'gpt-5';
  assert.equal(bookkeepingModel(), 'gpt-5');
  assert.match(modelProblem({ status: 404, message: '404 The model `gpt-5` has been deprecated' }), /“gpt-5”.*OPENAI_BOOKKEEPING_MODEL/);
  assert.equal(modelProblem({ status: 429 }), null);
  assert.equal(modelProblem(new Error('AI did not return bookkeeping data.')), null);
});
