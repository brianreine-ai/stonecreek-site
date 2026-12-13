# PropertyBoss export import (Stone Creek)

Turns report exports (CSV or Excel .xlsx) into SQL for the Supabase tables behind the staff **Tenants** and **Rent collection** pages.
It never touches PropertyBoss or QuickBooks, and it never connects to the database: it reads the export and writes .sql files.
Apply the files with the Supabase SQL tool (or the dashboard SQL editor). Re-running a file is safe (rows have a hash; duplicates are skipped).

    python3 import_pb.py KIND FILE --as-of YYYY-MM-DD [--period-start D --period-end D] [--property stone-creek] [--out ./out]
    python3 import_pb.py KIND FILE --as-of YYYY-MM-DD --check      # dry run: shows how columns were matched, counts, totals; writes nothing

Needs Python 3; Excel files also need `pip install openpyxl`. PDFs are not supported: ask for the Excel/CSV export.
Header names are matched loosely (case, spaces, punctuation ignored); extra columns and title rows above the header are ignored; "Total" rows are skipped.
The unit can be printed as `402 Joseph Street - 04`, `402-04`, `1100 Joseph Street-1101` or `1101`.
Amounts may look like `$1,000.00`, `(30.00)` or `-30`. Dates: `12/1/2026` or `2026-12-01`.

| KIND | PropertyBoss report | Needed columns | Optional columns | Loads into |
|---|---|---|---|---|
| ledger | Tenant ledger (all units) | Unit, Date, and either Charges + Payments columns or one Amount column | Lease Start, Description, Charge/Code, Type, Balance (running) | pb_ledger_items |
| receipts | Receipts / deposit transactions by unit | Unit, Date, Amount | Method, Charge, Deposit # | pb_receipts |
| aging | Aged receivables / delinquency | Unit, Total | Resident, Current (not yet due), 0-30, 31-60, 61-90, 90+, Status (a status with "former/past/moved" marks a former resident) | pb_aging |
| recurring | Recurring charges (A411) | Unit, Charge, Amount | Start, End | pb_recurring_charges |
| deposits | Security and pet deposits held | Unit, Amount | Type/Kind (pet or security) | pb_deposit_detail |
| directory | Unit and Tenants Info / tenant directory | Unit, Resident name | Type/Role (primary, co-tenant, occupant), Phone(s), Cell, Email | residents, lease_residents, resident_contacts |
| settings | Late fee settings (two columns) | Setting, Value | | pb_settings |

## Rules
- ledger: charges are positive, payments/credits negative. With one Amount column, rows whose text says payment/receipt/check/EFT/credit are made negative. Rows that mention "late" are late fees (charge code LATE); "rent" is RENT. The Rent collection page reads RENT charges, payments and LATE fees of the chosen month, and the latest running Balance if present.
- ledger lease match: by unit + Lease Start if that column exists, otherwise the unit's current lease. Rows for older leases keep the unit but no lease.
- receipts/aging/recurring/deposits attach to the unit's current lease.
- directory: people are matched to the lease on that unit by name (letters only, so "Smith, Ann" matches "Ann Smith" only if written the same order: re-order if needed). Unknown names are ADDED to the lease as co_tenant or occupant (never primary). New phones/emails are added; existing ones are left alone. Nothing is deleted.
- Each file makes one data_sources row (report, as-of date, row count, printed total) so the page can say where numbers came from.
- Text is rejected by the database if it looks like an SSN or card number (looks_sensitive guard). Do not export columns with those.

## Steps for each export
1. `--check` first. Confirm every needed column says "<- Your header" and the sum/row count matches the printed report total.
2. Run without `--check` (same arguments). It prints the .sql files it wrote.
3. Apply the files in order. Then run the checks below.

## Checks after loading
```sql
-- rows that did not match a unit (should be 0, or former tenants' old units)
select unit_text, count(*) from pb_ledger_items where unit_id is null group by 1;
-- ledger total by month versus the PropertyBoss report
select date_trunc('month', txn_date) m, txn_type, sum(amount) from pb_ledger_items group by 1,2 order by 1,2;
```
Table names: pb_receipts, pb_aging, pb_recurring_charges, pb_deposit_detail work the same way (unit_id is null = no match).

## What the pages do with the data
- Rent collection: any lease with ledger rows on or after the first of the chosen month shows basis "ledger" (exact paid, late fees already charged, running balance). Others stay "balance estimate".
- Aging buckets: from pb_aging (latest as_of per lease) when loaded; otherwise from the Nov 18 A578 open items.
- Tenants: lease dates, rent, deposit and balance still come from the rent roll tables (leases). To refresh those, load a new Rent Roll A410 (see stonecreek-notes/rentroll/parse.py + load.sql).


## Auto mode: a whole folder of PropertyBoss exports (Dec 13, 2026)

```
python3 import_pb.py auto /path/to/export-folder --check          # dry run: what each file is, rows, totals checks
python3 import_pb.py auto /path/to/export-folder --out ./out-auto # write SQL (apply the files in name order)
```

- Finds every PDF, CSV and Excel file (and reads `index.csv` hints: file, code, report, as_of).
- Works out the report from the PropertyBoss code in the header (A410, A411, A158, A140, A310, A135, A450, A578, B320, B525 have
  parsers in `pb_pdf.py`), else from the title / file name (ledger, receipts, aging, GL, trial balance, bills, vendors, check register,
  bank deposits, income statement, budget, moves, notices...).
- Every file goes into `pb_reports` (one row per file, keyed by sha256, so re-running is safe), its text into `pb_report_lines`,
  parsed rows into `pb_report_rows`. Ledgers/receipts/aging/recurring/deposits/directory/settings from CSV/Excel also load the older
  `pb_*` tables (the `*_legacy_*.sql` files).
- Totals checks: each parser compares its sums with the totals printed on the report; `--check` lists any that are off.
- Privacy: phones, emails and SSN/card-like digit runs are masked in stored text and row data (the database also refuses them).
  Phones/emails from lease listings are written to `out/contacts/*.sql` only; apply those on purpose (admin/manager-only table).
- Audience: accounting reports (GL, trial balance, bills, vendors, checks, bank deposits, income statement, budget, balance sheet,
  owner statements) and anything unrecognised are `owner` (Brian only, `is_owner()`); tenant reports are `staff`.
- Tested on the 18 real PDFs Brandie emailed (Nov 18 to Dec 9, 2026): every printed total matches.
