import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnFile } from '../../tools/testing.mjs';

const file = bpmnFile(import.meta.url);

const application = { applicant: 'Ann Lee', amount: 10000, income: 50000 };

function start(creditScore) {
  return startProcess(file, {
    services: {
      checkCreditScore: async () => ({ creditScore }),
      sendOffer: async () => ({ offerSent: true }),
      sendRejection: async () => ({ rejectionSent: true })
    }
  });
}

test('low risk application receives a calculated offer', async () => {
  const run = await start(720);
  assert.deepEqual(run.waiting.map(w => w.id), [ 'StartEvent_ApplicationReceived' ]);

  await run.sendMessage('Msg_LoanApplication', application);

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_OfferSent' ]);
  assert.ok(!run.path.includes('Task_ReviewApplication'));
  assert.deepEqual(run.variables.offer, { amount: 10000, rate: 7.43, months: 36, monthlyPayment: 310.74 });
});

test('long running loans for amounts above 20000', async () => {
  const run = await start(850);
  await run.sendMessage('Msg_LoanApplication', { ...application, amount: 40000 });

  assert.equal(run.variables.offer.months, 60);
  assert.equal(run.variables.offer.rate, 4.5);
});

test('incomplete application waits for the missing data', async () => {
  const run = await start(700);
  await run.sendMessage('Msg_LoanApplication', { applicant: 'Ann Lee', amount: 10000 });

  assert.equal(run.state, 'waiting');
  assert.deepEqual(run.variables.missingFields, [ 'income' ]);
  assert.deepEqual(run.waiting.map(w => w.id), [ 'Event_DataReceived' ]);

  await run.sendMessage('Msg_MissingData', { income: 50000 });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_OfferSent' ]);
});

test('high risk application is approved by a manual review', async () => {
  const run = await start(590);
  await run.sendMessage('Msg_LoanApplication', application);

  assert.deepEqual(run.waiting.map(w => w.id), [ 'Task_ReviewApplication' ]);
  await run.complete('Task_ReviewApplication', { approved: true });

  assert.deepEqual(run.endEvents, [ 'EndEvent_OfferSent' ]);
  assert.ok(run.passed('Task_ReviewApplication', 'Task_CalculateOffer', 'Task_SendOffer'));
  assert.equal(run.variables.offer.rate, 9, 'scores below 650 get the highest rate');
});

test('amount above five yearly incomes is high risk even with a good score', async () => {
  const run = await start(800);
  await run.sendMessage('Msg_LoanApplication', { ...application, amount: 300000 });

  assert.deepEqual(run.waiting.map(w => w.id), [ 'Task_ReviewApplication' ]);
  run.stop();
});

test('rejected application informs the customer', async () => {
  const run = await start(590);
  await run.sendMessage('Msg_LoanApplication', application);
  await run.complete('Task_ReviewApplication', { approved: false });

  assert.deepEqual(run.endEvents, [ 'EndEvent_ApplicationRejected' ]);
  assert.deepEqual(run.serviceCalls.map(call => call.service), [ 'checkCreditScore', 'sendRejection' ]);
  assert.equal(run.variables.offer, undefined);
});

// --- boundaries of the rules in the scripts and conditions ---------------------------------

test('amount and income must be positive: 0 is missing, 1 is enough', async () => {
  const zero = await start(720);
  await zero.sendMessage('Msg_LoanApplication', { applicant: 'Ann Lee', amount: 0, income: 0 });
  assert.deepEqual(zero.variables.missingFields, [ 'amount', 'income' ]);
  zero.stop();

  const one = await start(720);
  await one.sendMessage('Msg_LoanApplication', { applicant: 'Ann Lee', amount: 1, income: 1 });
  assert.deepEqual(one.variables.missingFields, []);
  assert.deepEqual(one.endEvents, [ 'EndEvent_OfferSent' ]);
});

test('term: 36 months up to exactly 20000, 60 months from 20001', async () => {
  const monthsFor = async amount => {
    const run = await start(720);
    await run.sendMessage('Msg_LoanApplication', { ...application, amount });
    return run.variables.offer.months;
  };
  assert.equal(await monthsFor(20000), 36);
  assert.equal(await monthsFor(20001), 60);
});

test('risk: a score of exactly 650 and exactly five yearly incomes are still low risk', async () => {
  const atScore = await start(650);
  await atScore.sendMessage('Msg_LoanApplication', application);
  assert.deepEqual(atScore.endEvents, [ 'EndEvent_OfferSent' ]);
  assert.ok(!atScore.path.includes('Task_ReviewApplication'));

  const belowScore = await start(649);
  await belowScore.sendMessage('Msg_LoanApplication', application);
  assert.deepEqual(belowScore.waiting.map(w => w.id), [ 'Task_ReviewApplication' ]);
  belowScore.stop();

  const atAmount = await start(720);
  await atAmount.sendMessage('Msg_LoanApplication', { ...application, amount: 250000 });
  assert.ok(!atAmount.path.includes('Task_ReviewApplication'));

  const aboveAmount = await start(720);
  await aboveAmount.sendMessage('Msg_LoanApplication', { ...application, amount: 250001 });
  assert.deepEqual(aboveAmount.waiting.map(w => w.id), [ 'Task_ReviewApplication' ]);
  aboveAmount.stop();
});

test('rate: scores above 850 get the best rate of 4.5, not a better one', async () => {
  const run = await start(900);
  await run.sendMessage('Msg_LoanApplication', application);
  assert.equal(run.variables.offer.rate, 4.5);
});
