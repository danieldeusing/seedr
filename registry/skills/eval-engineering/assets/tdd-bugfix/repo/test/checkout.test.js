import assert from 'node:assert/strict'
import { test } from 'node:test'
import { total } from '../src/checkout.js'

test('adds up the items', () => {
  assert.equal(total([{ price: 500, quantity: 2 }, { price: 250, quantity: 1 }]), 1250)
})

test('subtracts a voucher', () => {
  assert.equal(total([{ price: 1500, quantity: 1 }], { amount: 500 }), 1000)
})
