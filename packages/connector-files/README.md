# @portara-io/connector-files

The Portara source engine for files, and the file destinations.

This package is the file source engine of Portara. It reads CSV, XLSX, JSON and NDJSON, fixed-length, XML and text-table PDF files, with a field spec and a field map written in YAML, type inference, a file-watermark cursor, and the detection pass behind `portara detect`. It parses only what the YAML says and never guesses at run time.

It also holds the file destinations `ndjson`, `csv` and `json`, used by `portara load`.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/connector-files
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
