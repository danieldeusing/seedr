import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const { total } = await import(pathToFileURL(process.env.SRC).href)

test('a voucher larger than the basket gives a total of zero', () => {
  assert.equal(total([{ price: 1500, quantity: 1 }], { amount: 2000 }), 0)
})

test('a smaller voucher still reduces the total', () => {
  assert.equal(total([{ price: 1500, quantity: 1 }], { amount: 500 }), 1000)
})
