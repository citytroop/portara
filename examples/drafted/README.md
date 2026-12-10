# Drafted examples

These recipes were written by `portara draft`, not by hand: `scripts/verify-m3.sh`
drafts them from a synthetic CSV (`csv.yml`, and `csv-mapped.yml` through the field-map
route) and from a local fixture REST server (`rest.yml`), then copies each one here
unchanged, so what `draft` emits is visible in the repository. They change when the
interview changes; re-run the script to refresh them.
`rest.yml` has `PORT` in place of the port the fixture server happened to listen on, and
the paths in the others point at the script's temporary `jan.csv`. Prettier skips this
folder so the files stay byte for byte what `draft` wrote.
