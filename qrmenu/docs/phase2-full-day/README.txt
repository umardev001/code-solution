Phase 2 gate: one full day of mock service (written by tests/api-contract/specs/13-full-day.test.ts).

ledger-bills.csv   every bill as the test worked it out on its own (not with the app's bill code)
ledger-orders.csv  every order line with its menu price
server-summary.csv the app's sales summary for that day (Reports > Summary > CSV)
server-items.csv   the app's item sales for that day (Reports > Items > CSV)

Settings: tax 16% on (subtotal - discount + service charge), service charge 5%, rounding to Rs 5.
Check in Excel: SUM the Total column of the paid bills in ledger-bills.csv = "Net sales" in server-summary.csv;
SUM the Line total of non-cancelled lines in ledger-orders.csv = TOTAL in server-items.csv = Subtotal.

Paid bills: 34, voided: 1, cancelled orders: 8
Net sales: Rs 362475.00  (cash 221237.00, card 90798.00, wallets/bank 50440.00)
