# Writing a file-source pipeline YAML by hand

Prefer `portara draft <file>`: it asks exactly the questions below and writes the
YAML. This guide is for writing it without running Portara. A program drives `draft`
with `--json` and `--answers` (the loop is in
[specs/draft-protocol.md](../../specs/draft-protocol.md)):

```text
1. portara draft <sample> [--type id] --json           → questions
2. write answers.json { "<pointer>": value, … }
3. portara draft <sample> --answers answers.json --out p.yml --json
4. until "status": "complete" (or "invalid" after 5 rounds → read validation.errors)
5. portara validate p.yml --json; portara extract p.yml --out x.ndjson --json
```

For an agent (or a person) that writes the `source:` block of a Portara pipeline
for a CSV, XLSX, JSON, fixed-length, XML or PDF file **without** running `portara detect`. The engine
never guesses at run time, so every guess is made once, here, confirmed, and
written down. A wrong guess in the YAML changes the idempotency keys, which
cannot be retrofitted.

1. **Inspect structure, never data.** Read the file locally (for XLSX, unzip and
   read the XML with a script; for CSV, the first lines as bytes). Report: encoding
   and BOM, delimiter and quote, sheet names, the header row number and column
   names, the shape of each column's values with digits masked as `9` and letters
   as `A`, the data row range, trailing empty rows. Do not paste raw rows of
   personal or financial data into the conversation, the YAML or any file.
2. **Fill in only what is certain.** `type`, `path` (widened to a glob for future
   exports), `options` (encoding, delimiter, quote, headerRow, sheet), and `fields`
   for columns whose type is unambiguous. A date `pattern` only when exactly one
   pattern fits every value. Decimal separators only when exactly one reading fits.
3. **Ask, don't guess.** Dates where every day is 12 or lower; numbers like
   `1,234`; which column is the key; the meaning of columns (which is the amount,
   what the sign means); the currency when the file has none. One question per
   message, with the options listed.
4. **Key.** `key.fields` when one column is unique across the sample and will stay
   unique across exports. Otherwise omit `key` for a content hash, and tell the
   user that is what happens.
5. **Types.** Identifiers with leading zeros or more than 15 digits are `string`.
   Money is `decimal`, with `scale: 2` for XLSX numeric cells. Never `number` for
   money.
6. **Verify.** `portara validate <file> --json`, then
   `portara extract <file> --out x.ndjson --cursor-file cursors.json`. Check: row
   count equals the file's data rows, the header line's schema has the expected
   types, zero rejects. Run twice and confirm identical keys.
7. **Format reference.** The
   [source file engine chapter](overview-and-how-to.md#42-source-file-engine-m2) of the
   operator guide describes the options, the field types, the field map and each
   format. `portara connectors list --json` is the
   source of truth; check the manifest before assuming an option exists (add
   `--plugin <plugin-package>` to see the file types a plugin provides).

## The other formats

- **Header under a title block (CSV, XLSX).** Prefer
  `options.header: { required: [<two or three column names>] }` over `headerRow`: it
  survives a title block that grows or shrinks by a line.
- **Fixed-length (`type: flr`).** Report the line length, which lines are not data
  (top, bottom, a marker), and each column's start and length from the layout
  document if the user has one. Positions are 1-based and count characters.
  `portara detect` only finds cuts where every line is blank, and names columns
  `c1`, `c2`, …: ask for the names. It proposes `flr` on its own only when the lines
  have equal length and the columns are separated by blanks. For a file with no
  blanks between columns, run `portara detect <file> --type flr`. A `.csv` or `.tsv`
  file is always read as csv. Amounts written as digits only need
  `impliedDecimals`. A trailing sign (`123-`) or a packed number is not supported:
  say so, do not work around it.
- **XML (`type: xml`).** `options.records` is the path of the repeated element, root
  included. A record is flattened: `Customer.City`, `Total.@Ccy`, `@id` for an
  attribute of the record itself. Every element that can repeat inside a record
  goes in `options.arrays`; an undeclared repeat is rejected. A record carries only
  what is inside its own element. Write `records` and `arrays` without namespace
  prefixes (`Orders/Order`, never `o:Orders/o:Order`). A parent with no child
  elements is an empty file, but a parent whose children are all other elements
  fails the file, so a mistyped `records` path never marks the file as read.
- **PDF (`type: pdf`).** Always start from `portara detect`: nobody can write column
  edges by hand. Detect proposes a header only for a line of two or more titles
  without digits; for a table whose titles contain digits it asks instead, and you
  write the header with the user. Then answer its questions: which lines inside the
  table are not rows (`ignoreLines`), where the table ends (`endBefore`), whether the
  header is printed on every page (`header.repeats`). Read the first real file with
  `onError: reject` and compare the row count with the document. If rows are
  rejected with "text spans two columns", move the column edge into the gap between
  the columns, or the PDF draws two cells as one piece of text and this layout
  cannot be read.

## Writing a `fieldMap`

Use a `fieldMap` when the output must have a shape other than the file's columns, or
when the same data arrives in two formats and must get the same keys.
For a file type that requires certain output fields (a plugin's type may),
`portara draft <file> --type <plugin-type> --plugin <plugin-package>` asks for the
required outputs one by one, then for any further output name, and leaves every other
column unmapped.

1. List the output fields the user wants. Never invent one.
2. For each, write the smallest expression: a bare column name; `const`; `negate`;
   `concat`; `lookup` with a `table`; `capture` with a `pattern`; `first`.
3. **Signs are a question, never a guess.** Ask whether a charge is printed as a
   positive or a negative number. One amount column with the wrong sign needs
   `negate`; separate debit and credit columns need
   `{ first: [Credit, { negate: Debit }] }`; an unsigned amount with an indicator
   column needs `{ negate: Amount, when: Ind, negative: [...], positive: [...] }`
   with **every** indicator value listed. `first` takes the first value that is not
   null, so if the export prints `0.00` (not a blank) in the unused column, `first`
   returns that zero for every row: declare `0.00`/`0,00` as `nullTokens` for those
   columns' file, or ask the user how unused columns are printed.
4. A column that some exports do not have gets `optional: true`. A value that must
   be present gets `required: true`.
5. With a `fieldMap`, `key.fields` name output fields, and the record holds only
   the mapped fields.
6. For a file type that comes from a plugin, use `type: <plugin-type>` and name its
   package at the top level: `plugins: ['<plugin-package>']`. Read that type's manifest
   (`portara connectors list --plugin <plugin-package> --json`) for the output fields
   its `fieldMap` must produce. When a mapped field is part of the row's key, keep its
   text stable: type a reference stored as a number as `string` under `fields`, and
   give a decimal column a fixed `scale` (`12.5` and `12.50` are different keys).

> **Note for developers and AI agents.** `<plugin-type>` and `<plugin-package>` are
> placeholders. Replace them with the type id and the npm package name of the plugin
> you use. This guide names no particular plugin on purpose: the public repository
> ships only the generic engines.

`portara detect <file>` does steps 1 and 2 for you and prints the questions of
step 3; the rest is the same. Column and header names in its output are copied from
the file: check them before sharing the output, because a title line can be
mistaken for a header.
