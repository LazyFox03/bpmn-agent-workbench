import test from 'node:test';
import assert from 'node:assert/strict';

import { startProcess, bpmnError, bpmnFile } from '../../tools/testing.mjs';

const file = bpmnFile(import.meta.url);

const order = {
  customerId: 'C-1',
  items: [ { sku: 'A', price: 120, quantity: 2 }, { sku: 'B', price: 30, quantity: 1 } ]
};

function services(overrides = {}) {
  return {
    chargePayment: async variables => ({ paymentId: `pay-${variables.orderTotal}` }),
    bookShipment: async variables => ({ trackingNumber: `${variables.carrier}-001` }),
    remindWarehouse: async () => ({ reminded: true }),
    notifyCustomer: async () => ({ customerNotified: true }),
    ...overrides
  };
}

test('happy path: order is paid, packed and shipped', async () => {
  const run = await startProcess(file, { variables: { order }, services: services() });

  // payment is charged and the invoice created, packing waits for the warehouse
  assert.equal(run.state, 'waiting');
  assert.deepEqual(run.waiting.map(w => w.id).sort(), [ 'BoundaryEvent_PackingOverdue', 'Task_PackItems' ]);
  assert.equal(run.variables.orderTotal, 270);
  assert.equal(run.variables.paymentId, 'pay-270');
  assert.deepEqual(run.variables.invoice, { number: 'INV-pay-270', customerId: 'C-1', amount: 270 });

  await run.complete('Task_PackItems', { packedBy: 'warehouse-7' });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_OrderFulfilled' ]);
  assert.ok(run.passed('Task_ValidateOrder', 'Task_ChargePayment', 'Gateway_FulfillmentJoin', 'Task_ChooseCarrier', 'Task_BookShipment'));
  assert.equal(run.variables.carrier, 'standard');
  assert.equal(run.variables.trackingNumber, 'standard-001');
});

test('large orders ship with the express carrier', async () => {
  const bigOrder = { ...order, items: [ { sku: 'TV', price: 900, quantity: 1 } ] };
  const run = await startProcess(file, { variables: { order: bigOrder }, services: services() });
  await run.complete('Task_PackItems');

  assert.equal(run.state, 'completed');
  assert.equal(run.variables.carrier, 'express');
});

test('invalid order is rejected without charging the customer', async () => {
  const run = await startProcess(file, {
    variables: { order: { customerId: 'C-2', items: [] } },
    services: services()
  });

  assert.equal(run.state, 'completed');
  assert.deepEqual(run.endEvents, [ 'EndEvent_OrderRejected' ]);
  assert.equal(run.variables.rejectionReason, 'order has no items');
  assert.deepEqual(run.serviceCalls.map(call => call.service), [ 'notifyCustomer' ]);
});

for (const [ label, item, reason ] of [
  [ 'a missing price', { sku: 'A', quantity: 1 }, 'price must be a non-negative number' ],
  [ 'a negative price', { sku: 'A', price: -5, quantity: 1 }, 'price must be a non-negative number' ],
  [ 'a non-numeric price', { sku: 'A', price: '120', quantity: 1 }, 'price must be a non-negative number' ],
  [ 'a missing quantity', { sku: 'A', price: 120 }, 'quantity must be a positive number' ],
  [ 'a zero quantity', { sku: 'A', price: 120, quantity: 0 }, 'quantity must be a positive number' ]
]) {
  test(`order with ${label} is rejected and never charged`, async () => {
    const run = await startProcess(file, {
      variables: { order: { customerId: 'C-3', items: [ item ] } },
      services: services()
    });

    assert.deepEqual(run.endEvents, [ 'EndEvent_OrderRejected' ]);
    assert.equal(run.variables.rejectionReason, reason);
    assert.equal(run.variables.orderTotal, 0);
    assert.ok(!run.serviceCalls.some(call => call.service === 'chargePayment'));
  });
}

test('declined payment rejects the order', async () => {
  const run = await startProcess(file, {
    variables: { order },
    services: services({
      chargePayment: async () => {
        throw bpmnError('Err_PaymentDeclined', 'card declined');
      }
    })
  });

  assert.equal(run.state, 'completed');
  assert.ok(run.passed('Task_ChargePayment', 'BoundaryEvent_PaymentDeclined', 'Task_NotifyRejection'));
  assert.deepEqual(run.endEvents, [ 'EndEvent_OrderRejected' ]);
  assert.ok(!run.path.includes('Task_PackItems'), 'nothing is packed for an unpaid order');
});

test('warehouse is reminded when packing takes longer than two days', async () => {
  const run = await startProcess(file, { variables: { order }, services: services() });

  await run.fireTimer('BoundaryEvent_PackingOverdue');
  assert.ok(run.passed('BoundaryEvent_PackingOverdue', 'Task_RemindWarehouse', 'EndEvent_WarehouseReminded'));
  // non-interrupting: packing is still possible
  assert.ok(run.waiting.some(w => w.id === 'Task_PackItems'));

  await run.complete('Task_PackItems');
  assert.equal(run.state, 'completed');
  assert.ok(run.endEvents.includes('EndEvent_OrderFulfilled'));
});

// --- boundaries of the rules in the scripts -------------------------------------------

test('a free item (price 0) is a valid order line', async () => {
  const run = await startProcess(file, {
    variables: { order: { customerId: 'C-4', items: [ { sku: 'GIFT', price: 0, quantity: 1 }, { sku: 'A', price: 50, quantity: 1 } ] } },
    services: services()
  });
  assert.equal(run.variables.orderValid, true);
  assert.equal(run.variables.orderTotal, 50);
  run.stop();
});

test('a price that is not a finite number is rejected', async () => {
  const run = await startProcess(file, {
    variables: { order: { customerId: 'C-4', items: [ { sku: 'A', price: NaN, quantity: 1 } ] } },
    services: services()
  });
  assert.deepEqual(run.endEvents, [ 'EndEvent_OrderRejected' ]);
});

test('order limit: exactly 10000 is accepted, 10001 is rejected', async () => {
  const withTotal = total => startProcess(file, {
    variables: { order: { customerId: 'C-5', items: [ { sku: 'A', price: total, quantity: 1 } ] } },
    services: services()
  });

  const atLimit = await withTotal(10000);
  assert.equal(atLimit.variables.orderValid, true);
  atLimit.stop();

  const overLimit = await withTotal(10001);
  assert.deepEqual(overLimit.endEvents, [ 'EndEvent_OrderRejected' ]);
  assert.equal(overLimit.variables.rejectionReason, 'order total exceeds the limit of 10000');
});

test('carrier: express starts at a total of exactly 500', async () => {
  const carrierFor = async total => {
    const run = await startProcess(file, {
      variables: { order: { customerId: 'C-6', items: [ { sku: 'A', price: total, quantity: 1 } ] } },
      services: services()
    });
    await run.complete('Task_PackItems');
    return run.variables.carrier;
  };
  assert.equal(await carrierFor(499), 'standard');
  assert.equal(await carrierFor(500), 'express');
});
