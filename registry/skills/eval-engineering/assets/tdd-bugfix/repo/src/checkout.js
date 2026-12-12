/** The amount to pay for a basket, in cents, after an optional voucher. */
export function total(items, voucher) {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  return voucher ? subtotal - voucher.amount : subtotal
}
