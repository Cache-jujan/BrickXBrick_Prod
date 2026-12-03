# Security demo: "a script inside a docx"

## What the panel means

A Word or Excel file cannot hold JavaScript. What it can hold is **active content**: a macro
project (`vbaProject.bin`), ActiveX controls, embedded OLE objects, links to other workbooks,
or a remote template that Word downloads when the file opens.

JJC-R never runs any of this. Only two routes take Office files (BOM import `.xlsx`,
contract extract `.docx`), the server reads cell values or document text only, stores nothing,
and never opens the file in Word or Excel. On top of that, a file carrying active content is
now **refused**, so nothing unsafe is even accepted.

Refused parts (`backend/src/lib/zipGuard.js`, `assertNoActiveContent`):

| Found inside the file | What it is |
| --- | --- |
| `vbaProject.bin` | macro project |
| `activeX/` | ActiveX controls |
| `embeddings/` | embedded OLE objects |
| `externalLinks/` | links to other workbooks |
| `word/_rels/settings.xml.rels` with an external `attachedTemplate` | remote template |

Message shown: *This file contains macros or embedded objects. Save it as a plain .docx/.xlsx and upload again.*

## Demo 1: contract page (General Manager)

1. Make a macro-enabled Word file (`contract.docm`) and rename it to `contract.docx`.
2. Open a project's contract page and upload it with "Read contract".
3. It is refused with the message above. Nothing is read or saved.
4. Upload a normal `.docx` contract: the values are proposed as usual.
5. Extra: upload `contract.docm` without renaming. It is refused as "not a .docx".

## Demo 2: BOM import (General Manager)

1. Rename a macro-enabled `bom.xlsm` to `bom.xlsx`.
2. Import it on the BOM page. It is refused with the same message.
3. Import a normal `.xlsx` BOM: it imports.

## If asked "could the file still run something?"

No. The server only unzips the file's XML in memory, never opens it in Office, and does not
store or offer it for download. Refusing active content is a second layer on top of that.
