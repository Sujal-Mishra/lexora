# Drafting room (independent Lexora implementation)

This is a clean-room feature-equivalent editor implemented independently from
general user-facing writing-workspace requirements. No Underleaf source code,
assets, design files or license were incorporated. Editor technology is Tiptap
3.35.3, its MIT-licensed open source React/core/starter/table packages and
ProseMirror (see the included dependency notices); no Tiptap Cloud or paid
extensions. All styling and legal evidence/reference interfaces are Lexora's.

## Workflow

Drafts is available to counsel/admin users. Create a blank working document or
select Create draft in an existing document or intelligence brief; the original
document and immutable generated extract/brief remain separate.

The drafting room provides editable paragraph and heading structure, formatting,
lists, quotations, tables, undo/redo, heading outline/click navigation, stable
section-reference atoms, footnote atoms and generated footnotes, inline numbered
citations, a reference manager and automatically numbered bibliography in first
citation occurrence order. Citation/footnote numbering follows edit order.
Use the source panel to choose a ready tenant-owned document, physical PDF page
and select up to 2,000 characters. The server stores the exact selected span
from the already-persisted extraction, PDF page, exact extraction hash, original
object ETag (server only), source type and OCR confidence (when available).
Open the authorized original PDF at its page to check the wording. User-marked
checked status is explicit and does not mean an authority is legally correct.

Manual references are user-entered metadata (title, author, publication, year,
HTTP(S) URL), clearly marked unverified. There is no automatic case/citation
lookup, AI-generated authority, or remote legal verification. Edit reference
metadata or insert existing references repeatedly. Delete only uncited
references after saving. If underlying page text or original identity changes,
the anchor is shown stale; deleted original is unavailable, never implicitly
reattached. Physical PDF page numbering is not a claim about printed pagination.

## Data and safety

Migration 0003_legal_drafts adds only new legal_drafts/legal_draft_references
tables and enum/indexes, preserving prior document, extraction, Blob and
summary storage. Draft JSON is bounded and validated against an allowlist
of editor node/mark shapes, attribute types and same-draft reference IDs.
Draft, source and reference API operations are tenant-scoped and counsel-only.
The draft/source/owner/reference foreign keys include tenant identity.
Worker-generated OCR and briefs are not rewritten by this editor.

Autosave uses a debounced revision-checked PATCH. A concurrent revision returns
409; unsaved edits stay on-screen, and JSON download can preserve the local
draft before reloading. Reference metadata has its own revision check.
Referenced rows cannot be deleted while their inline citation exists in the
persisted draft. The workspace API checks migration readiness and returns an
explicit unavailable state without inventing a draft if schema is missing.

## Export and limitations

Print/PDF uses local browser print CSS and includes title, current content,
citations, footnotes and bibliography; a JSON export preserves current editable
structured content and reference metadata. This is not a DOCX import/export,
guaranteed legal pagination/filing formatter, live collaboration service, or
complete revision-history/redlining system. No automatic legal advice or public
citation search. The list initially shows up to 100 most recently updated drafts.
Source links use the physical PDF page for native browser viewer navigation.

## Verification / local deployment

    npm --prefix apps/api run build
    powershell -NoProfile -ExecutionPolicy Bypass -File apps/api/scripts/test-drafts-browser-fixture.ps1

Fixture uses isolated loopback-only disposable PostgreSQL, fresh synthetic
developer tenants, local temporary upload folder, a generated PDF and real
extraction worker. It checks actual browser formatting, citations, footnotes,
section references/table, exact source anchor, persistence/reload, reference
and cross-tenant authorization, revision conflict, stale anchors and unchanged
original bytes. The disposable DB and local folder are removed afterward.
No shared Neon migration, production deployment, actual legal record or cloud
storage action is involved. Approved development/preview database migration
and a subsequent deployment are separate steps. Existing native OCR/Blob
requirements remain as documented in NATIVE_OCR.md and INGESTION_ARCHITECTURE.md.

